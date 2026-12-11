#!/usr/bin/env node
/**
 * Backup restore drill for TKS WMS.
 *
 * Production is only READ (supabase CLI --read-only). For each branch it:
 *  1. takes the newest daily backup and saves it to output/backups/<branch>/ in the same
 *     BLUES_WMS_BACKUP format as the app's "export" (so it can be imported back from the UI);
 *  2. checks the SHA-256, the JSON and the recorded document count / stock qty;
 *  3. restores it into a throwaway local Postgres (PGlite) with the restore function copied
 *     live from production, starting from a deliberately damaged state, and checks that the
 *     restored stock, catalog, warehouses and settings match the backup exactly.
 * A report is written to output/backup-drills/<date>.md and .json. Exit code 1 on any failure.
 *
 * Usage: node scripts/backup-restore-drill.mjs [--branch CENTER] [--no-save]
 * Needs: logged-in supabase CLI, and @electric-sql/pglite (devDependency, or PGLITE_PATH=<dir
 * containing node_modules/@electric-sql/pglite>).
 */
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Supabase project of THIS warehouse. Required: set WMS_PROJECT_REF before running.
// Never the TKS WMS project (lljhiottyfvgomzazwig) or TRUEBLUE (suwaodhkmrvpzyuhzujf).
export const PROJECT_REF = (process.env.WMS_PROJECT_REF || '').trim();
const FORBIDDEN_REFS = ['lljhiottyfvgomzazwig', 'suwaodhkmrvpzyuhzujf'];
export const RESTORED_COLLECTIONS = ['stock', 'catalog', 'warehouses', 'settings'];
const MAX_AGE_HOURS = 26;

const args = process.argv.slice(2);
const argValue = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

// ---------- pure helpers (unit tested) ----------

export const sha256Hex = text => createHash('sha256').update(text, 'utf8').digest('hex');

/** Recomputes what capture_branch_backup records for a payload. */
export function summarizePayload(data) {
  const docs = Array.isArray(data?.documents) ? data.documents : [];
  let stockQty = 0;
  const perCollection = {};
  for (const d of docs) {
    perCollection[d.collection_name] = (perCollection[d.collection_name] || 0) + 1;
    if (d.collection_name === 'stock' && !String(d.document_id || '').startsWith('SYSTEM_')) stockQty += Number(d.payload?.qty) || 0;
  }
  return { documentCount: docs.length, stockQty, perCollection };
}

/** Same checks the app runs before importing a backup file. */
export function validatePayload(meta, raw) {
  const problems = [];
  if (sha256Hex(raw) !== meta.sha256) problems.push('Checksum SHA-256 tidak cocok');
  let data = null;
  try { data = JSON.parse(raw); } catch { problems.push('Isi backup bukan JSON yang valid'); return { ok: false, problems, data: null, summary: null }; }
  if (data?.branch?.id !== meta.branch_id) problems.push('Cabang di dalam backup berbeda');
  if (!Array.isArray(data?.documents)) problems.push('Daftar dokumen tidak ada');
  const docs = data?.documents || [];
  const keys = new Set();
  for (const d of docs) {
    if (d.branch_id !== meta.branch_id) { problems.push('Ada dokumen milik cabang lain'); break; }
    const k = `${d.collection_name}|${d.document_id}`;
    if (keys.has(k)) { problems.push('Ada dokumen duplikat'); break; }
    keys.add(k);
  }
  const summary = summarizePayload(data);
  if (summary.documentCount !== Number(meta.document_count)) problems.push(`Jumlah dokumen ${summary.documentCount} ≠ tercatat ${meta.document_count}`);
  if (Math.abs(summary.stockQty - Number(meta.stock_qty)) > 1e-6) problems.push(`Total qty stok ${summary.stockQty} ≠ tercatat ${meta.stock_qty}`);
  return { ok: problems.length === 0, problems, data, summary };
}

/** Rows the restore must produce: the backup's documents of the restored collections. */
export function expectedRestoredRows(data) {
  const map = new Map();
  for (const d of data.documents || []) {
    if (!RESTORED_COLLECTIONS.includes(d.collection_name)) continue;
    const payload = { ...d.payload };
    delete payload.__wms_revision;
    map.set(`${d.collection_name}|${d.document_id}`, payload);
  }
  return map;
}

const canonical = v => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
};

export function compareRows(expected, actualRows) {
  const actual = new Map(actualRows.map(r => [`${r.collection_name}|${r.document_id}`, r.payload]));
  const missing = [...expected.keys()].filter(k => !actual.has(k));
  const extra = [...actual.keys()].filter(k => !expected.has(k));
  const different = [...expected.keys()].filter(k => actual.has(k) && canonical(actual.get(k)) !== canonical(expected.get(k)));
  return { ok: !missing.length && !extra.length && !different.length, missing, extra, different, total: expected.size };
}

// ---------- production reads ----------

function prodQuery(sql) {
  const dir = mkdtempSync(path.join(tmpdir(), 'wms-drill-'));
  const file = path.join(dir, 'q.sql');
  writeFileSync(file, sql);
  try {
    const out = execSync(`npx supabase db query --remote=${PROJECT_REF} --read-only --output-format json --file "${file}"`, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    const json = JSON.parse(out.slice(out.indexOf('{')));
    return json.rows ?? json;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- local restore ----------

async function loadPglite() {
  try {
    return (await import('@electric-sql/pglite')).PGlite;
  } catch {
    const base = process.env.PGLITE_PATH;
    if (!base) throw new Error('PGlite tidak ditemukan. Pasang devDependency @electric-sql/pglite atau set PGLITE_PATH.');
    const entry = path.join(base, 'node_modules', '@electric-sql', 'pglite', 'dist', 'index.js');
    return (await import(pathToFileURL(entry).href)).PGlite;
  }
}

const STUB_SCHEMA = `
create role anon; create role authenticated;
create schema wms_private; create schema auth; create schema extensions;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true),'')::uuid $$;
-- pgcrypto digest() for text, as used by the backup functions.
create function extensions.digest(t text, alg text) returns bytea language sql immutable as $$ select sha256(convert_to(t,'UTF8')) $$;
create table public.branches(id text primary key, name text not null, created_at timestamptz not null default now(), operation_type text not null default 'B2B', sender_name text not null default '', sender_phone text not null default '');
create table public.profiles(id uuid primary key, role text, is_active boolean default true, branch_id text, full_name text, email text);
create table public.wms_documents(branch_id text not null, collection_name text not null, document_id text not null, payload jsonb not null, revision bigint not null default 1, primary key(branch_id,collection_name,document_id));
create function wms_private.bump_revision() returns trigger language plpgsql as $$ begin if tg_op='UPDATE' then new.revision=old.revision+1; end if; return new; end $$;
create trigger document_revision before update on public.wms_documents for each row execute function wms_private.bump_revision();
create table public.branch_transfers(id uuid primary key default gen_random_uuid(), source_branch text not null, destination_branch text not null, status text not null);
create table public.stock_movements(id bigint generated always as identity primary key, branch_id text not null);
create table public.activity_events(id bigint generated always as identity primary key, branch_id text not null, entity_type text not null, entity_id text not null, action text not null, actor_id uuid, actor_name text, before_data jsonb, after_data jsonb, reason text, operation_id text, created_at timestamptz not null default now());
create table public.branch_backups(id uuid primary key, branch_id text not null, kind text not null, document_count integer not null, stock_qty numeric not null, sha256 text not null, created_by uuid, created_at timestamptz not null default now(), captured_at timestamptz not null default now(), storage_status text default 'CLOUD');
create table wms_private.backup_payloads(id uuid primary key, payload_text text not null);
create function public.wms_is_admin() returns boolean language sql stable security definer set search_path='' as $$ select coalesce((select role in ('Admin','Administrator') from public.profiles where id=auth.uid() and is_active),false) $$;
create function wms_private.can_access_branch(target text) returns boolean language sql stable security definer set search_path='' as $$ select exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_active and (p.role='Administrator' or p.branch_id=target)) $$;
`;

const ADMIN = '00000000-0000-4000-8000-00000000a001';

/** Restores one backup locally with production's own functions. */
export async function restoreLocally(PGlite, { meta, raw, data, functionDefs }) {
  const db = new PGlite();
  try {
    await db.exec(STUB_SCHEMA);
    for (const def of functionDefs) await db.exec(def);
    await db.query(`insert into public.branches(id,name) values($1,$2)`, [meta.branch_id, data.branch?.name || meta.branch_id]);
    await db.query(`insert into public.profiles(id,role,is_active,branch_id,full_name) values($1,'Administrator',true,$2,'Uji Pemulihan')`, [ADMIN, meta.branch_id]);

    // Damaged starting point: a third of the rows lost, some quantities changed, junk rows added.
    const expected = expectedRestoredRows(data);
    const rows = [...expected.entries()];
    let i = 0;
    for (const [key, payload] of rows) {
      i += 1;
      if (i % 3 === 0) continue;
      const [collection, documentId] = key.split(/\|(.*)/s);
      const damaged = i % 5 === 0 && collection === 'stock' ? { ...payload, qty: (Number(payload.qty) || 0) + 7 } : payload;
      await db.query(`insert into public.wms_documents(branch_id,collection_name,document_id,payload) values($1,$2,$3,$4)`, [meta.branch_id, collection, documentId, damaged]);
    }
    for (let j = 0; j < 5; j += 1) {
      await db.query(`insert into public.wms_documents(branch_id,collection_name,document_id,payload) values($1,'stock',$2,$3)`, [meta.branch_id, `DRILL_JUNK_${j}`, { skuId: 'JUNK', qty: 1 }]);
    }

    await db.query(`insert into public.branch_backups(id,branch_id,kind,document_count,stock_qty,sha256,captured_at) values($1,$2,'DAILY',$3,$4,$5,$6)`,
      [meta.id, meta.branch_id, meta.document_count, meta.stock_qty, meta.sha256, meta.captured_at]);
    await db.query(`insert into wms_private.backup_payloads(id,payload_text) values($1,$2)`, [meta.id, raw]);

    await db.exec(`select set_config('test.uid','${ADMIN}',false)`);
    const t0 = Date.now();
    const preview = (await db.query(`select public.branch_backup_action('preview',$1,$2,null,null,null) r`, [meta.branch_id, meta.id])).rows[0].r;
    const result = (await db.query(`select public.branch_backup_action('restore',$1,$2,$3,'Uji pemulihan backup terjadwal',null) r`, [meta.branch_id, meta.id, preview.token])).rows[0].r;
    const ms = Date.now() - t0;

    const actual = (await db.query(`select collection_name, document_id, payload from public.wms_documents where branch_id=$1 and collection_name = any($2)`, [meta.branch_id, RESTORED_COLLECTIONS])).rows;
    const comparison = compareRows(expected, actual);
    const safety = (await db.query(`select count(*)::int n from public.branch_backups where kind='BEFORE_RESTORE'`)).rows[0].n;
    const logged = (await db.query(`select count(*)::int n from public.activity_events where action='BACKUP_RESTORE'`)).rows[0].n;
    return { preview, result, ms, comparison, safetyBackup: safety === 1, auditLogged: logged === 1 };
  } finally {
    await db.close();
  }
}

// ---------- main ----------

async function main() {
  const onlyBranch = argValue('--branch');
  const save = !args.includes('--no-save');
  const started = new Date();
  const stamp = started.toISOString().slice(0, 10);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!PROJECT_REF) { console.error('Isi dulu WMS_PROJECT_REF (project ref Supabase gudang ini).'); process.exit(1); }
  if (FORBIDDEN_REFS.includes(PROJECT_REF)) { console.error(`Project ${PROJECT_REF} bukan milik gudang ini. Dibatalkan.`); process.exit(1); }
  const PGlite = await loadPglite();

  console.log(`Uji pemulihan backup WMS (${PROJECT_REF}) — produksi hanya dibaca.`);
  const [defsRow] = prodQuery(`select json_build_object(
    'defs', json_build_array(
      pg_get_functiondef('wms_private.capture_branch_backup(text,text)'::regprocedure),
      pg_get_functiondef('wms_private.is_hq()'::regprocedure),
      (select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='wms_private' and p.proname='operational_state_hash' limit 1),
      pg_get_functiondef('wms_private.branch_backup_action(text,text,uuid,text,text,jsonb)'::regprocedure),
      pg_get_functiondef('public.branch_backup_action(text,text,uuid,text,text,jsonb)'::regprocedure)),
    'latest', (select json_agg(x order by x.branch_id) from (
      select distinct on (b.branch_id) b.id, b.branch_id, b.kind, b.document_count, b.stock_qty, b.sha256, b.captured_at, length(p.payload_text) as bytes
      from public.branch_backups b join wms_private.backup_payloads p on p.id=b.id
      where b.kind='DAILY' order by b.branch_id, b.captured_at desc) x),
    'branches', (select json_agg(id order by id) from public.branches)
  ) r`);
  const { defs, latest, branches } = defsRow.r;
  const results = [];
  for (const branch of branches) {
    if (onlyBranch && branch !== onlyBranch) continue;
    const meta = (latest || []).find(m => m.branch_id === branch);
    const entry = { branch, ok: false, problems: [] };
    results.push(entry);
    if (!meta) { entry.problems.push('Tidak ada backup harian untuk cabang ini'); console.log(`✖ ${branch}: tidak ada backup harian`); continue; }
    entry.backupId = meta.id;
    entry.capturedAt = meta.captured_at;
    entry.ageHours = Math.round(((started - new Date(meta.captured_at)) / 36e5) * 10) / 10;
    entry.bytes = meta.bytes;
    if (entry.ageHours > MAX_AGE_HOURS) entry.problems.push(`Backup terakhir sudah ${entry.ageHours} jam (batas ${MAX_AGE_HOURS} jam)`);

    const [payloadRow] = prodQuery(`select payload_text from wms_private.backup_payloads where id='${meta.id}'`);
    const raw = payloadRow.payload_text;
    const check = validatePayload(meta, raw);
    entry.integrity = { ok: check.ok, problems: check.problems, summary: check.summary };
    entry.problems.push(...check.problems);

    if (save) {
      const dir = path.join(root, 'output', 'backups', branch);
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${meta.captured_at.slice(0, 10)}_${meta.id.slice(0, 8)}.json`);
      writeFileSync(file, JSON.stringify({ format: 'BLUES_WMS_BACKUP', version: 1, backup_id: meta.id, branch_id: branch, created_at: meta.captured_at, sha256: meta.sha256, payload_text: raw }));
      entry.savedTo = path.relative(root, file);
    }

    if (check.data) {
      try {
        const r = await restoreLocally(PGlite, { meta, raw, data: check.data, functionDefs: defs });
        entry.restore = { ms: r.ms, stats: { add: r.result.add, update: r.result.update, remove: r.result.remove }, comparison: { ok: r.comparison.ok, total: r.comparison.total, missing: r.comparison.missing.length, extra: r.comparison.extra.length, different: r.comparison.different.length }, safetyBackup: r.safetyBackup, auditLogged: r.auditLogged };
        if (!r.comparison.ok) entry.problems.push(`Hasil pemulihan berbeda: ${r.comparison.missing.length} hilang, ${r.comparison.extra.length} lebih, ${r.comparison.different.length} beda isi`);
        if (!r.safetyBackup) entry.problems.push('Backup pengaman sebelum pemulihan tidak dibuat');
        if (!r.auditLogged) entry.problems.push('Pemulihan tidak tercatat di log aktivitas');
      } catch (e) {
        entry.problems.push('Pemulihan gagal: ' + e.message);
      }
    }
    entry.ok = entry.problems.length === 0;
    console.log(`${entry.ok ? '✔' : '✖'} ${branch}: backup ${meta.captured_at} (${entry.ageHours} jam), ${check.summary?.documentCount ?? '?'} dokumen` +
      (entry.restore ? `, dipulihkan ${entry.restore.comparison.total} baris dalam ${entry.restore.ms} ms` : '') +
      (entry.problems.length ? ` — ${entry.problems.join('; ')}` : ''));
  }

  const ok = results.length > 0 && results.every(r => r.ok);
  const report = { project: PROJECT_REF, startedAt: started.toISOString(), ok, results };
  const outDir = path.join(root, 'output', 'backup-drills');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, `${stamp}.json`), JSON.stringify(report, null, 2));
  const md = [
    `# Uji pemulihan backup — ${stamp}`,
    '',
    `Hasil: **${ok ? 'LULUS' : 'GAGAL'}** · proyek ${PROJECT_REF} · produksi hanya dibaca`,
    '',
    '| Cabang | Backup | Umur | Dokumen | Checksum & jumlah | Pemulihan | Masalah |',
    '|---|---|---|---|---|---|---|',
    ...results.map(r => `| ${r.branch} | ${r.capturedAt ?? '-'} | ${r.ageHours ?? '-'} jam | ${r.integrity?.summary?.documentCount ?? '-'} | ${r.integrity ? (r.integrity.ok ? 'OK' : 'GAGAL') : '-'} | ${r.restore ? `${r.restore.comparison.ok ? 'OK' : 'GAGAL'} (${r.restore.comparison.total} baris, ${r.restore.ms} ms)` : '-'} | ${r.problems.join('; ') || '-'} |`),
    '',
    'Pemulihan diuji di database lokal sementara memakai fungsi pemulihan yang disalin dari produksi, dimulai dari data yang sengaja dirusak.',
    save ? 'Salinan backup tersimpan di output/backups/ (format sama dengan ekspor di aplikasi; bisa diimpor kembali).' : '',
  ].join('\n');
  writeFileSync(path.join(outDir, `${stamp}.md`), md + '\n');

  if (save) {
    const dir = path.join(root, 'output', 'backups');
    let total = 0;
    for (const b of readdirSync(dir)) for (const f of readdirSync(path.join(dir, b))) total += statSync(path.join(dir, b, f)).size;
    console.log(`Salinan lokal: output/backups (${(total / 1048576).toFixed(1)} MB total)`);
  }
  console.log(`Laporan: output/backup-drills/${stamp}.md — ${ok ? 'LULUS' : 'GAGAL'}`);
  process.exitCode = ok ? 0 : 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main().catch(e => { console.error('Uji pemulihan gagal dijalankan:', e.message); process.exitCode = 1; });

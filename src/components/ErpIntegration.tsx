import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, KeyRound, Link2, RefreshCw, ShieldOff, Webhook } from 'lucide-react';
import { getActiveBranch, supabase } from '../supabase';

interface KeyStatus {
  configured: boolean;
  branchId: string;
  keyPrefix?: string;
  createdAt?: string;
  createdBy?: string;
  lastUsedAt?: string | null;
}

interface ErpEvent {
  id: number;
  type: string;
  documentId?: string;
  createdAt: string;
  data: Record<string, any>;
}

const EVENT_LABELS: Record<string, string> = {
  'order.created': 'Order dibuat',
  'order.completed': 'Order selesai (stok terpotong)',
  'order.shipped': 'Order dikirim',
  'order.cancelled': 'Order dibatalkan',
  'inbound.received': 'Barang masuk diterima',
  'stock.changed': 'Stok berubah',
};

const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('id-ID') : '-');

function eventSummary(e: ErpEvent) {
  const d = e.data || {};
  if (e.type === 'stock.changed') return `${d.skuId} @ ${d.location}: ${d.qtyBefore} → ${d.qtyAfter} (${d.delta > 0 ? '+' : ''}${d.delta})`;
  if (e.type === 'inbound.received') return `${d.poNumber || '-'} · ${d.skuId} · terima ${d.acceptedQty ?? d.receivedQty ?? '-'} pcs`;
  return `${d.referenceNumber || '-'} · ${d.skuId} × ${d.qty}${d.bundleSkuId ? ` (bundle ${d.bundleSkuId} ×${d.bundleQty})` : ''}`;
}

function CopyButton({ text, label = 'Salin' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          window.prompt('Salin teks ini:', text);
        }
      }}
      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-700"
    >
      {done ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />} {done ? 'Tersalin' : label}
    </button>
  );
}

export default function ErpIntegration() {
  const branch = getActiveBranch();
  const supabaseUrl = String(import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '');
  const eventsUrl = `${supabaseUrl}/rest/v1/rpc/erp_events`;
  const stockUrl = `${supabaseUrl}/rest/v1/rpc/erp_stock`;
  const orderUrl = `${supabaseUrl}/rest/v1/rpc/erp_create_order`;

  const [status, setStatus] = useState<KeyStatus | null>(null);
  const [events, setEvents] = useState<ErpEvent[]>([]);
  const [newKey, setNewKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!supabase) return;
    setError('');
    const [s, e] = await Promise.all([
      supabase.rpc('erp_api_key_status', { p_branch_id: branch }),
      supabase.rpc('erp_recent_events', { p_branch_id: branch, p_limit: 30 }),
    ]);
    if (s.error) setError(s.error.message);
    else setStatus(s.data as KeyStatus);
    if (!e.error) setEvents((e.data as ErpEvent[]) || []);
  }, [branch]);

  useEffect(() => {
    load();
  }, [load]);

  const rotate = async () => {
    if (!supabase) return;
    const msg = status?.configured
      ? `Buat API key baru untuk cabang ${branch}?\n\nKey lama LANGSUNG tidak berlaku. ERP harus memakai key baru.`
      : `Buat API key ERP untuk cabang ${branch}?`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    setError('');
    const { data, error: err } = await supabase.rpc('erp_api_key_rotate', { p_branch_id: branch });
    setBusy(false);
    if (err) return setError(err.message);
    setNewKey(String((data as any)?.apiKey || ''));
    load();
  };

  const revoke = async () => {
    if (!supabase || !window.confirm(`Cabut API key ERP cabang ${branch}? ERP tidak bisa mengambil data sampai key baru dibuat.`)) return;
    setBusy(true);
    const { error: err } = await supabase.rpc('erp_api_key_revoke', { p_branch_id: branch });
    setBusy(false);
    if (err) return setError(err.message);
    setNewKey('');
    load();
  };

  const keyForSample = newKey || '<API_KEY_ERP>';
  const curlEvents = useMemo(
    () =>
      `curl -X POST '${eventsUrl}' \\\n  -H 'apikey: ${anonKey}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"p_api_key":"${keyForSample}","p_after":0,"p_limit":200}'`,
    [eventsUrl, anonKey, keyForSample]
  );
  const curlStock = useMemo(
    () =>
      `curl -X POST '${stockUrl}' \\\n  -H 'apikey: ${anonKey}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"p_api_key":"${keyForSample}"}'`,
    [stockUrl, anonKey, keyForSample]
  );
  const curlOrder = useMemo(
    () =>
      `curl -X POST '${orderUrl}' \\\n  -H 'apikey: ${anonKey}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"p_api_key":"${keyForSample}","p_order":{"orderNumber":"SO-2026-0001","customerName":"Toko Maju","noPo":"PO-123","warehouseId":"WH-CENTRAL","items":[{"skuId":"SKU-A","qty":24},{"skuId":"PAKET-A","qty":2}]}}'`,
    [orderUrl, anonKey, keyForSample]
  );

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-5">
        <h2 className="flex items-center gap-2 text-lg font-black text-slate-100">
          <Link2 className="h-5 w-5 text-indigo-400" /> Integrasi ERP · Cabang {branch}
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          ERP (Accurate, Odoo, Mabang, SAP, atau middleware) terhubung lewat API: mengambil event order/inbound/stok dan posisi
          stok terkini, serta mengirim order baru ke WMS. Setiap cabang punya API key sendiri.
        </p>
      </div>

      {error && <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</div>}

      <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-5 space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-black text-slate-100">
          <KeyRound className="h-4 w-4 text-amber-400" /> API Key
        </h3>
        {status?.configured ? (
          <div className="grid gap-1 text-xs text-slate-300 sm:grid-cols-2">
            <div>Key aktif: <span className="font-mono text-slate-100">{status.keyPrefix}…</span></div>
            <div>Dibuat: {fmt(status.createdAt)} oleh {status.createdBy || '-'}</div>
            <div>Terakhir dipakai ERP: {fmt(status.lastUsedAt)}</div>
          </div>
        ) : (
          <p className="text-xs text-slate-400">Belum ada API key untuk cabang ini.</p>
        )}
        {newKey && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
            <p className="text-xs font-bold text-amber-200">Simpan key ini sekarang. Key hanya ditampilkan sekali.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="break-all rounded bg-slate-900 px-2 py-1 text-[11px] text-amber-100">{newKey}</code>
              <CopyButton text={newKey} label="Salin key" />
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={rotate} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50">
            <KeyRound className="h-4 w-4" /> {status?.configured ? 'Buat Key Baru (ganti)' : 'Buat API Key'}
          </button>
          {status?.configured && (
            <button type="button" disabled={busy} onClick={revoke} className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 px-3 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/10 disabled:opacity-50">
              <ShieldOff className="h-4 w-4" /> Cabut Key
            </button>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-5 space-y-4 text-xs text-slate-300">
        <h3 className="flex items-center gap-2 text-sm font-black text-slate-100">
          <Webhook className="h-4 w-4 text-emerald-400" /> Cara ERP memanggil API
        </h3>
        <p>
          Semua panggilan memakai <b>POST</b> dengan header <code className="text-slate-100">apikey</code> (anon key project, aman dibagikan)
          dan body JSON berisi <code className="text-slate-100">p_api_key</code> (rahasia, dari tombol di atas).
        </p>
        <div className="space-y-2">
          <div className="font-bold text-slate-100">1. Event (order, inbound, stok)</div>
          <p>
            Simpan <code>nextCursor</code> dari jawaban, kirim lagi sebagai <code>p_after</code> pada panggilan berikutnya (mis. tiap 1–5 menit).
            Selama <code>hasMore</code> = true, panggil lagi segera. Event disimpan 30 hari.
          </p>
          <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3 text-[11px] text-emerald-200">{curlEvents}</pre>
          <CopyButton text={curlEvents} label="Salin contoh" />
        </div>
        <div className="space-y-2">
          <div className="font-bold text-slate-100">2. Posisi stok per SKU</div>
          <p>
            Jawaban berisi <code>onHand</code> (fisik), <code>pickable</code> (layak jual, tanpa karantina/rusak/expired),
            <code> reserved</code> (terkunci order belum dipick) dan <code>available</code> = pickable − reserved.
            Opsional <code>p_warehouse_id</code> untuk satu gudang.
          </p>
          <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3 text-[11px] text-emerald-200">{curlStock}</pre>
          <CopyButton text={curlStock} label="Salin contoh" />
        </div>
        <div className="space-y-2">
          <div className="font-bold text-slate-100">3. ERP kirim order ke WMS</div>
          <p>
            Order masuk sebagai <b>Pending</b> (sama seperti Import Excel): stok dialokasikan FEFO dari stok bebas, lalu menunggu picking.
            Paket otomatis dipecah jadi komponen. Jika stok kurang, seluruh order ditolak dengan rincian SKU yang kurang.
            Mengirim ulang <code>orderNumber</code> yang sama aman: WMS mengembalikan order yang sudah ada (<code>duplicate: true</code>).
          </p>
          <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3 text-[11px] text-emerald-200">{curlOrder}</pre>
          <CopyButton text={curlOrder} label="Salin contoh" />
        </div>
        <div>
          <div className="font-bold text-slate-100">Jenis event</div>
          <ul className="mt-1 grid gap-1 sm:grid-cols-2">
            {Object.entries(EVENT_LABELS).map(([k, v]) => (
              <li key={k}><code className="text-indigo-300">{k}</code> — {v}</li>
            ))}
          </ul>
          <p className="mt-2 text-slate-500">Event order dikirim per baris (per SKU/lokasi). Kelompokkan dengan <code>referenceNumber</code>. Baris dari paket membawa <code>bundleSkuId</code> dan <code>bundleQty</code>.</p>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black text-slate-100">Event terbaru</h3>
          <button type="button" onClick={load} className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-800">
            <RefreshCw className="h-3.5 w-3.5" /> Muat ulang
          </button>
        </div>
        {events.length === 0 ? (
          <p className="mt-3 text-xs text-slate-500">Belum ada event. Event muncul saat ada order, barang masuk, atau perubahan stok.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="text-slate-500">
                <tr><th className="p-1.5">#</th><th className="p-1.5">Waktu</th><th className="p-1.5">Jenis</th><th className="p-1.5">Ringkasan</th></tr>
              </thead>
              <tbody>
                {events.map(e => (
                  <tr key={e.id} className="border-t border-slate-800 text-slate-300">
                    <td className="p-1.5 font-mono">{e.id}</td>
                    <td className="p-1.5 whitespace-nowrap">{fmt(e.createdAt)}</td>
                    <td className="p-1.5 whitespace-nowrap"><code className="text-indigo-300">{e.type}</code></td>
                    <td className="p-1.5">{eventSummary(e)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

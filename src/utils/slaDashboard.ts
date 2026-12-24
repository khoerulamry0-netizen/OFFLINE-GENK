import type { OutboundItem } from '../types';
import { isBranchTransferOrder } from './branchTransferOrders';
import { buildShipments, wibDate } from './shipments';

const HOUR = 3600_000, DAY = 24 * HOUR, WIB = 7 * HOUR;
export const SLA_SETTINGS_ID = 'sla_targets';

export interface SlaSettings {
  readyHours: number | null; shippedHours: number | null; deliveredDays: number | null;
  /** false = 24 jam; true = hanya jam kerja di bawah. */
  workOnly: boolean; workStart: string; workEnd: string;
  /** 0 = Minggu … 6 = Sabtu. */
  workDays: number[];
}
export const DEFAULT_SLA_SETTINGS: SlaSettings = { readyHours: null, shippedHours: null, deliveredDays: null, workOnly: false, workStart: '08:00', workEnd: '17:00', workDays: [1, 2, 3, 4, 5, 6] };

const minutes = (value: string) => { const m = /^(\d{2}):(\d{2})$/.exec(value); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : NaN; };
export function normalizeSlaSettings(value: unknown): SlaSettings {
  const v = (value || {}) as Partial<SlaSettings>;
  const target = (n: unknown) => (typeof n === 'number' && n > 0 && n <= 1000 ? n : null);
  const start = String(v.workStart || ''), end = String(v.workEnd || '');
  const hoursOk = minutes(start) < minutes(end);
  const days = Array.isArray(v.workDays) ? v.workDays.filter(d => Number.isInteger(d) && d >= 0 && d <= 6) : [];
  return {
    readyHours: target(v.readyHours), shippedHours: target(v.shippedHours), deliveredDays: target(v.deliveredDays), workOnly: v.workOnly === true,
    workStart: hoursOk ? start : DEFAULT_SLA_SETTINGS.workStart, workEnd: hoursOk ? end : DEFAULT_SLA_SETTINGS.workEnd,
    workDays: days.length ? days : DEFAULT_SLA_SETTINGS.workDays,
  };
}

/** Milliseconds between two moments, counting only working hours (WIB) when the setting asks for it. */
export function elapsedMs(start: number, end: number, s: SlaSettings): number {
  if (!(end > start)) return 0;
  if (!s.workOnly) return end - start;
  let total = 0;
  for (let day = Math.floor((start + WIB) / DAY) * DAY; day < end + WIB; day += DAY) {
    if (!s.workDays.includes(new Date(day).getUTCDay())) continue;
    const from = day - WIB + minutes(s.workStart) * 60_000, to = day - WIB + minutes(s.workEnd) * 60_000;
    total += Math.max(0, Math.min(end, to) - Math.max(start, from));
  }
  return total;
}

export type StageStatus = 'ON_TIME' | 'LATE' | 'RUNNING' | 'NO_TARGET';
export interface StageResult { value: number; done: boolean; status: StageStatus }
export interface OrderSla {
  ref: string; orderNumber: string; customerName: string; pickStart: string; pickEnd: string; packStart: string; readyAt: string; shippedAt: string; deliveredDate: string;
  ready: StageResult; shipped: StageResult; delivered: StageResult;
}
export interface StageSummary { done: number; onTime: number; late: number; running: number; average: number | null; percent: number | null }
export interface WorkSummary { orders: number; sku: number; pcs: number; hours: number; pcsPerHour: number | null; skuPerHour: number | null; untimed: number }
export interface PersonWork { name: string; pick: WorkSummary; pack: WorkSummary }
export interface HourRow { hour: number; pickPcs: number; packPcs: number; pickSku: number; packSku: number }
export interface LogisticSla { name: string; slaDays: number | null; shipped: number; delivered: number; onTime: number; late: number; running: number; averageDays: number | null; percent: number | null }

const time = (value?: string) => (value ? Date.parse(value) : NaN);
const isQuick = (o: OutboundItem) => Boolean(o.isQuickOutbound) || o.outboundType === 'quick' || (o.referenceNumber || '').startsWith('OUT-QUICK-');
const percent = (good: number, bad: number) => (good + bad ? Math.round((good / (good + bad)) * 100) : null);
const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const stage = (value: number, done: boolean, target: number | null): StageResult => ({
  value, done, status: target === null ? 'NO_TARGET' : value > target ? 'LATE' : done ? 'ON_TIME' : 'RUNNING',
});
/** Late includes orders that are not finished yet but already passed the target. */
function summarize(results: StageResult[]): StageSummary {
  const count = (status: StageStatus) => results.filter(r => r.status === status).length;
  const onTime = count('ON_TIME'), late = count('LATE');
  return { done: results.filter(r => r.done).length, onTime, late, running: results.filter(r => !r.done && r.status !== 'LATE').length, average: average(results.filter(r => r.done).map(r => r.value)), percent: percent(onTime, late) };
}

type Job = { person: string; start: number; end: number; pcs: number; skus: Set<string> };
/** Orders picked together overlap in time, so hours are the union of each person's jobs, not their sum. */
function workSummary(jobs: Job[], s: SlaSettings): WorkSummary {
  const timed = jobs.filter(j => j.end > j.start);
  const byPerson = new Map<string, Job[]>();
  for (const job of timed) byPerson.set(job.person, [...(byPerson.get(job.person) || []), job]);
  let ms = 0;
  for (const list of byPerson.values()) {
    list.sort((a, b) => a.start - b.start);
    let from = list[0].start, to = list[0].end;
    for (const job of list.slice(1)) {
      if (job.start <= to) to = Math.max(to, job.end);
      else { ms += elapsedMs(from, to, s); from = job.start; to = job.end; }
    }
    ms += elapsedMs(from, to, s);
  }
  const sum = (list: Job[], get: (j: Job) => number) => list.reduce((n, j) => n + get(j), 0);
  const hours = ms / HOUR, rate = (n: number) => (ms >= 60_000 ? n / hours : null);
  return {
    orders: jobs.length, sku: sum(jobs, j => j.skus.size), pcs: sum(jobs, j => j.pcs), hours,
    pcsPerHour: rate(sum(timed, j => j.pcs)), skuPerHour: rate(sum(timed, j => j.skus.size)), untimed: jobs.length - timed.length,
  };
}

/** from/to are WIB dates (YYYY-MM-DD), both inclusive. */
export function computeSlaDashboard(orders: OutboundItem[], opts: { from: string; to: string; settings: SlaSettings; now?: Date }) {
  const { from, to, settings } = opts, now = (opts.now || new Date()).getTime(), today = wibDate(new Date(now));
  const inRange = (ms: number) => { if (!Number.isFinite(ms)) return false; const d = wibDate(new Date(ms)); return d >= from && d <= to; };
  const groups = new Map<string, OutboundItem[]>();
  for (const o of orders) {
    if (o.status === 'Cancelled' || isQuick(o)) continue;
    const list = groups.get(o.referenceNumber); if (list) list.push(o); else groups.set(o.referenceNumber, [o]);
  }
  const sla: OrderSla[] = [], picks: Job[] = [], packs: Job[] = [];
  const hourly: HourRow[] = Array.from({ length: 24 }, (_, hour) => ({ hour, pickPcs: 0, packPcs: 0, pickSku: 0, packSku: 0 }));
  let withoutStart = 0;
  for (const [ref, rows] of groups) {
    const all = (key: 'pickStartAt' | 'pickedAt' | 'packStartAt' | 'completedAt') => rows.map(r => time(r[key])).filter(Number.isFinite);
    const first = (list: number[]) => (list.length ? Math.min(...list) : NaN), last = (list: number[]) => (list.length ? Math.max(...list) : NaN);
    const allPicked = rows.every(r => Number.isFinite(time(r.pickedAt))), allDone = rows.every(r => r.status === 'Completed');
    const pickStart = first(all('pickStartAt')), pickEnd = allPicked ? last(all('pickedAt')) : NaN;
    const packStart = first(all('packStartAt')), readyAt = allDone ? last(all('completedAt')) : NaN;
    // Selesai langsung tanpa proses picking/packing: bukan pekerjaan picker/packer.
    if (allDone && !Number.isFinite(pickStart) && readyAt - pickEnd <= 5000) continue;
    const pcs = rows.reduce((n, r) => n + (Number(r.qty) || 0), 0), skus = new Set(rows.map(r => r.skuId.trim().toUpperCase()));
    const text = (key: keyof OutboundItem) => String(rows.find(r => r[key])?.[key] ?? '');
    if (inRange(pickEnd)) {
      picks.push({ person: text('pickedBy') || '-', start: pickStart, end: pickEnd, pcs, skus });
      const h = hourly[new Date(pickEnd + WIB).getUTCHours()]; h.pickPcs += pcs; h.pickSku += skus.size;
    }
    if (inRange(readyAt)) {
      packs.push({ person: text('packedBy') || '-', start: packStart, end: readyAt, pcs, skus });
      const h = hourly[new Date(readyAt + WIB).getUTCHours()]; h.packPcs += pcs; h.packSku += skus.size;
    }
    if (rows.some(isBranchTransferOrder)) continue;
    if (!Number.isFinite(pickStart)) { if (inRange(pickEnd)) withoutStart++; continue; }
    if (!inRange(pickStart)) continue;
    const shippedAt = allDone && rows.some(r => r.shipped) ? time(text('shippedAt')) : NaN;
    const deliveredDate = Number.isFinite(shippedAt) ? text('deliveredDate') : '';
    const hours = (end: number) => elapsedMs(pickStart, Number.isFinite(end) ? end : now, settings) / HOUR;
    const iso = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString() : '');
    sla.push({
      ref, orderNumber: text('orderNumber') || ref, customerName: text('customerName'), pickStart: iso(pickStart), pickEnd: iso(pickEnd), packStart: iso(packStart), readyAt: iso(readyAt), shippedAt: iso(shippedAt), deliveredDate,
      ready: stage(hours(readyAt), Number.isFinite(readyAt), settings.readyHours),
      shipped: stage(hours(shippedAt), Number.isFinite(shippedAt), settings.shippedHours),
      delivered: stage((Date.parse(deliveredDate || today) - Date.parse(wibDate(new Date(pickStart)))) / DAY, !!deliveredDate, settings.deliveredDays),
    });
  }
  sla.sort((a, b) => b.pickStart.localeCompare(a.pickStart));

  const names = [...new Set([...picks, ...packs].map(j => j.person))];
  const people: PersonWork[] = names.map(name => ({ name, pick: workSummary(picks.filter(j => j.person === name), settings), pack: workSummary(packs.filter(j => j.person === name), settings) }))
    .sort((a, b) => b.pick.pcs + b.pack.pcs - a.pick.pcs - a.pack.pcs);

  const byLogistic = new Map<string, ReturnType<typeof buildShipments>>();
  for (const s of buildShipments(orders, today)) if (s.shippedAt && inRange(time(s.shippedAt))) byLogistic.set(s.logisticName || 'Belum diisi', [...(byLogistic.get(s.logisticName || 'Belum diisi') || []), s]);
  const logistics: LogisticSla[] = [...byLogistic].map(([name, list]) => {
    const count = (...ids: string[]) => list.filter(s => ids.includes(s.sla)).length;
    const onTime = count('ON_TIME'), late = count('LATE', 'OVERDUE'), delivered = list.filter(s => s.deliveredDate);
    const targets = [...new Set(list.map(s => s.slaDays))];
    return {
      name, slaDays: targets.length === 1 ? targets[0] : null, shipped: list.length, delivered: delivered.length, onTime, late, running: list.length - delivered.length - count('OVERDUE'),
      averageDays: average(delivered.map(s => (Date.parse(s.deliveredDate) - Date.parse(wibDate(s.shippedAt))) / DAY)), percent: percent(onTime, late),
    };
  }).sort((a, b) => b.shipped - a.shipped);

  return {
    orders: sla, withoutStart, logistics, people, hourly, pick: workSummary(picks, settings), pack: workSummary(packs, settings),
    ready: summarize(sla.map(o => o.ready)), shipped: summarize(sla.map(o => o.shipped)), delivered: summarize(sla.map(o => o.delivered)),
  };
}

export function formatHours(hours: number): string {
  const total = Math.round(hours * 60);
  return total < 60 ? `${total} mnt` : `${Math.floor(total / 60)} jam${total % 60 ? ` ${total % 60} mnt` : ''}`;
}
export const formatDays = (days: number) => `${days.toLocaleString('id-ID', { maximumFractionDigits: 1 })} hari`;

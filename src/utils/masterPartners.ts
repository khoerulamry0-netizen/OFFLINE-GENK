import { normalizeCustomerKey } from './outboundEdPolicy';

export type PaymentStatus = 'KIRIM' | 'HOLD' | 'TERMINATE';
export const PAYMENT_STATUSES: Array<{ id: PaymentStatus; label: string; hint: string }> = [
  { id: 'KIRIM', label: 'Kirim', hint: 'Order bisa diproses' },
  { id: 'HOLD', label: 'Hold', hint: 'Order boleh masuk, picking terkunci' },
  { id: 'TERMINATE', label: 'Terminate', hint: 'Order baru ditolak' },
];

export interface Logistic {
  id: string; name: string; sla_days: number; is_active: boolean; notes: string; updated_at: string; updated_by: string;
}
export interface Distributor {
  id: string; code: string; name: string; address: string; phone: string; logistic_id: string | null;
  payment_status: PaymentStatus; status_reason: string; status_updated_at: string; status_updated_by: string;
  notes: string; updated_at: string; updated_by: string;
}
export interface DistributorInput {
  id?: string; code: string; name: string; address: string; phone: string; logisticId: string; notes: string;
}

export const statusLabel = (status: PaymentStatus) => PAYMENT_STATUSES.find(s => s.id === status)?.label || status;

export function findDistributor(customerName: string | undefined, distributors: Distributor[]): Distributor | undefined {
  const key = normalizeCustomerKey(customerName);
  return key ? distributors.find(d => normalizeCustomerKey(d.name) === key) : undefined;
}

/**
 * Distributor whose status decides whether an order may go out. Names with extra words
 * ("PS 18+1 CV BORNEO ...", "TESTER PT MATAHARI ...") count as the distributor they contain; the longest name wins.
 */
export function findPaymentDistributor(customerName: string | undefined, distributors: Distributor[]): Distributor | undefined {
  const exact = findDistributor(customerName, distributors);
  if (exact) return exact;
  const key = ` ${normalizeCustomerKey(customerName)} `;
  let best: Distributor | undefined, length = 0;
  for (const d of distributors) {
    const name = normalizeCustomerKey(d.name);
    if (name.length > length && key.includes(` ${name} `)) { best = d; length = name.length; }
  }
  return best;
}

/** Why an order may not be picked, or '' when it may. The server enforces the same rule (SQL 12 and 16). */
export function pickingBlock(order: { customerName?: string; branchTransferId?: string }, distributors: Distributor[]): '' | 'HOLD' | 'TERMINATE' {
  if (order.branchTransferId) return '';
  const status = findPaymentDistributor(order.customerName, distributors)?.payment_status;
  return status === 'HOLD' || status === 'TERMINATE' ? status : '';
}

export const DISTRIBUTOR_COLUMNS = ['Kode', 'Nama Distributor', 'Alamat', 'No HP', 'Logistik', 'Catatan'] as const;

const cell = (value: unknown) => String(value ?? '').trim();
const header = (value: unknown) => cell(value).toLowerCase().replace(/[^a-z]/g, '');
const ALIASES: Record<keyof Omit<DistributorInput, 'id' | 'logisticId'> | 'logistic', string[]> = {
  code: ['kode', 'kodedistributor', 'code'],
  name: ['namadistributor', 'nama', 'distributor', 'name'],
  address: ['alamat', 'address'],
  phone: ['nohp', 'telepon', 'notelepon', 'hp', 'phone'],
  logistic: ['logistik', 'logistic', 'ekspedisi'],
  notes: ['catatan', 'notes'],
};

/** Reads an Excel table (first row = header). Every problem is reported with its row number; nothing is guessed. */
export function parseDistributorTable(table: unknown[][], logistics: Logistic[], existing: Distributor[]): { rows: DistributorInput[]; errors: string[] } {
  const head = (table[0] || []).map(header);
  const col = Object.fromEntries(Object.entries(ALIASES).map(([key, names]) => [key, head.findIndex(h => names.includes(h))])) as Record<keyof typeof ALIASES, number>;
  if (col.code < 0 || col.name < 0) return { rows: [], errors: ['Kolom "Kode" dan "Nama Distributor" wajib ada di baris pertama.'] };
  const rows: DistributorInput[] = [], errors: string[] = [];
  const codes = new Map<string, number>(), names = new Map<string, number>();
  table.slice(1).forEach((line, index) => {
    if (!line.some(value => cell(value))) return;
    const no = index + 2;
    const get = (key: keyof typeof ALIASES) => (col[key] < 0 ? '' : cell(line[col[key]]));
    const code = get('code').toUpperCase(), name = get('name'), key = normalizeCustomerKey(name);
    if (!code) errors.push(`Baris ${no}: Kode kosong.`);
    if (!key) errors.push(`Baris ${no}: Nama Distributor kosong.`);
    if (code && codes.has(code)) errors.push(`Baris ${no}: Kode ${code} sama dengan baris ${codes.get(code)}.`);
    if (key && names.has(key)) errors.push(`Baris ${no}: Nama "${name}" sama dengan baris ${names.get(key)}.`);
    codes.set(code, no); names.set(key, no);
    const old = existing.find(d => d.code.toUpperCase() === code);
    const wanted = get('logistic').toLowerCase();
    const logistic = wanted ? logistics.find(l => l.name.trim().toLowerCase() === wanted) : undefined;
    if (wanted && !logistic) errors.push(`Baris ${no}: Logistik "${get('logistic')}" belum ada di Master Logistik.`);
    // A column that is missing from the file keeps the value already stored.
    rows.push({
      code, name,
      address: col.address < 0 ? old?.address || '' : get('address'),
      phone: col.phone < 0 ? old?.phone || '' : get('phone'),
      logisticId: col.logistic < 0 ? old?.logistic_id || '' : logistic?.id || '',
      notes: col.notes < 0 ? old?.notes || '' : get('notes'),
    });
  });
  if (!rows.length && !errors.length) errors.push('File tidak berisi data distributor.');
  return { rows, errors };
}

export function distributorExportRows(distributors: Distributor[], logistics: Logistic[]) {
  const names = new Map(logistics.map(l => [l.id, l.name]));
  return distributors.map(d => ({
    'Kode': d.code, 'Nama Distributor': d.name, 'Alamat': d.address, 'No HP': d.phone,
    'Logistik': names.get(d.logistic_id || '') || '', 'Catatan': d.notes,
    'Status Pembayaran': statusLabel(d.payment_status), 'Alasan Status': d.status_reason,
    'Status Diubah Oleh': d.status_updated_by, 'Status Diubah Pada': d.status_updated_at,
  }));
}

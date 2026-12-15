export interface BranchSender {
  branch: string;
  name: string;
  phone: string;
}

export interface BranchSenderRow {
  sender_name?: string | null;
  sender_phone?: string | null;
}

interface BranchQueryBuilder {
  select(columns: string): BranchQueryBuilder;
  eq(column: string, value: string): BranchQueryBuilder;
  abortSignal(signal: AbortSignal): BranchQueryBuilder;
  maybeSingle(): PromiseLike<{ data: BranchSenderRow | null; error: { message?: string } | null }>;
}

export interface BranchSenderClient {
  from(table: string): unknown;
}

export const DEFAULT_SENDER_NAME = 'OFFLINE DIVISION WMS';
export const DEFAULT_SENDER_PHONE = '-';

const CACHE_KEY_PREFIX = 'wms-branch-sender:';
const memoryCache = new Map<string, BranchSender>();

function normalizeBranchId(branchId: string): string {
  return String(branchId || '').trim();
}

export function resolveBranchSender(
  branchId: string,
  row: BranchSenderRow | null | undefined
): BranchSender | null {
  const branch = normalizeBranchId(branchId);
  if (!branch || !row) return null;
  const name = typeof row.sender_name === 'string' ? row.sender_name.trim() : '';
  const phone = typeof row.sender_phone === 'string' ? row.sender_phone.trim() : '';
  if (!name && !phone) return null;
  return {
    branch,
    name: name || DEFAULT_SENDER_NAME,
    phone: phone || DEFAULT_SENDER_PHONE,
  };
}

function readBrowserStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage contexts.
  }
  return null;
}

export function cacheBranchSender(sender: BranchSender | null | undefined): void {
  if (!sender) return;
  const branch = normalizeBranchId(sender.branch);
  const name = String(sender.name || '').trim();
  const phone = String(sender.phone || '').trim();
  if (!branch || !name) return;
  const normalized: BranchSender = {
    branch,
    name,
    phone: phone || DEFAULT_SENDER_PHONE,
  };
  memoryCache.set(branch, normalized);
  try {
    readBrowserStorage()?.setItem(CACHE_KEY_PREFIX + branch, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

export function getCachedBranchSender(branchId: string): BranchSender | null {
  const branch = normalizeBranchId(branchId);
  if (!branch) return null;
  const mem = memoryCache.get(branch);
  if (mem) return mem;
  try {
    const raw = readBrowserStorage()?.getItem(CACHE_KEY_PREFIX + branch);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BranchSender>;
      const name = typeof parsed?.name === 'string' ? parsed.name.trim() : '';
      const phone = typeof parsed?.phone === 'string' ? parsed.phone.trim() : '';
      if (name) {
        const restored: BranchSender = {
          branch,
          name,
          phone: phone || DEFAULT_SENDER_PHONE,
        };
        memoryCache.set(branch, restored);
        return restored;
      }
    }
  } catch {
    // Ignore corrupt localStorage entries.
  }
  return null;
}

export function clearBranchSenderCache(branchId?: string): void {
  if (branchId) {
    const branch = normalizeBranchId(branchId);
    memoryCache.delete(branch);
    try {
      readBrowserStorage()?.removeItem(CACHE_KEY_PREFIX + branch);
    } catch {
      // Ignore storage errors.
    }
    return;
  }
  memoryCache.clear();
}

export async function fetchBranchSender(
  client: BranchSenderClient | null | undefined,
  branchId: string,
  signal?: AbortSignal
): Promise<BranchSender> {
  const branch = normalizeBranchId(branchId);
  if (!branch) {
    throw new Error('Kode cabang pengirim tidak valid.');
  }
  if (!client) {
    throw new Error('Koneksi database belum tersedia.');
  }

  let query = (client.from('branches') as BranchQueryBuilder)
    .select('sender_name, sender_phone')
    .eq('id', branch);
  if (signal && typeof query.abortSignal === 'function') {
    query = query.abortSignal(signal);
  }
  const { data, error } = await query.maybeSingle();
  if (error) throw error;

  const resolved = resolveBranchSender(branch, data);
  if (!resolved) {
    throw new Error(`Pengaturan pengirim untuk cabang ${branch} belum tersedia.`);
  }
  cacheBranchSender(resolved);
  return resolved;
}

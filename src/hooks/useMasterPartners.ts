import { useEffect, useState } from 'react';
import { supabase } from '../supabase';
import type { Distributor, Logistic } from '../utils/masterPartners';

type State = { distributors: Distributor[]; logistics: Logistic[]; loading: boolean; error: string };
let state: State = { distributors: [], logistics: [], loading: true, error: '' };
let users = 0;
let stop: (() => void) | null = null;
let latest = 0;
const listeners = new Set<(next: State) => void>();
const publish = (next: State) => { state = next; listeners.forEach(listener => listener(next)); };

// PostgREST returns at most 1,000 rows per request, so read page by page.
async function readAll<T>(table: string): Promise<T[]> {
  if (!supabase) throw new Error('Supabase belum dikonfigurasi.');
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select('*').order('name').order('id').range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data as T[]));
    if (data.length < 1000) return rows;
  }
}

export async function reloadMasterPartners(): Promise<void> {
  const turn = ++latest;
  try {
    const [distributors, logistics] = await Promise.all([readAll<Distributor>('distributors'), readAll<Logistic>('logistics')]);
    if (turn === latest) publish({ distributors, logistics, loading: false, error: '' });
  } catch (error) {
    if (turn === latest) publish({ ...state, loading: false, error: (error as Error).message || 'Master distributor gagal dimuat.' });
  }
}

function start() {
  const refresh = () => { if (document.visibilityState === 'visible') void reloadMasterPartners(); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => void reloadMasterPartners(), 300); };
  const channel = supabase?.channel('master-partners')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'distributors' }, soon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'logistics' }, soon)
    .subscribe();
  document.addEventListener('visibilitychange', refresh);
  void reloadMasterPartners();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', refresh);
    if (channel) void supabase?.removeChannel(channel);
  };
}

/** Shared by all branches: one live copy of Master Distributor and Master Logistik for every screen that needs it. */
export function useMasterPartners(): State {
  const [value, setValue] = useState(state);
  useEffect(() => {
    listeners.add(setValue);
    setValue(state);
    if (users++ === 0) stop = start();
    return () => {
      listeners.delete(setValue);
      if (--users === 0) { stop?.(); stop = null; }
    };
  }, []);
  return value;
}

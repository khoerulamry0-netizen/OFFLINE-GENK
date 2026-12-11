export type OrderAgeLevel = 'ok' | 'warn' | 'late';

export const ORDER_AGE_WARN_HOURS = 24;
export const ORDER_AGE_LATE_HOURS = 48;

export interface OrderAge {
  hours: number;
  label: string;
  level: OrderAgeLevel;
}

/** Age of an order since it was created; null when the timestamp is missing or invalid. */
export function getOrderAge(createdAt: string | undefined, nowMs: number = Date.now()): OrderAge | null {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - t) / 60000));
  const hours = minutes / 60;
  let label: string;
  if (minutes < 60) label = `${minutes} mnt`;
  else if (hours < 24) label = `${Math.floor(hours)} jam`;
  else {
    const days = Math.floor(hours / 24);
    const rem = Math.floor(hours - days * 24);
    label = rem ? `${days} hr ${rem} jam` : `${days} hr`;
  }
  const level: OrderAgeLevel = hours >= ORDER_AGE_LATE_HOURS ? 'late' : hours >= ORDER_AGE_WARN_HOURS ? 'warn' : 'ok';
  return { hours, label, level };
}

export function summarizeOrderAges(createdAts: Array<string | undefined>, nowMs: number = Date.now()) {
  let warn = 0;
  let late = 0;
  for (const c of createdAts) {
    const age = getOrderAge(c, nowMs);
    if (age?.level === 'late') late++;
    else if (age?.level === 'warn') warn++;
  }
  return { warn, late };
}

/** Calendar date (YYYY-MM-DD) in WIB. toISOString() alone gives yesterday's date before 07:00 WIB. */
export function jakartaDate(value: Date | string | number = new Date()): string {
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? '' : new Date(time + 7 * 3600_000).toISOString().slice(0, 10);
}

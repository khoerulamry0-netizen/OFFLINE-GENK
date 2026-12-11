import * as XLSX from 'xlsx';

/**
 * Some exported workbooks store a wrong sheet size (e.g. "A1"), so the reader sees an empty sheet
 * although the cells exist. Recompute the used range from the cells that are actually present.
 */
export function repairSheetRange(sheet: XLSX.WorkSheet): void {
  let minR = Infinity, minC = Infinity, maxR = -1, maxC = -1;
  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(key);
    if (r < 0 || c < 0) continue;
    if (r < minR) minR = r;
    if (c < minC) minC = c;
    if (r > maxR) maxR = r;
    if (c > maxC) maxC = c;
  }
  if (maxR < 0) return;
  const declared = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null;
  if (!declared || declared.e.r < maxR || declared.e.c < maxC || declared.s.r > minR || declared.s.c > minC) {
    sheet['!ref'] = XLSX.utils.encode_range({ s: { r: Math.min(minR, declared?.s.r ?? minR), c: Math.min(minC, declared?.s.c ?? minC) }, e: { r: Math.max(maxR, declared?.e.r ?? maxR), c: Math.max(maxC, declared?.e.c ?? maxC) } });
  }
}

export interface SheetMatrix {
  name: string;
  rows: unknown[][];
}

/** Every sheet of the workbook as a row matrix (empty rows dropped), in workbook order. */
export function readWorkbookMatrices(workbook: XLSX.WorkBook): SheetMatrix[] {
  return workbook.SheetNames.map(name => {
    const sheet = workbook.Sheets[name];
    if (!sheet) return { name, rows: [] };
    repairSheetRange(sheet);
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
      .filter(row => Array.isArray(row) && row.some(cell => String(cell ?? '').trim() !== ''));
    return { name, rows };
  });
}

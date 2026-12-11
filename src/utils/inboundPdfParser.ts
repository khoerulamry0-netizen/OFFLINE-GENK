import type { CatalogItem } from '../types';

export type PdfInboundMode = 'OUTSTANDING_REMAINING' | 'OUTSTANDING_LIST' | 'GRN_ACTUAL';
export type PdfInboundDocType = 'DELIVERY_NOTE' | 'GRN';

export interface ParsedPdfRawRow {
  rowNo: number;
  brand: string;
  itemName: string;
  uom: string;
  listQty: number;
  actualQty: number;
  discrepancy: number;
  damageQty: number;
  acceptedQty: number;
  boxCount: number;
  boxNumber?: string;
  remarks?: string;
}

export interface ParsedPdfInboundItem {
  skuId: string;
  barcode: string;
  brand: string;
  itemName: string;
  uom: string;
  qty: number;
  condition: 'GOOD' | 'DAMAGE';
  boxCount: number;
  boxNumber?: string;
  remarks?: string;
  matchedCatalog: boolean;
}

export interface ParsedPdfInboundResult {
  docType: PdfInboundDocType;
  grnNo: string;
  batchNumber: string;
  poNumber: string;
  supplierName: string;
  customerName: string;
  docDate: string;
  vehicleNo: string;
  vehicleType: string;
  rawRows: ParsedPdfRawRow[];
  items: ParsedPdfInboundItem[];
}

function normalizeMatchText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function splitBrandAndItemName(rawText: string): { brand: string; itemName: string } {
  const words = rawText.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return { brand: '', itemName: rawText.trim() };

  // Detect repeated brand prefix, e.g. "PERFECT WHITE PERFECT WHITE AHA Body Serum 20ml"
  for (let len = Math.min(4, Math.floor(words.length / 2)); len >= 1; len--) {
    const first = words.slice(0, len).join(' ').toLowerCase();
    const second = words.slice(len, len * 2).join(' ').toLowerCase();
    if (first === second) {
      return {
        brand: words.slice(0, len).join(' '),
        itemName: words.slice(len).join(' '),
      };
    }
  }

  // Fallback: leading ALL-CAPS tokens as brand if followed by mixed-case item name
  let capsEnd = 0;
  while (capsEnd < words.length - 1 && /^[A-Z0-9&.'-]+$/.test(words[capsEnd]) && /[A-Z]/.test(words[capsEnd])) {
    capsEnd++;
  }
  if (capsEnd > 0 && capsEnd < words.length) {
    return {
      brand: words.slice(0, capsEnd).join(' '),
      itemName: words.slice(capsEnd).join(' '),
    };
  }

  return { brand: '', itemName: rawText.trim() };
}

function guessBrandFromItemName(itemName: string): string {
  const first = itemName.trim().split(/\s+/)[0] || '';
  return first.toUpperCase();
}

function extractSizeTokens(value: string): string[] {
  const matches = value.toLowerCase().match(/\d+(?:\.\d+)?\s*(?:ml|gr|g|kg|l|mg|oz|pcs|pc|s)?/g) || [];
  return matches.map(m => m.replace(/\s+/g, '')).sort();
}

function sameSizeTokens(a: string, b: string): boolean {
  const sa = extractSizeTokens(a);
  const sb = extractSizeTokens(b);
  if (sa.length !== sb.length) return false;
  return sa.every((tok, idx) => tok === sb[idx]);
}

function matchCatalogItem(
  itemName: string,
  brand: string,
  catalog: CatalogItem[]
): CatalogItem | undefined {
  if (!catalog.length) return undefined;
  const targetNorm = normalizeMatchText(itemName);
  const fullNorm = normalizeMatchText(`${brand} ${itemName}`);

  // 1. Exact normalized name or SKU match
  for (const c of catalog) {
    const cName = normalizeMatchText(c.skuName || c.name || '');
    const cSku = normalizeMatchText(c.skuId || c.sku || '');
    if (cName === targetNorm || cName === fullNorm || cSku === targetNorm) return c;
  }

  // 2. Substring containment match (only if size/volume tokens match, e.g. 20ml != 100ml)
  let bestSub: CatalogItem | undefined;
  let bestSubDelta = Infinity;
  for (const c of catalog) {
    const rawCName = c.skuName || c.name || '';
    const cName = normalizeMatchText(rawCName);
    if (!cName || !sameSizeTokens(itemName, rawCName)) continue;
    if (cName.includes(targetNorm) || targetNorm.includes(cName)) {
      const delta = Math.abs(cName.length - targetNorm.length);
      if (delta < bestSubDelta) {
        bestSubDelta = delta;
        bestSub = c;
      }
    }
  }
  if (bestSub) return bestSub;

  // 3. Token overlap similarity >= 75% (only if size/volume tokens match)
  const targetTokens = new Set(targetNorm.split(' ').filter(Boolean));
  let bestTok: CatalogItem | undefined;
  let bestScore = 0;
  for (const c of catalog) {
    const rawCName = c.skuName || c.name || '';
    if (!sameSizeTokens(itemName, rawCName)) continue;
    const cTokens = new Set(normalizeMatchText(rawCName).split(' ').filter(Boolean));
    if (!cTokens.size || !targetTokens.size) continue;
    let shared = 0;
    for (const t of targetTokens) if (cTokens.has(t)) shared++;
    const score = (2 * shared) / (targetTokens.size + cTokens.size);
    if (score >= 0.75 && score > bestScore) {
      bestScore = score;
      bestTok = c;
    }
  }
  return bestTok;
}

export function fallbackSkuFromName(itemName: string): string {
  const clean = itemName
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!clean) return 'PDF-ITEM';
  if (clean.length <= 28) return clean;
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
  }
  const suffix = Math.abs(hash).toString(36).toUpperCase().slice(0, 5);
  return `${clean.slice(0, 22).replace(/-+$/, '')}-${suffix}`;
}

/**
 * Pure line-based parser for Baskit Delivery Note (Surat Jalan) and TKS GRN / Outstanding Inbound PDFs.
 * Works directly on extracted PDF text lines (and is unit-testable in Node).
 */
export function parseInboundPdfLines(
  lines: string[],
  catalog: CatalogItem[] = [],
  mode: PdfInboundMode = 'OUTSTANDING_REMAINING'
): ParsedPdfInboundResult {
  const joined = lines.join('\n');

  const grnMatch = joined.match(/GRN\s*No\.?[ \t]*:[ \t]*([^\s\r\n]+)/i);
  const batchMatch = joined.match(/Delivery\s+Note\s*[\r\n]+[ \t]*([A-Z0-9][A-Z0-9._/-]{2,})/i);
  const dnMatch = joined.match(/(?:DN\s*Number|Purchase\s*ID|No\.?\s*PO|PO\s*Number|No\.?\s*Surat\s*Jalan)[ \t]*:?[ \t]+([^\s\r\n]+)/i);
  const sellerMatch = joined.match(/(?<!Informasi[ \t])\b(?:Penjual|Supplier|Principal)[ \t]*:?[ \t]+([^\r\n]+?)(?=[ \t]+(?:Pembeli|Customer\s*Name|DN\s*Number|GRN\s*No|Vehicle|Tanggal)|\r|\n|$)/i);
  const buyerMatch = joined.match(/(?<!Informasi[ \t])\b(?:Pembeli|Customer\s*Name)[ \t]*:?[ \t]+([^\r\n]+?)(?=[ \t]+(?:DN\s*Number|GRN\s*No|Vehicle|Tanggal\s*Pembelian|Alamat)|\r|\n|$)/i);
  const dateMatch = joined.match(/(?:Tanggal\s*Pembelian|Date)[ \t]*:?[ \t]+([^\r\n]+?)(?=[ \t]+(?:GRN\s*No|Alamat)|\r|\n|$)/i);
  const vehicleNoMatch = joined.match(/Vehicle\s*No\.?[ \t]*:[ \t]*([^\r\n]+)/i);
  const vehicleTypeMatch = joined.match(/Vehicle\s*Type[ \t]*:[ \t]*([^\r\n]+)/i);

  const explicitGrnNo = grnMatch?.[1]?.trim() || '';
  const batchNumber = batchMatch?.[1]?.trim() || '';
  const grnNo = explicitGrnNo || batchNumber || '';
  const poNumber = dnMatch?.[1]?.trim() || grnNo || '';
  const sellerName = sellerMatch?.[1]?.trim() || '';
  const buyerName = buyerMatch?.[1]?.trim() || '';
  const supplierName = sellerName || buyerName || '';
  const customerName = buyerName || '';
  const docDate = dateMatch?.[1]?.trim() || '';
  const vehicleNo = vehicleNoMatch?.[1]?.trim() || '';
  const vehicleType = vehicleTypeMatch?.[1]?.trim() || '';

  const rawRows: ParsedPdfRawRow[] = [];
  const rowPattern =
    /^(\d{1,4})\s+(.+?)\s+(PCS|BOX|CTN|PACK|UNIT|EA|SET|BTL|BOTOL|TUBE|JAR)\s+(\d[\d,.]*)\s+(\d[\d,.]*)\s+(-?\d[\d,.]*)\s+(\d[\d,.]*)\s+(\d[\d,.]*)(?:\s+(\d+))?(?:\s+(.+))?$/i;

  const toInt = (s: string) => Number(s.replace(/[,.](?=\d{3}\b)/g, '').replace(/,/g, '')) || 0;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line || /^TOTAL\b/i.test(line)) continue;
    const m = line.match(rowPattern);
    if (!m) continue;
    const rowNo = Number(m[1]);
    const { brand, itemName } = splitBrandAndItemName(m[2]);
    const uom = m[3].toUpperCase();
    const listQty = toInt(m[4]);
    const actualQty = toInt(m[5]);
    const discrepancy = toInt(m[6]);
    const damageQty = toInt(m[7]);
    const acceptedQty = toInt(m[8]);
    const boxNumber = m[9]?.trim() || '';
    const boxCount = boxNumber && Number(boxNumber) > 0 ? 1 : 0;
    const remarks = m[10]?.trim() || '';

    rawRows.push({
      rowNo,
      brand,
      itemName,
      uom,
      listQty,
      actualQty,
      discrepancy,
      damageQty,
      acceptedQty,
      boxCount,
      boxNumber,
      remarks,
    });
  }

  let docType: PdfInboundDocType = rawRows.length > 0 ? 'GRN' : 'DELIVERY_NOTE';

  // Fallback format: Baskit Delivery Note / 2-column ("Informasi Produk  Qty")
  if (rawRows.length === 0) {
    docType = 'DELIVERY_NOTE';
    let inTable = false;
    let seq = 0;
    let pendingNamePrefix = '';
    for (const rawLine of lines) {
      const line = rawLine.replace(/\s+/g, ' ').trim();
      if (!line) continue;
      if (/^(?:Informasi\s+Produk|Nama\s+Barang|Product\s+Name|Item\s+Name|SKU\s*\/?\s*Item\s+Name)\s+Qty\b/i.test(line)) {
        inTable = true;
        pendingNamePrefix = '';
        continue;
      }
      if (!inTable) continue;
      if (/^(?:TOTAL\b|Metode\s+Pengiriman|Metode\s+Pembayaran|Bukti\s+Serah\s+Terima|Delivery\s+by\s+Supplier|Summary\b)/i.test(line)) {
        break;
      }
      // Pure standalone total number line (e.g. "1,819") ends the product table
      if (/^\d[\d,.]*$/.test(line)) {
        break;
      }
      const m = line.match(/^(.+?)\s+(\d{1,3}(?:[,.]\d{3})+|\d+)$/);
      if (!m) {
        // Multi-line wrapped product name inside table
        if (line.length <= 120 && !/:/.test(line)) {
          pendingNamePrefix = pendingNamePrefix ? `${pendingNamePrefix} ${line}` : line;
        }
        continue;
      }
      const itemName = (pendingNamePrefix ? `${pendingNamePrefix} ${m[1]}` : m[1]).replace(/\s+/g, ' ').trim();
      pendingNamePrefix = '';
      const listQty = toInt(m[2]);
      if (!itemName || listQty <= 0) continue;
      seq++;
      const brandGuess = guessBrandFromItemName(itemName);
      rawRows.push({
        rowNo: seq,
        brand: brandGuess,
        itemName,
        uom: 'PCS',
        listQty,
        actualQty: 0,
        discrepancy: -listQty,
        damageQty: 0,
        acceptedQty: 0,
        boxCount: 0,
      });
    }
  }

  const aggregated = new Map<string, ParsedPdfInboundItem>();
  const addAggregated = (row: ParsedPdfRawRow, qty: number, condition: 'GOOD' | 'DAMAGE', boxes: number) => {
    if (qty <= 0) return;
    const cat = matchCatalogItem(row.itemName, row.brand, catalog);
    const skuId = (cat?.skuId || cat?.sku || fallbackSkuFromName(row.itemName)).trim().toUpperCase();
    const barcode = (cat?.barcode || '').trim();
    const key = `${skuId}::${condition}`;
    const existing = aggregated.get(key);
    if (existing) {
      existing.qty += qty;
      existing.boxCount += boxes;
    } else {
      aggregated.set(key, {
        skuId,
        barcode,
        brand: (cat?.brand || row.brand || guessBrandFromItemName(row.itemName)).trim().toUpperCase(),
        itemName: cat?.skuName || cat?.name || row.itemName,
        uom: row.uom || 'PCS',
        qty,
        condition,
        boxCount: boxes,
        boxNumber: row.boxNumber,
        remarks: row.remarks,
        matchedCatalog: Boolean(cat),
      });
    }
  };

  for (const row of rawRows) {
    if (mode === 'OUTSTANDING_LIST') {
      addAggregated(row, row.listQty, 'GOOD', row.boxCount);
    } else if (mode === 'GRN_ACTUAL') {
      if (row.acceptedQty > 0) addAggregated(row, row.acceptedQty, 'GOOD', row.boxCount);
      if (row.damageQty > 0) addAggregated(row, row.damageQty, 'DAMAGE', 0);
    } else {
      // OUTSTANDING_REMAINING: items not yet received (List - Actual > 0, or |Discrepancy| when negative)
      const remaining =
        row.discrepancy < 0
          ? Math.abs(row.discrepancy)
          : Math.max(0, row.listQty - row.actualQty);
      if (remaining > 0) {
        addAggregated(row, remaining, 'GOOD', 0);
      }
    }
  }

  return {
    docType,
    grnNo,
    batchNumber,
    poNumber,
    supplierName,
    customerName,
    docDate,
    vehicleNo,
    vehicleType,
    rawRows,
    items: [...aggregated.values()],
  };
}

/**
 * Extracts visual text lines from a PDF File in the browser using pdfjs-dist,
 * grouping text items by Y-coordinate so tabular rows stay intact.
 */
export async function extractPdfLinesFromFile(file: File): Promise<string[]> {
  const [pdfjsLib, workerMod] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
  const allLines: string[] = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const rowsByY = new Map<number, Array<{ x: number; text: string }>>();

    for (const item of content.items as any[]) {
      const text = String(item?.str || '').trim();
      if (!text) continue;
      const transform = item.transform as number[];
      const x = transform?.[4] ?? 0;
      const rawY = transform?.[5] ?? 0;
      // Bucket Y within 3pt tolerance so cells on the same visual row merge cleanly
      let matchedY: number | null = null;
      for (const existingY of rowsByY.keys()) {
        if (Math.abs(existingY - rawY) <= 3) {
          matchedY = existingY;
          break;
        }
      }
      const keyY = matchedY ?? rawY;
      const bucket = rowsByY.get(keyY);
      if (bucket) bucket.push({ x, text });
      else rowsByY.set(keyY, [{ x, text }]);
    }

    const sortedYs = [...rowsByY.keys()].sort((a, b) => b - a);
    for (const y of sortedYs) {
      const cells = rowsByY.get(y)!.sort((a, b) => a.x - b.x);
      const line = cells.map(c => c.text).join(' ').replace(/\s+/g, ' ').trim();
      if (line) allLines.push(line);
    }
  }

  return allLines;
}

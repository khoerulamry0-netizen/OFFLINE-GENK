import { pickBrand } from '../utils/brand';
import React, { useMemo } from 'react';
import { Printer, FileSpreadsheet, X } from 'lucide-react';
import ModalFrame from './ModalFrame';
import {
  type GrnDocument,
  extractReceiptRowMetrics,
  formatGrnIndonesianDate,
  exportGrnToExcel,
  UNRECEIVED_REMARK,
} from '../utils/inboundGrn';
import { useGrnLetterhead } from '../hooks/useGrnLetterhead';
import { grnLetterheadDetailLines } from '../utils/grnLetterhead';

interface GrnPrintModalProps {
  document: GrnDocument | null;
  onClose: () => void;
}

interface RenderableGrnRow {
  index: number;
  brand: string;
  skuName: string;
  uom: string;
  listQty: number;
  actualQty: number;
  discrepancy: number;
  damageQty: number;
  acceptedQty: number;
  boxLabel: string;
  remarks: string;
  remarksRowSpan: number; // 0 means spanned by previous row
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default function GrnPrintModal({ document: grnDoc, onClose }: GrnPrintModalProps) {
  const rows = useMemo<RenderableGrnRow[]>(() => {
    if (!grnDoc) return [];
    const base = grnDoc.rows.map((item, idx) => {
      const m = extractReceiptRowMetrics(item);
      const boxLabel =
        item.boxNumber !== undefined && item.boxNumber !== ''
          ? item.boxNumber
          : item.boxCount !== undefined
            ? String(item.boxCount)
            : '0';
      const remarks = (item.remarks || (m.actualQty === 0 ? UNRECEIVED_REMARK : '')).trim();
      return {
        index: idx + 1,
        brand: (pickBrand(item.skuId, item.brand) || '-').toUpperCase(),
        skuName: item.skuName,
        uom: (item.uom || 'PCS').toUpperCase(),
        listQty: m.listQty,
        actualQty: m.actualQty,
        discrepancy: m.discrepancy,
        damageQty: m.damageQty,
        acceptedQty: m.acceptedQty,
        boxLabel,
        remarks,
        remarksRowSpan: 1,
      };
    });

    // Merge consecutive identical non-empty remarks (matching the printed GRN format)
    let i = 0;
    while (i < base.length) {
      if (!base[i].remarks) {
        i++;
        continue;
      }
      let span = 1;
      while (i + span < base.length && base[i + span].remarks === base[i].remarks) {
        base[i + span].remarksRowSpan = 0;
        span++;
      }
      base[i].remarksRowSpan = span;
      i += span;
    }

    return base;
  }, [grnDoc]);
  const letterhead = useGrnLetterhead();

  if (!grnDoc) return null;

  const formattedDate = formatGrnIndonesianDate(grnDoc.header.grnDate);
  const dnDisplayLabel = `${grnDoc.header.dnNumber || '-'}${
    grnDoc.header.partialPartNumber && (grnDoc.header.partialPartNumber > 1 || grnDoc.header.isPartialReceipt)
      ? ` (Part ${grnDoc.header.partialPartNumber})`
      : ''
  }`;
  const logoUrl = letterhead.logoDataUrl || `${window.location.origin}/wms-logo.png`;
  const letterheadLines = grnLetterheadDetailLines(letterhead);
  const showLogoBlock = letterhead.showLogo || Boolean(letterhead.brandName);

  const handlePrintPdf = () => {
    const existing = window.document.getElementById('grn-print-iframe');
    if (existing) existing.remove();

    const iframe = window.document.createElement('iframe');
    iframe.id = 'grn-print-iframe';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    window.document.body.appendChild(iframe);

    const frameDoc = iframe.contentWindow?.document;
    if (!frameDoc) {
      window.print();
      return;
    }

    const bodyRowsHtml = rows
      .map(
        (r) => `
          <tr>
            <td class="c">${r.index}</td>
            <td class="l">${escapeHtml(r.brand)}</td>
            <td class="l">${escapeHtml(r.skuName)}</td>
            <td class="c">${escapeHtml(r.uom)}</td>
            <td class="c">${r.listQty}</td>
            <td class="c">${r.actualQty}</td>
            <td class="c">${r.discrepancy}</td>
            <td class="c">${r.damageQty}</td>
            <td class="c">${r.acceptedQty}</td>
            <td class="c">${escapeHtml(r.boxLabel)}</td>
            ${
              r.remarksRowSpan > 0
                ? `<td class="c remarks-cell" rowspan="${r.remarksRowSpan}">${escapeHtml(r.remarks)}</td>`
                : ''
            }
          </tr>`
      )
      .join('');

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(grnDoc.header.grnNo)} - Goods Receipt Note</title>
  <style>
    @page {
      size: A4 landscape;
      margin: 8mm 10mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: Arial, Helvetica, sans-serif;
      font-size: 9pt;
      line-height: 1.3;
    }
    .sheet {
      width: 100%;
    }
    .company-header {
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      min-height: 54px;
      margin-bottom: 10px;
    }
    .company-logo {
      position: absolute;
      left: 0;
      top: 0;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .company-logo img {
      height: 46px;
      width: auto;
      object-fit: contain;
    }
    .company-logo-text {
      font-weight: 800;
      font-size: 16pt;
      letter-spacing: 0.5px;
      color: #111827;
    }
    .company-info {
      text-align: center;
    }
    .company-info h1 {
      margin: 0;
      font-size: 12pt;
      font-weight: 700;
      letter-spacing: 0.2px;
    }
    .company-info p {
      margin: 2px 0 0;
      font-size: 8.5pt;
      font-weight: 700;
    }
    .meta-grid {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 8px;
      font-size: 8.5pt;
    }
    .meta-grid td {
      padding: 1.5px 4px;
      vertical-align: top;
    }
    .meta-label {
      width: 115px;
      font-weight: 700;
    }
    .meta-colon {
      width: 12px;
      text-align: center;
      font-weight: 700;
    }
    .meta-value {
      font-weight: 700;
    }
    table.grn-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 8pt;
      margin-bottom: 10px;
    }
    table.grn-table th,
    table.grn-table td {
      border: 1px solid #000000;
      padding: 3px 5px;
    }
    table.grn-table thead th {
      font-weight: 700;
      text-align: center;
      background: #ffffff;
      vertical-align: middle;
    }
    table.grn-table td.c { text-align: center; }
    table.grn-table td.l { text-align: left; }
    table.grn-table td.remarks-cell {
      font-weight: 700;
      vertical-align: middle;
    }
    table.grn-table tr.total-row td {
      background: #FFC000 !important;
      font-weight: 700;
      text-align: center;
    }
    .summary-bar {
      background: #FFC000 !important;
      font-weight: 700;
      font-size: 9pt;
      padding: 3px 6px;
      border-top: 1px solid #000;
      border-left: 1px solid #000;
      border-right: 1px solid #000;
    }
    .summary-box {
      border: 1px solid #000;
      border-top: none;
      padding: 4px 6px 14px;
    }
    .summary-table {
      width: 68%;
      border-collapse: collapse;
      font-size: 8.5pt;
      font-weight: 700;
      margin-bottom: 18px;
    }
    .summary-table td {
      padding: 2px 4px;
    }
    .summary-table td.val {
      text-align: right;
      width: 140px;
    }
    .sign-grid {
      width: 100%;
      border-collapse: collapse;
      font-size: 8.5pt;
      font-weight: 700;
      margin-top: 8px;
    }
    .sign-grid td {
      width: 33.33%;
      vertical-align: top;
      padding: 4px 8px;
    }
    .sign-line {
      margin-top: 22px;
      display: flex;
      align-items: baseline;
      gap: 4px;
    }
    .sign-underline {
      display: inline-block;
      min-width: 130px;
      border-bottom: 1px solid #000;
      padding: 0 4px;
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="company-header">
      ${showLogoBlock ? `<div class="company-logo">
        ${letterhead.showLogo ? `<img src="${escapeHtml(logoUrl)}" alt="Logo" onerror="this.style.display='none'" />` : ''}
        ${letterhead.brandName ? `<span class="company-logo-text">${escapeHtml(letterhead.brandName)}</span>` : ''}
      </div>` : ''}
      <div class="company-info">
        <h1>${escapeHtml(letterhead.companyName)}</h1>
        ${letterheadLines.map(line => `<p>${escapeHtml(line)}</p>`).join('')}
      </div>
    </div>

    <table class="meta-grid">
      <tr>
        <td class="meta-label">Date</td>
        <td class="meta-colon">:</td>
        <td class="meta-value">${escapeHtml(formattedDate)}</td>
      </tr>
      <tr>
        <td class="meta-label">GRN No</td>
        <td class="meta-colon">:</td>
        <td class="meta-value">${escapeHtml(grnDoc.header.grnNo)}</td>
      </tr>
      <tr>
        <td class="meta-label">Customer Name</td>
        <td class="meta-colon">:</td>
        <td class="meta-value">${escapeHtml(grnDoc.header.customerName || '-')}</td>
      </tr>
      <tr>
        <td class="meta-label">DN Number</td>
        <td class="meta-colon">:</td>
        <td class="meta-value">${escapeHtml(dnDisplayLabel)}</td>
      </tr>
      <tr>
        <td class="meta-label">Vehicle No.</td>
        <td class="meta-colon">:</td>
        <td class="meta-value">${escapeHtml(grnDoc.header.vehicleNo || '-')}</td>
      </tr>
      <tr>
        <td class="meta-label">Vehicle Type</td>
        <td class="meta-colon">:</td>
        <td class="meta-value">${escapeHtml(grnDoc.header.vehicleType || '-')}</td>
      </tr>
    </table>

    <table class="grn-table">
      <thead>
        <tr>
          <th style="width: 30px;">No</th>
          <th style="width: 105px;">BRAND</th>
          <th>SKU / Item Name</th>
          <th style="width: 44px;">UOM</th>
          <th style="width: 68px;">List Quantity</th>
          <th style="width: 58px;">Actual<br/>Qty.</th>
          <th style="width: 66px;">Discrepancy</th>
          <th style="width: 58px;">Damage<br/>Qty.</th>
          <th style="width: 64px;">Accepted<br/>Qty.</th>
          <th style="width: 42px;">Box</th>
          <th style="width: 155px;">Remarks</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRowsHtml}
        <tr class="total-row">
          <td colspan="4">TOTAL</td>
          <td>${grnDoc.summary.totalListQty}</td>
          <td>${grnDoc.summary.totalActualQty}</td>
          <td>${grnDoc.summary.totalDiscrepancy}</td>
          <td>${grnDoc.summary.totalDamageQty}</td>
          <td>${grnDoc.summary.totalAcceptedQty}</td>
          <td></td>
          <td></td>
        </tr>
      </tbody>
    </table>

    <div class="summary-bar">Summary</div>
    <div class="summary-box">
      <table class="summary-table">
        <tr><td>Total List Qty</td><td class="val">${grnDoc.summary.totalListQty}</td></tr>
        <tr><td>Total Items (Actual)</td><td class="val">${grnDoc.summary.totalActualQty}</td></tr>
        <tr><td>Discrepancy</td><td class="val">${grnDoc.summary.totalDiscrepancy}</td></tr>
        <tr><td>Total Accepted</td><td class="val">${grnDoc.summary.totalAcceptedQty}</td></tr>
        <tr><td>Damaged Condition</td><td class="val">${grnDoc.summary.totalDamageQty}</td></tr>
      </table>

      <table class="sign-grid">
        <tr>
          <td>
            <div>Received By:</div>
            <div class="sign-line"><span>Name:</span><span class="sign-underline">${escapeHtml(grnDoc.header.receivedBy || '')}</span></div>
            <div class="sign-line"><span>Signature:</span><span class="sign-underline">&nbsp;</span></div>
          </td>
          <td>
            <div>Checked By:</div>
            <div class="sign-line"><span>Name:</span><span class="sign-underline">${escapeHtml(grnDoc.header.checkedBy || '')}</span></div>
            <div class="sign-line"><span>Signature:</span><span class="sign-underline">&nbsp;</span></div>
          </td>
          <td>
            <div>Approved By:</div>
            <div class="sign-line"><span>Name:</span><span class="sign-underline">${escapeHtml(grnDoc.header.approvedBy || '')}</span></div>
            <div class="sign-line"><span>Signature:</span><span class="sign-underline">&nbsp;</span></div>
          </td>
        </tr>
      </table>
    </div>
  </div>
</body>
</html>`;

    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();

    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 250);
  };

  return (
    <ModalFrame titleId="grn-print-modal-title" onClose={onClose} className="max-w-6xl w-[96vw]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-900">
        <div>
          <h3 id="grn-print-modal-title" className="text-sm sm:text-base font-black text-white">
            Preview Dokumen GRN (Goods Receipt Note)
          </h3>
          <p className="text-xs text-slate-400 font-mono mt-0.5">
            {grnDoc.header.grnNo} · DN: {grnDoc.header.dnNumber}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportGrnToExcel(grnDoc)}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-emerald-300 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Export Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            onClick={handlePrintPdf}
            className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 cursor-pointer shadow-lg shadow-emerald-500/20"
          >
            <Printer className="w-4 h-4" />
            <span>Cetak / Simpan PDF</span>
          </button>
          <button
            type="button"
            data-modal-close
            aria-label="Tutup preview GRN"
            onClick={onClose}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Faithful A4 Landscape Paper Preview */}
      <div className="p-4 sm:p-6 bg-slate-950/90 overflow-auto max-h-[80vh]">
        <div className="bg-white text-black rounded-lg shadow-2xl p-6 min-w-[920px] mx-auto border border-slate-300 font-sans text-xs">
          {/* Header */}
          <div className="relative flex items-center justify-center min-h-[56px] mb-3">
            {showLogoBlock && (
              <div className="absolute left-0 top-0 flex items-center gap-2">
                {letterhead.showLogo && <img src={letterhead.logoDataUrl || '/wms-logo.png'} alt="Logo" className="h-11 w-auto object-contain" />}
                {letterhead.brandName && <span className="text-xl font-black tracking-wide text-slate-900">{letterhead.brandName}</span>}
              </div>
            )}
            <div className="text-center">
              <div className="text-sm font-extrabold tracking-wide">{letterhead.companyName}</div>
              {letterheadLines.map(line => (
                <div key={line} className="text-[11px] font-bold">{line}</div>
              ))}
            </div>
          </div>

          {/* Metadata */}
          <div className="grid grid-cols-[120px_14px_1fr] gap-y-0.5 text-[11px] font-bold mb-3">
            <div>Date</div><div>:</div><div>{formattedDate}</div>
            <div>GRN No</div><div>:</div><div className="font-mono">{grnDoc.header.grnNo}</div>
            <div>Customer Name</div><div>:</div><div>{grnDoc.header.customerName || '-'}</div>
            <div>DN Number</div><div>:</div><div className="font-mono">{dnDisplayLabel}</div>
            <div>Vehicle No.</div><div>:</div><div>{grnDoc.header.vehicleNo || '-'}</div>
            <div>Vehicle Type</div><div>:</div><div>{grnDoc.header.vehicleType || '-'}</div>
          </div>

          {/* Table */}
          <table className="w-full border-collapse border border-black text-[11px] mb-3">
            <thead>
              <tr className="bg-white text-center font-bold">
                <th className="border border-black px-1.5 py-1 w-8">No</th>
                <th className="border border-black px-2 py-1 w-28">BRAND</th>
                <th className="border border-black px-2 py-1">SKU / Item Name</th>
                <th className="border border-black px-1.5 py-1 w-12">UOM</th>
                <th className="border border-black px-1.5 py-1 w-20">List Quantity</th>
                <th className="border border-black px-1.5 py-1 w-16">Actual Qty.</th>
                <th className="border border-black px-1.5 py-1 w-20">Discrepancy</th>
                <th className="border border-black px-1.5 py-1 w-16">Damage Qty.</th>
                <th className="border border-black px-1.5 py-1 w-20">Accepted Qty.</th>
                <th className="border border-black px-1.5 py-1 w-12">Box</th>
                <th className="border border-black px-2 py-1 w-44">Remarks</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.index}>
                  <td className="border border-black px-1.5 py-1 text-center">{r.index}</td>
                  <td className="border border-black px-2 py-1">{r.brand}</td>
                  <td className="border border-black px-2 py-1">{r.skuName}</td>
                  <td className="border border-black px-1.5 py-1 text-center">{r.uom}</td>
                  <td className="border border-black px-1.5 py-1 text-center font-mono">{r.listQty}</td>
                  <td className="border border-black px-1.5 py-1 text-center font-mono">{r.actualQty}</td>
                  <td className="border border-black px-1.5 py-1 text-center font-mono">{r.discrepancy}</td>
                  <td className="border border-black px-1.5 py-1 text-center font-mono">{r.damageQty}</td>
                  <td className="border border-black px-1.5 py-1 text-center font-mono">{r.acceptedQty}</td>
                  <td className="border border-black px-1.5 py-1 text-center font-mono">{r.boxLabel}</td>
                  {r.remarksRowSpan > 0 && (
                    <td
                      rowSpan={r.remarksRowSpan}
                      className="border border-black px-2 py-1 text-center font-bold align-middle"
                    >
                      {r.remarks}
                    </td>
                  )}
                </tr>
              ))}
              <tr style={{ backgroundColor: '#FFC000' }} className="font-bold text-center">
                <td colSpan={4} className="border border-black px-2 py-1">TOTAL</td>
                <td className="border border-black px-1.5 py-1 font-mono">{grnDoc.summary.totalListQty}</td>
                <td className="border border-black px-1.5 py-1 font-mono">{grnDoc.summary.totalActualQty}</td>
                <td className="border border-black px-1.5 py-1 font-mono">{grnDoc.summary.totalDiscrepancy}</td>
                <td className="border border-black px-1.5 py-1 font-mono">{grnDoc.summary.totalDamageQty}</td>
                <td className="border border-black px-1.5 py-1 font-mono">{grnDoc.summary.totalAcceptedQty}</td>
                <td className="border border-black px-1.5 py-1"></td>
                <td className="border border-black px-1.5 py-1"></td>
              </tr>
            </tbody>
          </table>

          {/* Summary & Sign-off */}
          <div style={{ backgroundColor: '#FFC000' }} className="font-bold px-2 py-1 border border-black text-xs">
            Summary
          </div>
          <div className="border border-t-0 border-black p-3 space-y-5">
            <div className="grid grid-cols-[220px_120px] gap-y-1 font-bold text-xs">
              <div>Total List Qty</div><div className="text-right font-mono">{grnDoc.summary.totalListQty}</div>
              <div>Total Items (Actual)</div><div className="text-right font-mono">{grnDoc.summary.totalActualQty}</div>
              <div>Discrepancy</div><div className="text-right font-mono">{grnDoc.summary.totalDiscrepancy}</div>
              <div>Total Accepted</div><div className="text-right font-mono">{grnDoc.summary.totalAcceptedQty}</div>
              <div>Damaged Condition</div><div className="text-right font-mono">{grnDoc.summary.totalDamageQty}</div>
            </div>

            <div className="grid grid-cols-3 gap-6 pt-3 font-bold text-xs">
              <div className="space-y-4">
                <div>Received By:</div>
                <div>Name: <span className="inline-block min-w-[130px] border-b border-black px-1">{grnDoc.header.receivedBy || ''}</span></div>
                <div>Signature: <span className="inline-block min-w-[130px] border-b border-black">&nbsp;</span></div>
              </div>
              <div className="space-y-4">
                <div>Checked By:</div>
                <div>Name: <span className="inline-block min-w-[130px] border-b border-black px-1">{grnDoc.header.checkedBy || ''}</span></div>
                <div>Signature: <span className="inline-block min-w-[130px] border-b border-black">&nbsp;</span></div>
              </div>
              <div className="space-y-4">
                <div>Approved By:</div>
                <div>Name: <span className="inline-block min-w-[130px] border-b border-black px-1">{grnDoc.header.approvedBy || ''}</span></div>
                <div>Signature: <span className="inline-block min-w-[130px] border-b border-black">&nbsp;</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </ModalFrame>
  );
}

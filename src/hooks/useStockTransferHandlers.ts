import type { DccLog, OutboundItem, StockItem, UserAccount } from '../types';
import type { StockForcePushSnapshot } from '../utils/stockForcePushSafety';
import { calculatePackQuantities, getExpiredStatus, getProductPackSizes, normalizeDateToDmy, getCanonicalStockId, findStockIndex, getLockedStockSummary, normalizeProductionCode } from '../utils/calculations';

/** Extracted from App.tsx: same handlers, with the state they use passed in. */
export interface UseStockTransferHandlersDeps {
  currentUser: UserAccount;
  logs: DccLog[];
  orderHistoryRef: React.RefObject<OutboundItem[]>;
  saveLogsState: (updatedLogs: DccLog[]) => void;
  saveStockState: (updatedStock: StockItem[], forcePushSnapshot?: StockForcePushSnapshot<StockItem>) => Promise<boolean>;
  stock: StockItem[];
}

export function useStockTransferHandlers({
  currentUser,
  logs,
  orderHistoryRef,
  saveLogsState,
  saveStockState,
  stock,
}: UseStockTransferHandlersDeps) {
  // 5. Transfer stock between warehouse locations (shelving movement)
  const handleTransferStock = (
    skuId: string, 
    fromLoc: string, 
    toLoc: string, 
    qtyToMove: number, 
    expiredDate: string,
    productionCode?: string
  ): boolean => {
    const normalizedEd = normalizeDateToDmy(expiredDate);
    const pc = normalizeProductionCode(productionCode);
    const sourceId = getCanonicalStockId(skuId, normalizedEd, fromLoc, undefined, pc);
    const targetId = getCanonicalStockId(skuId, normalizedEd, toLoc, undefined, pc);

    const updatedStock = [...stock];
    const sourceIdx = findStockIndex(updatedStock, skuId, normalizedEd, fromLoc, sourceId, undefined, pc);

    if (sourceIdx === -1 || updatedStock[sourceIdx].qty < qtyToMove) {
      alert('Stok asal tidak mencukupi untuk ditransfer.');
      return false;
    }

    // 1. Subtract from source
    const srcItem = updatedStock[sourceIdx];
    const srcNewQty = srcItem.qty - qtyToMove;
    const srcSplits = calculatePackQuantities(srcNewQty, srcItem.qtyCtnSize, srcItem.qtyInnerSize);

    updatedStock[sourceIdx] = {
      ...srcItem,
      id: sourceId,
      qty: srcNewQty,
      qtyCtn: srcSplits.qtyCtn,
      qtyInner: srcSplits.qtyInner,
      qtyLoose: srcSplits.qtyLoose
    };

    // 2. Add to target
    const targetIdx = findStockIndex(updatedStock, skuId, normalizedEd, toLoc, targetId, undefined, pc);
    if (targetIdx > -1) {
      const tarItem = updatedStock[targetIdx];
      const tarNewQty = tarItem.qty + qtyToMove;
      const tarSplits = calculatePackQuantities(tarNewQty, tarItem.qtyCtnSize, tarItem.qtyInnerSize);

      updatedStock[targetIdx] = {
        ...tarItem,
        id: targetId,
        qty: tarNewQty,
        qtyCtn: tarSplits.qtyCtn,
        qtyInner: tarSplits.qtyInner,
        qtyLoose: tarSplits.qtyLoose
      };
    } else {
      // Create new record at target location
      const newStatus = getExpiredStatus(normalizedEd);
      const splits = calculatePackQuantities(qtyToMove, srcItem.qtyCtnSize, srcItem.qtyInnerSize);

      updatedStock.unshift({
        id: targetId,
        skuId,
        skuName: srcItem.skuName,
        expiredDate: normalizedEd,
        productionCode: pc || undefined,
        location: toLoc,
        qty: qtyToMove,
        qtyCtnSize: srcItem.qtyCtnSize,
        qtyCtn: splits.qtyCtn,
        qtyInnerSize: srcItem.qtyInnerSize,
        qtyInner: splits.qtyInner,
        qtyLoose: splits.qtyLoose,
        status: newStatus,
        totalQtySku: 0 // Will be recalculated in saveStockState
      });
    }

    saveStockState(updatedStock);

    // Append log
    const logItem: DccLog = {
      id: `log_tr_${Date.now()}`,
      timestamp: new Date().toISOString(),
      type: 'TRANSFER',
      skuId,
      skuName: srcItem.skuName,
      locationFrom: fromLoc,
      locationTo: toLoc,
      qty: qtyToMove,
      expiredDate: normalizedEd,
      ...(pc ? { productionCode: pc } : {}),
      description: `Pemindahan rak internal: dari ${fromLoc} ke ${toLoc}`,
      user: currentUser?.fullName || 'Operator'
    };
    saveLogsState([logItem, ...logs]);
    return true;
  };

  // 6. Transfer IN from outside warehouse (External Warehouse)
  const handleTransferInExternal = (
    skuId: string,
    skuName: string,
    qty: number,
    expiredDate: string,
    targetLocation: string,
    sourceExternal: string,
    refNo: string,
    operator: string,
    productionCode?: string
  ) => {
    const normalizedEd = normalizeDateToDmy(expiredDate);
    const pc = normalizeProductionCode(productionCode);
    const id = getCanonicalStockId(skuId, normalizedEd, targetLocation, undefined, pc);
    const existingIdx = findStockIndex(stock, skuId, normalizedEd, targetLocation, id, undefined, pc);

    let updatedList = [...stock];
    if (existingIdx > -1) {
      const existing = updatedList[existingIdx];
      const mergedQty = existing.qty + qty;
      const splits = calculatePackQuantities(mergedQty, existing.qtyCtnSize, existing.qtyInnerSize);

      updatedList[existingIdx] = {
        ...existing,
        id,
        qty: mergedQty,
        qtyCtn: splits.qtyCtn,
        qtyInner: splits.qtyInner,
        qtyLoose: splits.qtyLoose
      };
    } else {
      // Find pack sizes from other records of same SKU if available, otherwise defaults
      const templateItem = stock.find(item => item.skuId === skuId);
      const qtyCtnSize = templateItem?.qtyCtnSize || 144;
      const qtyInnerSize = templateItem?.qtyInnerSize || 12;
      const splits = calculatePackQuantities(qty, qtyCtnSize, qtyInnerSize);
      const status = getExpiredStatus(normalizedEd);

      updatedList.unshift({
        id,
        skuId,
        skuName,
        expiredDate: normalizedEd,
        productionCode: pc || undefined,
        location: targetLocation,
        qty,
        qtyCtnSize,
        qtyCtn: splits.qtyCtn,
        qtyInnerSize,
        qtyInner: splits.qtyInner,
        qtyLoose: splits.qtyLoose,
        status,
        totalQtySku: qty
      });
    }

    saveStockState(updatedList);

    const logItem: DccLog = {
      id: `log_tr_in_${Date.now()}`,
      timestamp: new Date().toISOString(),
      type: 'TRANSFER_IN',
      skuId,
      skuName,
      locationFrom: `External: ${sourceExternal}`,
      locationTo: targetLocation,
      qty,
      expiredDate: normalizedEd,
      ...(pc ? { productionCode: pc } : {}),
      description: `Transfer IN [Doc: ${refNo}] dari ${sourceExternal} ke lokasi ${targetLocation}`,
      user: operator || currentUser?.fullName || 'Operator'
    };
    saveLogsState([logItem, ...logs]);
  };

  // 7. Transfer OUT to outside warehouse (External Warehouse)
  const handleTransferOutExternal = (
    skuId: string,
    fromLocation: string,
    qtyToTransfer: number,
    destinationExternal: string,
    refNo: string,
    operator: string
  ): boolean => {
    const matchedIdx = stock.findIndex(item => item.skuId === skuId && item.location === fromLocation && item.qty >= qtyToTransfer);
    if (matchedIdx === -1) {
      alert('Stok asal tidak mencukupi untuk ditransfer keluar.');
      return false;
    }

    const updatedList = [...stock];
    const item = updatedList[matchedIdx];
    const newQty = item.qty - qtyToTransfer;
    const splits = calculatePackQuantities(newQty, item.qtyCtnSize, item.qtyInnerSize);

    updatedList[matchedIdx] = {
      ...item,
      qty: newQty,
      qtyCtn: splits.qtyCtn,
      qtyInner: splits.qtyInner,
      qtyLoose: splits.qtyLoose
    };

    saveStockState(updatedList);

    const logItem: DccLog = {
      id: `log_tr_out_${Date.now()}`,
      timestamp: new Date().toISOString(),
      type: 'TRANSFER_OUT',
      skuId,
      skuName: item.skuName,
      locationFrom: fromLocation,
      locationTo: `External: ${destinationExternal}`,
      qty: qtyToTransfer,
      expiredDate: item.expiredDate,
      ...(item.productionCode ? { productionCode: item.productionCode } : {}),
      description: `Transfer OUT [Doc: ${refNo}] dari lokasi ${fromLocation} ke ${destinationExternal}`,
      user: operator || currentUser?.fullName || 'Operator'
    };
    saveLogsState([logItem, ...logs]);
    return true;
  };

  // 8. Process bulk Transfer IN from outside warehouse
  const handleBulkTransferIn = (items: {
    skuId: string;
    qty: number;
    expiredDate: string;
    productionCode?: string;
    location: string;
    sourceExternal: string;
    refNo: string;
    operator: string;
  }[]) => {
    let updatedStock = [...stock];
    const newLogs: DccLog[] = [];
    const timestamp = new Date().toISOString();

    items.forEach((item, index) => {
      const normalizedEd = normalizeDateToDmy(item.expiredDate);
      const pc = normalizeProductionCode(item.productionCode);
      const id = getCanonicalStockId(item.skuId, normalizedEd, item.location, undefined, pc);
      const existingIdx = findStockIndex(updatedStock, item.skuId, normalizedEd, item.location, id, undefined, pc);

      let skuName = '';
      if (existingIdx > -1) {
        const existing = updatedStock[existingIdx];
        skuName = existing.skuName;
        const mergedQty = existing.qty + item.qty;
        const splits = calculatePackQuantities(mergedQty, existing.qtyCtnSize, existing.qtyInnerSize);

        updatedStock[existingIdx] = {
          ...existing,
          id,
          qty: mergedQty,
          qtyCtn: splits.qtyCtn,
          qtyInner: splits.qtyInner,
          qtyLoose: splits.qtyLoose
        };
      } else {
        // Find pack sizes from other records of same SKU if available, otherwise defaults
        const templateItem = updatedStock.find(s => s.skuId === item.skuId);
        skuName = templateItem?.skuName || `${item.skuId} Product`;
        const qtyCtnSize = templateItem?.qtyCtnSize || 144;
        const qtyInnerSize = templateItem?.qtyInnerSize || 12;
        const splits = calculatePackQuantities(item.qty, qtyCtnSize, qtyInnerSize);
        const status = getExpiredStatus(normalizedEd);

        updatedStock.unshift({
          id,
          skuId: item.skuId,
          skuName,
          expiredDate: normalizedEd,
          productionCode: pc || undefined,
          location: item.location,
          qty: item.qty,
          qtyCtnSize,
          qtyCtn: splits.qtyCtn,
          qtyInnerSize,
          qtyInner: splits.qtyInner,
          qtyLoose: splits.qtyLoose,
          status,
          totalQtySku: item.qty
        });
      }

      newLogs.push({
        id: `log_tr_in_bulk_${Date.now()}_${index}_${Math.random().toString(36).substr(2, 4)}`,
        timestamp,
        type: 'TRANSFER_IN',
        skuId: item.skuId,
        skuName,
        locationFrom: `External: ${item.sourceExternal}`,
        locationTo: item.location,
        qty: item.qty,
        expiredDate: normalizedEd,
        ...(pc ? { productionCode: pc } : {}),
        description: `Transfer IN Massal [Doc: ${item.refNo}] dari ${item.sourceExternal} ke lokasi ${item.location}`,
        user: item.operator || currentUser?.fullName || 'Operator'
      });
    });

    saveStockState(updatedStock);
    saveLogsState([...newLogs, ...logs]);
  };

  // 9. Process bulk Transfer OUT to outside warehouse
  const handleBulkTransferOut = (items: {
    skuId: string;
    skuName: string;
    qty: number;
    location: string;
    expiredDate: string;
    productionCode?: string;
    destinationExternal: string;
    refNo: string;
    operator: string;
  }[]): boolean => {
    let updatedStock = [...stock];
    const newLogs: DccLog[] = [];
    const timestamp = new Date().toISOString();

    for (const item of items) {
      const matchedIdx = findStockIndex(updatedStock, item.skuId, item.expiredDate, item.location, undefined, undefined, item.productionCode);
      if (matchedIdx === -1 || updatedStock[matchedIdx].qty < item.qty) {
        alert(`Stok asal untuk SKU ${item.skuId} di lokasi ${item.location} tidak mencukupi saat eksekusi.`);
        return false;
      }

      const sItem = updatedStock[matchedIdx];
      const newQty = sItem.qty - item.qty;
      const splits = calculatePackQuantities(newQty, sItem.qtyCtnSize, sItem.qtyInnerSize);

      updatedStock[matchedIdx] = {
        ...sItem,
        qty: newQty,
        qtyCtn: splits.qtyCtn,
        qtyInner: splits.qtyInner,
        qtyLoose: splits.qtyLoose
      };

      newLogs.push({
        id: `log_tr_out_bulk_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        timestamp,
        type: 'TRANSFER_OUT',
        skuId: item.skuId,
        skuName: item.skuName,
        locationFrom: item.location,
        locationTo: `External: ${item.destinationExternal}`,
        qty: item.qty,
        expiredDate: item.expiredDate,
        ...(item.productionCode ? { productionCode: item.productionCode } : {}),
        description: `Transfer OUT Massal [Doc: ${item.refNo}] dari lokasi ${item.location} ke ${item.destinationExternal}`,
        user: item.operator || currentUser?.fullName || 'Operator'
      });
    }

    saveStockState(updatedStock);
    saveLogsState([...newLogs, ...logs]);
    return true;
  };

  // 10. Process mass internal location transfer (e.g., TRANSIT -> Rak / Antar Rak)
  const handleBulkInternalTransfer = async (items: {
    skuId: string;
    qty: number;
    expiredDate: string;
    productionCode?: string;
    fromLocation: string;
    toLocation: string;
    warehouseId?: string;
    refNo?: string;
    operator?: string;
  }[]): Promise<boolean> => {
    let updatedStock = [...stock];
    const newLogs: DccLog[] = [];
    const timestamp = new Date().toISOString();

    for (const item of items) {
      const formattedExpDate = normalizeDateToDmy(item.expiredDate);

      // Exact expiry only: a stale batch selection must never substitute another lot.
      const sourceMatches=updatedStock.map((s,index)=>({s,index})).filter(({s})=>
        s.skuId.trim().toUpperCase()===item.skuId.trim().toUpperCase() &&
        s.location.trim().toUpperCase()===item.fromLocation.trim().toUpperCase() &&
        normalizeDateToDmy(s.expiredDate)===formattedExpDate &&
        normalizeProductionCode(s.productionCode)===normalizeProductionCode(item.productionCode) &&
        (!item.warehouseId || (s.warehouseId || 'WH-CENTRAL').toUpperCase()===item.warehouseId.trim().toUpperCase()));
      if(sourceMatches.length!==1||!Number.isSafeInteger(item.qty)||item.qty<=0){alert('Batch stok asal tidak ditemukan, ambigu, atau qty tidak valid. Muat ulang dan pilih batch yang tepat.');return false;}
      const sourceIdx=sourceMatches[0].index;

      if (sourceIdx === -1 || updatedStock[sourceIdx].qty < item.qty) {
        const availableQty = sourceIdx > -1 ? updatedStock[sourceIdx].qty : 0;
        alert(`Stok SKU ${item.skuId} di lokasi ${item.fromLocation} tidak mencukupi (tersedia: ${availableQty} pcs, diminta: ${item.qty} pcs) untuk transfer internal.`);
        return false;
      }

      // Stok yang sudah dialokasikan ke order Pending (belum dipick) tidak boleh dipindahkan.
      const lockedForSource = getLockedStockSummary(orderHistoryRef.current).byCanonicalId.get(
        getCanonicalStockId(updatedStock[sourceIdx].skuId, updatedStock[sourceIdx].expiredDate, updatedStock[sourceIdx].location, updatedStock[sourceIdx].warehouseId || 'WH-CENTRAL', updatedStock[sourceIdx].productionCode)
      ) || 0;
      if (updatedStock[sourceIdx].qty - item.qty < lockedForSource) {
        alert(`Transfer ditolak: ${lockedForSource} pcs SKU ${item.skuId} di ${item.fromLocation} sedang dialokasikan ke order yang menunggu picking. Stok bebas hanya ${Math.max(0, updatedStock[sourceIdx].qty - lockedForSource)} pcs (diminta: ${item.qty} pcs).`);
        return false;
      }

      const srcItem = updatedStock[sourceIdx];
      const actualExpDate = srcItem.expiredDate || formattedExpDate || 'No Expired';
      const srcNewQty = Math.max(0, srcItem.qty - item.qty);
      const { qtyCtnSize, qtyInnerSize } = getProductPackSizes(item.skuId, srcItem);
      const srcSplits = calculatePackQuantities(srcNewQty, srcItem.qtyCtnSize || qtyCtnSize, srcItem.qtyInnerSize || qtyInnerSize);

      updatedStock[sourceIdx] = {
        ...srcItem,
        qty: srcNewQty,
        qtyCtn: srcSplits.qtyCtn,
        qtyInner: srcSplits.qtyInner,
        qtyLoose: srcSplits.qtyLoose
      };

      // Add or merge into target location
      let targetIdx = findStockIndex(updatedStock, item.skuId, actualExpDate, item.toLocation, undefined, srcItem.warehouseId, srcItem.productionCode);
      if (targetIdx === -1) {
        targetIdx = updatedStock.findIndex(s =>
          s.skuId.trim().toLowerCase() === item.skuId.trim().toLowerCase() &&
          s.location.trim().toLowerCase() === item.toLocation.trim().toLowerCase() &&
          (s.expiredDate || '').trim().toLowerCase() === actualExpDate.trim().toLowerCase() &&
          normalizeProductionCode(s.productionCode) === normalizeProductionCode(srcItem.productionCode) &&
          (s.warehouseId || 'WH-CENTRAL').toUpperCase() === (srcItem.warehouseId || 'WH-CENTRAL').toUpperCase()
        );
      }

      if (targetIdx > -1) {
        const tarItem = updatedStock[targetIdx];
        const tarNewQty = tarItem.qty + item.qty;
        const tarSplits = calculatePackQuantities(tarNewQty, tarItem.qtyCtnSize || qtyCtnSize, tarItem.qtyInnerSize || qtyInnerSize);

        updatedStock[targetIdx] = {
          ...tarItem,
          qty: tarNewQty,
          qtyCtn: tarSplits.qtyCtn,
          qtyInner: tarSplits.qtyInner,
          qtyLoose: tarSplits.qtyLoose
        };
      } else {
        const targetId = getCanonicalStockId(item.skuId, actualExpDate, item.toLocation, srcItem.warehouseId, srcItem.productionCode);
        const newStatus = getExpiredStatus(actualExpDate);
        const splits = calculatePackQuantities(item.qty, srcItem.qtyCtnSize || qtyCtnSize, srcItem.qtyInnerSize || qtyInnerSize);

        updatedStock.unshift({
          id: targetId,
          skuId: item.skuId,
          skuName: srcItem.skuName,
          expiredDate: actualExpDate,
          productionCode: normalizeProductionCode(srcItem.productionCode) || undefined,
          location: item.toLocation,
          qty: item.qty,
          qtyCtnSize: srcItem.qtyCtnSize || qtyCtnSize,
          qtyCtn: splits.qtyCtn,
          qtyInnerSize: srcItem.qtyInnerSize || qtyInnerSize,
          qtyInner: splits.qtyInner,
          qtyLoose: splits.qtyLoose,
          status: newStatus,
          totalQtySku: item.qty,
          warehouseId: srcItem.warehouseId,
          warehouseName: srcItem.warehouseName
        });
      }

      newLogs.push({
        id: `log_tr_internal_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        timestamp,
        type: 'TRANSFER',
        skuId: item.skuId,
        skuName: srcItem.skuName,
        locationFrom: item.fromLocation,
        locationTo: item.toLocation,
        qty: item.qty,
        expiredDate: actualExpDate,
        ...(srcItem.productionCode ? { productionCode: srcItem.productionCode } : {}),
        description: `Transfer antar lokasi [Doc: ${item.refNo || 'INTERNAL'}] dari ${item.fromLocation} ke ${item.toLocation}`,
        user: item.operator || currentUser?.fullName || 'Operator'
      });
    }

    // Logs only after the stock write succeeds, so history never shows a transfer that did not happen.
    const saved = await saveStockState(updatedStock);
    if (!saved) {
      alert('Transfer gagal disimpan ke server. Stok tidak berubah; muat ulang lalu coba lagi.');
      return false;
    }
    saveLogsState([...newLogs, ...logs]);
    return true;
  };

  return { handleTransferStock, handleTransferInExternal, handleTransferOutExternal, handleBulkTransferIn, handleBulkTransferOut, handleBulkInternalTransfer };
}

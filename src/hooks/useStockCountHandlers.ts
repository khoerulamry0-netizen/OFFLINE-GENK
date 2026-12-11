import { getActiveBranch } from '../supabase';
import { useRef } from 'react';
import type { CatalogItem, StockItem, DccLog, PhysicalAuditItem, UserAccount } from '../types';
import type { StockForcePushSnapshot } from '../utils/stockForcePushSafety';
import { doc, writeBatch } from '../supabase';
import { supabase } from '../supabase';
import { calculatePackQuantities, getExpiredStatus, getProductPackSizes, normalizeDateToDmy, getCanonicalStockId, findStockIndex, normalizeProductionCode } from '../utils/calculations';
import { db } from '../supabase';

/** Extracted from App.tsx: same handlers, with the state they use passed in. */
export interface UseStockCountHandlersDeps {
  audits: PhysicalAuditItem[];
  catalog: CatalogItem[];
  currentUser: UserAccount;
  logs: DccLog[];
  saveLogsState: (updatedLogs: DccLog[]) => void;
  saveStockState: (updatedStock: StockItem[], forcePushSnapshot?: StockForcePushSnapshot<StockItem>) => Promise<boolean>;
  setSyncTrigger: React.Dispatch<React.SetStateAction<number>>;
  stock: StockItem[];
}

export function useStockCountHandlers({
  audits,
  catalog,
  currentUser,
  logs,
  saveLogsState,
  saveStockState,
  setSyncTrigger,
  stock,
}: UseStockCountHandlersDeps) {
  // DCC Audit Stock Count adjustment function
  const handleAdjustStockCount = (
    skuId: string,
    location: string,
    expiredDate: string,
    newQty: number,
    operatorName: string,
    notes: string,
    id?: string,
    productionCode?: string
  ): boolean => {
    const updatedStock = [...stock];
    const idx = findStockIndex(updatedStock, skuId, expiredDate, location, id, undefined, productionCode);

    if (idx > -1) {
      const oldQty = updatedStock[idx].qty;
      const canonicalId = getCanonicalStockId(skuId, expiredDate, location, updatedStock[idx].warehouseId, updatedStock[idx].productionCode);
      const splits = calculatePackQuantities(newQty, updatedStock[idx].qtyCtnSize, updatedStock[idx].qtyInnerSize);

      updatedStock[idx] = {
        ...updatedStock[idx],
        id: canonicalId,
        qty: newQty,
        qtyCtn: splits.qtyCtn,
        qtyInner: splits.qtyInner,
        qtyLoose: splits.qtyLoose
      };

      saveStockState(updatedStock);

      const diff = newQty - oldQty;
      const logItem: DccLog = {
        id: `log_adj_audit_${Date.now()}`,
        timestamp: new Date().toISOString(),
        type: 'ADJUSTMENT',
        skuId,
        skuName: updatedStock[idx].skuName,
        locationFrom: location,
        locationTo: 'DCC Audit Adjust',
        expiredDate: updatedStock[idx].expiredDate,
        ...(updatedStock[idx].productionCode ? { productionCode: updatedStock[idx].productionCode } : {}),
        qty: Math.abs(diff),
        description: `Cek Fisik DCC oleh ${operatorName}: ${diff >= 0 ? 'Surplus/Kelebihan (PLUS)' : 'Kekurangan (MINUS)'} ${Math.abs(diff)} pcs. Keterangan: ${notes}`,
        user: operatorName
      };
      saveLogsState([logItem, ...logs]);
      return true;
    } else {
      alert('Gagal mendeteksi kecocokan item stok di lokasi rak tersebut.');
      return false;
    }
  };

  // DCC Audit Stock Count adjustment function in batch to prevent race conditions during bulk edits (Zone 1 / Excel)
  const countSaveLock = useRef(false);

  const handleAdjustStockCountBatch = async (adjustments: {skuId:string;skuName?:string;brand?:string;barcode?:string;location:string;expiredDate:string;productionCode?:string;newQty:string|number;operatorName:string;notes:string;id?:string;warehouseId?:string;expectedQty?:number}[], auditRecords:PhysicalAuditItem[] = []): Promise<boolean> => {
    if(countSaveLock.current) return false;
    countSaveLock.current=true;
    try {
      const batch=writeBatch(db);
      const seen=new Set<string>();
      const workingStock=[...stock];
      const touchedIds=new Set<string>();
      const touchedSkus=new Set<string>();
      for(const adj of adjustments){
        const exact=adj.id ? workingStock.find(s=>s.id===adj.id) : undefined;
        const wh=adj.warehouseId || exact?.warehouseId;
        if(!wh) throw Error('Identitas gudang tidak tersedia. Buat ulang sesi hitung.');
        const newQtyNum=typeof adj.newQty==='number'?adj.newQty:Number(adj.newQty);
        if(!Number.isSafeInteger(newQtyNum)||newQtyNum<0) throw Error('Jumlah fisik tidak valid.');
        const idx=findStockIndex(workingStock,adj.skuId,adj.expiredDate,adj.location,adj.id,wh,adj.productionCode);
        if(idx<0){
          if(adj.expectedQty!==0) throw Error('Batch stok tidak ditemukan. Muat ulang sesi hitung.');
          const normEd=normalizeDateToDmy(adj.expiredDate);
          const cleanLoc=adj.location.trim().toUpperCase();
          const normPc=normalizeProductionCode(adj.productionCode);
          const newId=getCanonicalStockId(adj.skuId,normEd,cleanLoc,wh,normPc);
          if(seen.has(newId)) throw Error('Batch stok terhitung dua kali.');
          seen.add(newId);
          const tmpl=workingStock.find(s=>s.skuId.toLowerCase()===adj.skuId.toLowerCase());
          const cat=catalog.find(c=>c.skuId.toLowerCase()===adj.skuId.toLowerCase());
          const packSpec=getProductPackSizes(adj.skuId);
          const ctnSize=tmpl?.qtyCtnSize||cat?.qtyCtnSize||packSpec.qtyCtnSize;
          const innerSize=tmpl?.qtyInnerSize||cat?.qtyInnerSize||packSpec.qtyInnerSize;
          const created:StockItem={
            id:newId,
            warehouseId:wh,
            warehouseName:tmpl?.warehouseName||wh,
            skuId:tmpl?.skuId||cat?.skuId||adj.skuId,
            skuName:tmpl?.skuName||cat?.skuName||adj.skuName||adj.skuId,
            brand:tmpl?.brand||cat?.brand||adj.brand,
            barcode:tmpl?.barcode||cat?.barcode||adj.barcode,
            expiredDate:normEd,
            ...(normPc?{productionCode:normPc}:{}),
            location:cleanLoc,
            qty:newQtyNum,
            totalQtySku:newQtyNum,
            qtyCtnSize:ctnSize,
            qtyInnerSize:innerSize,
            ...calculatePackQuantities(newQtyNum,ctnSize,innerSize),
            status:getExpiredStatus(normEd)
          };
          if (!cat) {
            const cleanSkuKey = created.skuId.trim().toUpperCase();
            batch.set(doc(db, 'catalog', cleanSkuKey), {
              id: cleanSkuKey,
              skuId: cleanSkuKey,
              sku: cleanSkuKey,
              skuName: created.skuName,
              name: created.skuName,
              brand: created.brand,
              barcode: created.barcode,
              qtyCtnSize: ctnSize,
              qtyInnerSize: innerSize,
            });
          }
          workingStock.push(created);
          touchedIds.add(newId);
          touchedSkus.add(created.skuId.trim().toUpperCase());
          const logId='log_count_'+crypto.randomUUID();
          batch.set(doc(db,'logs',logId),{id:logId,timestamp:new Date().toISOString(),type:'ADJUSTMENT',skuId:created.skuId,skuName:created.skuName,warehouseId:wh,expiredDate:normEd,...(normPc?{productionCode:normPc}:{}),locationFrom:cleanLoc,locationTo:cleanLoc,qty:Math.abs(newQtyNum),description:'Cek Fisik PLUS: '+adj.notes,user:adj.operatorName});
          continue;
        }
        const source=workingStock[idx];
        if(seen.has(source.id)) throw Error('Batch stok terhitung dua kali.');
        seen.add(source.id);
        if(adj.expectedQty!==undefined && source.qty!==adj.expectedQty) throw Error('Stok berubah sejak sesi hitung dibuat. Periksa ulang hitungan.');
        const updated={...source,qty:newQtyNum,...calculatePackQuantities(newQtyNum,source.qtyCtnSize,source.qtyInnerSize)};
        workingStock[idx]=updated;
        touchedIds.add(source.id);
        touchedSkus.add(source.skuId.trim().toUpperCase());
        const diff=newQtyNum-source.qty;
        const logId='log_count_'+crypto.randomUUID();
        batch.set(doc(db,'logs',logId),{id:logId,timestamp:new Date().toISOString(),type:'ADJUSTMENT',skuId:source.skuId,skuName:source.skuName,warehouseId:wh,expiredDate:source.expiredDate,...(source.productionCode?{productionCode:source.productionCode}:{}),locationFrom:source.location,locationTo:source.location,qty:Math.abs(diff),description:'Cek Fisik '+(diff>=0?'PLUS':'MINUS')+': '+adj.notes,user:adj.operatorName});
      }
      const skuTotals:Record<string,number>={};
      for(const row of workingStock){const k=row.skuId.trim().toUpperCase();skuTotals[k]=(skuTotals[k]||0)+row.qty;}
      for(const row of workingStock){
        const k=row.skuId.trim().toUpperCase();
        const nextTotal=skuTotals[k]??row.qty;
        if(touchedIds.has(row.id) || (touchedSkus.has(k) && row.totalQtySku!==nextTotal)){
          batch.set(doc(db,'stock',row.id),{...row,totalQtySku:nextTotal});
        }
      }
      for(const audit of auditRecords) batch.set(doc(db,'audits',audit.id),audit);
      await batch.commit();return true;
    }catch(e:any){alert(e.message || 'Penyimpanan hitungan gagal.');return false;}
    finally{countSaveLock.current=false;}
  };

  async function saveStockCount(records: PhysicalAuditItem[], approve = false): Promise<boolean> {
    if (!records.length || currentUser?.role === 'Viewer') return false;
    const isReview = approve || records.some(record => record.stockCount?.state === 'RECOUNT');
    if (currentUser?.role === 'Operator Opname') {
      if (isReview || !supabase) return false;
      const { error } = await supabase.rpc('submit_operator_stock_count', {
        p_branch: getActiveBranch(), p_records: records,
      });
      if (error) {
        alert(error.message);
        return false;
      }
      setSyncTrigger(value => value + 1);
      return true;
    }
    if (isReview && !['Admin', 'Administrator'].includes(currentUser?.role || '')) return false;
    if (isReview && records.some(record => !audits.some(current =>
      current.id === record.id && current.stockCount?.state === 'PENDING'))) return false;

    const adjustments = [];
    if (approve) {
      for (const record of records) {
        const count = record.stockCount!;
        const row = stock.find(item => item.id === count.stockId);
        if (!count.stockId) {
          if (record.skuName === 'Temuan fisik') continue;
          if (record.skuId) {
            if (record.physicalQty > 0) {
              adjustments.push({
                id: getCanonicalStockId(record.skuId, record.expiredDate, record.location, count.warehouseId, record.productionCode),
                skuId: record.skuId,
                skuName: record.skuName,
                brand: record.brand,
                barcode: record.barcode,
                warehouseId: count.warehouseId,
                location: record.location,
                expiredDate: record.expiredDate,
                productionCode: record.productionCode,
                newQty: record.physicalQty,
                expectedQty: 0,
                operatorName: currentUser?.fullName || '',
                notes: 'Persetujuan ' + record.notes,
              });
            }
            continue;
          }
          if (stock.some(item => item.location.trim().toUpperCase() === record.location &&
            (item.warehouseId || 'WH-CENTRAL') === count.warehouseId)) {
            alert('Isi rak berubah sejak dihitung. Minta hitung ulang.');
            return false;
          }
          continue;
        }
        if (!row || count.revision === null || row.qty !== record.systemQty ||
          row.__wms_revision !== count.revision) {
          alert('Stok berubah sejak dihitung. Minta hitung ulang.');
          return false;
        }
        if (record.difference) adjustments.push({
          id: row.id, skuId: record.skuId, warehouseId: count.warehouseId,
          location: record.location, expiredDate: record.expiredDate, productionCode: row.productionCode,
          newQty: record.physicalQty, expectedQty: record.systemQty,
          operatorName: currentUser?.fullName || '', notes: 'Persetujuan ' + record.notes,
        });
      }
      records = records.map(record => ({
        ...record, isAdjusted: record.difference !== 0,
        stockCount: {...record.stockCount!, state: 'APPROVED'},
      }));
    }
    return handleAdjustStockCountBatch(adjustments, records);
  }

  return { handleAdjustStockCount, handleAdjustStockCountBatch, saveStockCount };
}

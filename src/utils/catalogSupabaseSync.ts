import { CatalogItem } from '../types';
import { doc, writeBatch, handleSupabaseError, OperationType } from '../supabase';
import { getBarcodeForSku, getProductBrand } from '../data/barcodeMap';
import { db } from '../supabase';

/** Extracted from App.tsx: uses no component state. */
export const syncCatalogToSupabase = async (newCatalog: CatalogItem[], oldCatalog: CatalogItem[]) => {
      try {
    const oldMap = new Map(oldCatalog.map(item => [(item.id || item.skuId).toUpperCase(), item]));
    const newMap = new Map(newCatalog.map(item => [(item.id || item.skuId).toUpperCase(), item]));
    const operations: { type: 'set' | 'delete'; id: string; data?: any }[] = [];

    for (const [id, newItem] of newMap.entries()) {
      const oldItem = oldMap.get(id);
      const docId = (newItem.id || newItem.skuId).toUpperCase();
      const dataToSave: CatalogItem = {
        id: docId,
        skuId: newItem.skuId,
        skuName: newItem.skuName,
        brand: getProductBrand(newItem.skuId, newItem.skuName, newItem.brand),
        barcode: getBarcodeForSku(newItem.skuId, newItem.barcode),
        qtyCtnSize: newItem.qtyCtnSize || 720,
        qtyInnerSize: newItem.qtyInnerSize || 12
      };

      if (!oldItem || JSON.stringify(dataToSave) !== JSON.stringify(oldItem)) {
        operations.push({ type: 'set', id: docId, data: dataToSave });
      }
    }

    for (const id of oldMap.keys()) {
      if (!newMap.has(id)) {
        operations.push({ type: 'delete', id });
      }
    }

    if (operations.length === 0) return;

    const chunkSize = 400;
    for (let i = 0; i < operations.length; i += chunkSize) {
      const chunk = operations.slice(i, i + chunkSize);
      const batch = writeBatch(db);
      chunk.forEach(op => {
        const docRef = doc(db, 'catalog', op.id);
        if (op.type === 'set') {
          batch.set(docRef, op.data);
        } else {
          batch.delete(docRef);
        }
      });
      await batch.commit();
    }
  } catch (err) {
    handleSupabaseError(err, OperationType.WRITE, 'catalog');
  }
};

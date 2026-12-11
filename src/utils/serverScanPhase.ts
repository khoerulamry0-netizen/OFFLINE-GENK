import { OutboundItem } from '../types';
import { supabase } from '../supabase';

/** Extracted from App.tsx: uses no component state. */
export const completeServerScanPhase = async (
  branch: string,
  reference: string,
  basket: string,
  phase: 'sorting' | 'packing',
  fallbackItems?: Pick<OutboundItem, 'skuId' | 'qty'>[]
): Promise<'completed' | 'unavailable'> => {
  if (!supabase) return 'unavailable';
  const cleanBasket = (basket || reference).trim().toUpperCase();
  let sessionData: any = null;
  const statusRes = await supabase.rpc('get_order_scan_status', {
    p_branch: branch,
    p_reference: reference,
    p_phase: phase
  });
  if (statusRes.error) {
    const code = String(statusRes.error.code || '');
    const msg = String(statusRes.error.message || '');
    if (code === 'PGRST202' || /could not find the function/i.test(msg)) {
      return 'unavailable';
    }
    if (!/tidak ditemukan/i.test(msg)) {
      throw new Error(msg || 'Gagal memeriksa status scan server.');
    }
  } else {
    sessionData = statusRes.data;
  }

  if (
    sessionData &&
    sessionData.state === 'finished' &&
    sessionData.current === true &&
    (phase === 'packing' || String(sessionData.basket || '').trim().toUpperCase() === cleanBasket)
  ) {
    return 'completed';
  }

  if (
    sessionData &&
    sessionData.state === 'open' &&
    (sessionData.current !== true || String(sessionData.basket || '').trim().toUpperCase() !== cleanBasket)
  ) {
    const cancelRes = await supabase.rpc('cancel_order_scan', { p_session: sessionData.session });
    if (cancelRes.error) {
      throw new Error(cancelRes.error.message || 'Gagal mereset sesi scan sebelumnya.');
    }
    sessionData = null;
  }

  if (!sessionData || sessionData.state !== 'open') {
    const newSessionId = crypto.randomUUID();
    const startRes = await supabase.rpc('start_order_scan', {
      p_session: newSessionId,
      p_branch: branch,
      p_reference: reference,
      p_phase: phase,
      p_basket: cleanBasket
    });
    if (startRes.error) {
      const code = String(startRes.error.code || '');
      const msg = String(startRes.error.message || '');
      if (code === 'PGRST202' || /could not find the function/i.test(msg)) {
        return 'unavailable';
      }
      throw new Error(`${reference} (${cleanBasket}): ${msg || 'Gagal memulai sesi scan server.'}`);
    }
    sessionData = { session: newSessionId, state: 'open', counts: [] };
  }

  const sessionId = String(sessionData.session);
  const counts = Array.isArray(sessionData.counts) ? sessionData.counts : [];
  const scanCodes: string[] = [];
  if (counts.length > 0) {
    for (const line of counts) {
      const sku = String(line.sku || '').trim();
      const required = Number(line.required || 0);
      const scanned = Number(line.scanned || 0);
      const remaining = Math.max(0, required - scanned);
      for (let i = 0; i < remaining; i++) {
        scanCodes.push(sku);
      }
    }
  } else if (fallbackItems?.length) {
    for (const item of fallbackItems) {
      const sku = String(item.skuId || '').trim();
      const qty = Math.max(0, Number(item.qty || 0));
      for (let i = 0; i < qty; i++) {
        scanCodes.push(sku);
      }
    }
  }

  const scanWorkerCount = Math.min(4, scanCodes.length);
  let scanCursor = 0;
  await Promise.all(
    Array.from({ length: scanWorkerCount }, async () => {
      while (scanCursor < scanCodes.length) {
        const sku = scanCodes[scanCursor++];
        const recRes = await supabase.rpc('record_order_scan', {
          p_session: sessionId,
          p_request: crypto.randomUUID(),
          p_code: sku
        });
        if (recRes.error) {
          throw new Error(`${reference} (${sku}): ${recRes.error.message || 'Gagal mencatat scan ke server.'}`);
        }
      }
    })
  );

  const finRes = await supabase.rpc('finish_order_scan', {
    p_session: sessionId,
    p_request: crypto.randomUUID()
  });
  if (finRes.error) {
    throw new Error(`${reference} (${cleanBasket}): ${finRes.error.message || 'Gagal menyelesaikan sesi scan server.'}`);
  }
  return 'completed';
};

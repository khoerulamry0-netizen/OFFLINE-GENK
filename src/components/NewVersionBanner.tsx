import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';

declare const __APP_BUILD_ID__: string;

const CHECK_INTERVAL_MS = 2 * 60 * 1000;
const currentBuildId = typeof __APP_BUILD_ID__ === 'string' ? __APP_BUILD_ID__ : 'dev';

/**
 * Polls /version.json (written at build time) and shows a banner when a newer
 * deploy is live. Never reloads by itself, so unsaved work is not lost.
 */
export default function NewVersionBanner() {
  const [newBuildId, setNewBuildId] = useState<string | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  useEffect(() => {
    if (currentBuildId === 'dev') return;
    let stopped = false;
    let busy = false;
    const check = async () => {
      if (busy || stopped || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const res = await fetch('/version.json?t=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        const live = typeof data?.buildId === 'string' ? data.buildId : '';
        if (!stopped && live && live !== currentBuildId) setNewBuildId(live);
      } catch {
        // Offline or blocked: try again on the next tick.
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(check, CHECK_INTERVAL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    void check();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  if (!newBuildId || dismissedId === newBuildId) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[9999] w-[calc(100%-2rem)] max-w-md rounded-xl border border-emerald-500/40 bg-[#11141B] shadow-2xl shadow-black/50 p-4 flex items-start gap-3"
    >
      <RefreshCw className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-bold text-white">Versi baru tersedia</p>
        <p className="text-xs text-slate-400 mt-0.5">
          Simpan dulu pekerjaan yang sedang berjalan, lalu klik Muat Ulang untuk memakai versi terbaru.
        </p>
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black cursor-pointer"
          >
            Muat Ulang
          </button>
          <button
            type="button"
            onClick={() => setDismissedId(newBuildId)}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-300 hover:text-white text-xs font-bold cursor-pointer"
          >
            Nanti
          </button>
        </div>
      </div>
      <button
        type="button"
        aria-label="Tutup"
        onClick={() => setDismissedId(newBuildId)}
        className="text-slate-500 hover:text-white cursor-pointer"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

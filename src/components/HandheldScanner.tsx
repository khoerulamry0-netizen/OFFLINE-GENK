import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Keyboard, ScanLine } from 'lucide-react';
import ModalFrame from './ModalFrame';
import {
  attachHandheldScanner,
  createBurstTracker,
  HANDHELD_CHANGE_EVENT,
  HANDHELD_SCAN_EVENT,
  loadHandheldSettings,
  saveHandheldSettings,
  showKeyboardFor,
  type BurstResult,
  type HandheldScanDetail,
  type HandheldSettings,
} from '../utils/handheldScanner';

/** Settings saved on this device, kept in step across components. */
export function useHandheldSettings(): [HandheldSettings, (next: HandheldSettings) => void] {
  const [settings, setSettings] = useState<HandheldSettings>(() => loadHandheldSettings());
  useEffect(() => {
    const sync = () => setSettings(loadHandheldSettings());
    window.addEventListener(HANDHELD_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(HANDHELD_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return [settings, saveHandheldSettings];
}

/** Global listeners plus the "show keyboard" button for scan fields. Renders nothing while the mode is off. */
export function HandheldScannerBridge() {
  const [settings] = useHandheldSettings();
  const [focusedScan, setFocusedScan] = useState<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!settings.enabled) return;
    return attachHandheldScanner(document, settings);
  }, [settings]);

  useEffect(() => {
    if (!settings.enabled || !settings.hideKeyboard) {
      setFocusedScan(null);
      return;
    }
    const onIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      setFocusedScan(el && el.tagName === 'INPUT' && el.hasAttribute('data-wms-scan') ? (el as HTMLInputElement) : null);
    };
    const onOut = () => setTimeout(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || !el.hasAttribute('data-wms-scan')) setFocusedScan(null);
    }, 0);
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, [settings.enabled, settings.hideKeyboard]);

  if (!focusedScan) return null;
  return (
    <button
      type="button"
      className="fixed bottom-4 right-4 z-[90] inline-flex items-center gap-1.5 rounded-full bg-slate-900/90 px-3.5 py-2.5 text-xs font-bold text-white shadow-lg ring-1 ring-white/20"
      onMouseDown={e => e.preventDefault()}
      onClick={() => showKeyboardFor(focusedScan)}
      aria-label="Tampilkan keyboard untuk ketik manual"
    >
      <Keyboard className="h-4 w-4" /> Ketik manual
    </button>
  );
}

type TestResult = BurstResult & { terminator: string };

function SettingsModal({ onClose }: { onClose: () => void }) {
  const [settings, save] = useHandheldSettings();
  const [value, setValue] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [lastRouted, setLastRouted] = useState<HandheldScanDetail | null>(null);
  const tracker = useRef(createBurstTracker(settings));
  useEffect(() => {
    tracker.current = createBurstTracker(settings);
  }, [settings]);
  useEffect(() => {
    const onScan = (e: Event) => { const d = (e as CustomEvent<HandheldScanDetail>).detail; if (d.routed !== 'none') setLastRouted(d); };
    window.addEventListener(HANDHELD_SCAN_EVENT, onScan);
    return () => window.removeEventListener(HANDHELD_SCAN_EVENT, onScan);
  }, []);

  const set = (patch: Partial<HandheldSettings>) => save({ ...settings, ...patch });
  const onTestKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key.length === 1) {
      tracker.current.feed(e.key, e.timeStamp);
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      setResult({ ...tracker.current.finish(e.timeStamp), terminator: e.key });
      setValue('');
    }
  };

  const toggle = (label: string, hint: string, checked: boolean, onChange: (v: boolean) => void, disabled = false) => (
    <label className={`flex items-start gap-3 rounded-xl border border-slate-700 p-3 ${disabled ? 'opacity-50' : ''}`}>
      <input type="checkbox" className="mt-1 h-4 w-4" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-bold text-slate-100">{label}</span>
        <span className="block text-xs text-slate-400">{hint}</span>
      </span>
    </label>
  );

  return (
    <ModalFrame titleId="handheld-scanner-title" onClose={onClose} className="w-[95vw] max-w-xl max-h-[92vh] overflow-y-auto bg-[#0E121A] p-5 text-slate-100">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 id="handheld-scanner-title" className="flex items-center gap-2 text-lg font-black">
            <ScanLine className="h-5 w-5 text-emerald-400" /> Handheld Scanner
          </h2>
          <p className="mt-1 text-xs text-slate-400">Pengaturan ini hanya untuk perangkat ini (disimpan di browser).</p>
        </div>
        <button data-modal-close type="button" onClick={onClose} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-bold">
          Tutup
        </button>
      </header>

      <div className="mt-4 space-y-2">
        {toggle('Mode handheld scanner', 'Scan tetap masuk ke kolom scan di layar walau kolomnya tidak sedang dipilih. Enter dari scanner tidak akan menekan tombol yang sedang terpilih.', settings.enabled, v => set({ enabled: v }))}
        {toggle('Sembunyikan keyboard layar di kolom scan', 'Untuk PDA Android. Keyboard tidak menutupi layar; tekan "Ketik manual" kalau perlu mengetik.', settings.hideKeyboard, v => set({ hideKeyboard: v }), !settings.enabled)}
        {toggle('Terima Tab sebagai akhir scan', 'Untuk scanner yang mengirim Tab, bukan Enter, setelah kode.', settings.acceptTab, v => set({ acceptTab: v }), !settings.enabled)}
        {toggle('Getar saat scan diterima', 'Kalau perangkat mendukung getar.', settings.vibrate, v => set({ vibrate: v }), !settings.enabled)}
        <label className={`flex items-center justify-between gap-3 rounded-xl border border-slate-700 p-3 ${settings.enabled ? '' : 'opacity-50'}`}>
          <span>
            <span className="block text-sm font-bold">Kecepatan scanner</span>
            <span className="block text-xs text-slate-400">Jeda maksimum antar karakter. Naikkan kalau scan sering dianggap ketikan manual.</span>
          </span>
          <select
            className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs"
            disabled={!settings.enabled}
            value={settings.maxGapMs}
            onChange={e => set({ maxGapMs: Number(e.target.value) })}
          >
            <option value={30}>30 ms (cepat)</option>
            <option value={50}>50 ms (standar)</option>
            <option value={80}>80 ms</option>
            <option value={120}>120 ms (Bluetooth lambat)</option>
          </select>
        </label>
      </div>

      <section className="mt-5 rounded-xl border border-slate-700 p-3">
        <h3 className="text-sm font-black">Tes scanner</h3>
        <p className="mt-1 text-xs text-slate-400">Pilih kolom di bawah lalu scan barcode apa saja.</p>
        <input
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={onTestKey}
          placeholder="Scan di sini..."
          aria-label="Kolom tes scanner"
          className="mt-2 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2.5 font-mono text-sm"
        />
        {result && (
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <dt className="text-slate-400">Kode</dt>
            <dd className="break-all font-mono font-bold">{result.code || '(kosong)'}</dd>
            <dt className="text-slate-400">Panjang</dt>
            <dd>{result.length} karakter</dd>
            <dt className="text-slate-400">Akhiran</dt>
            <dd>{result.terminator}</dd>
            <dt className="text-slate-400">Jeda rata-rata / terlama</dt>
            <dd>{result.avgGapMs ?? '-'} ms / {result.maxGapMs ?? '-'} ms</dd>
            <dt className="text-slate-400">Hasil</dt>
            <dd className={result.isScanner ? 'font-bold text-emerald-400' : 'font-bold text-amber-300'}>
              {result.isScanner ? 'Terdeteksi sebagai scanner' : 'Dianggap ketikan manual'}
            </dd>
          </dl>
        )}
        {result && !result.isScanner && result.maxGapMs != null && result.maxGapMs > settings.maxGapMs && (
          <p className="mt-2 text-xs text-amber-200">
            Jeda terlama {result.maxGapMs} ms lebih besar dari batas {settings.maxGapMs} ms. Kalau ini memang scanner, naikkan pengaturan kecepatan.
          </p>
        )}
        {lastRouted && (
          <p className="mt-2 text-[11px] text-slate-500">
            Scan terakhir di aplikasi: {lastRouted.code} ({lastRouted.routed === 'injected' ? 'dimasukkan ke kolom scan' : lastRouted.routed === 'focused' ? 'langsung di kolom scan' : 'tidak ada kolom scan'})
          </p>
        )}
      </section>

      <section className="mt-5 space-y-1.5 text-xs text-slate-400">
        <h3 className="text-sm font-black text-slate-100">Pengaturan di perangkat scanner</h3>
        <p>Set scanner ke mode <b>keyboard / keystroke</b> (bukan broadcast intent atau clipboard), akhiran <b>Enter</b> (atau Tab), tanpa awalan.</p>
        <ul className="list-disc space-y-1 pl-5">
          <li><b>Zebra</b>: DataWedge → profil browser → Keystroke output aktif, Intent output mati, Basic data formatting: Send ENTER key.</li>
          <li><b>Honeywell</b>: Settings → Scanning → Internal Scanner → Default profile → Data Processing Settings → Wedge Method: Standard/Keyboard, Suffix: \n (Enter).</li>
          <li><b>Urovo / iData / Chainway / Newland</b>: aplikasi Scanner settings → Output mode: Keyboard / Simulate keystroke, Add suffix: Enter.</li>
          <li><b>Scanner Bluetooth</b> (ring/gun): pasang sebagai keyboard HID, lalu scan barcode "Add Enter suffix" dari manualnya.</li>
        </ul>
        <p>Buka WMS di Chrome. Untuk layar penuh, pilih menu Chrome → "Tambahkan ke layar utama".</p>
      </section>
    </ModalFrame>
  );
}

/** Top-bar button: shows whether the mode is on and opens its settings. */
export function HandheldScannerButton() {
  const [settings] = useHandheldSettings();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="blues-icon-button relative"
        aria-label={settings.enabled ? 'Handheld scanner aktif — buka pengaturan' : 'Pengaturan handheld scanner'}
        title={settings.enabled ? 'Handheld scanner: aktif' : 'Handheld scanner'}
        onClick={() => setOpen(true)}
      >
        <ScanLine size={19} />
        {settings.enabled && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />}
      </button>
      {open && <SettingsModal onClose={() => setOpen(false)} />}
    </>
  );
}

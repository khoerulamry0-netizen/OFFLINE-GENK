/**
 * Handheld (PDA / ring / gun) barcode scanner support.
 *
 * Scanners in "keyboard wedge" mode type the barcode as fast keystrokes and end it with
 * Enter or Tab. The app already accepts that when a scan field has focus. This module adds,
 * per device and only when switched on:
 *  - catching a scan while no field has focus and sending it to the screen's scan field;
 *  - treating a Tab suffix like Enter in scan fields;
 *  - hiding the on-screen keyboard in scan fields (inputmode="none"), so it does not cover
 *    half of a small PDA screen;
 *  - stripping AIM symbology prefixes (]C1, ]E0, ...) that some scanners send.
 *
 * Scan fields opt in with the attribute data-wms-scan: "submit" (default) submits their form
 * or presses Enter after the code; "field" only fills the value and moves focus away, for
 * fields that are part of a larger form.
 */

export interface HandheldSettings {
  enabled: boolean;
  hideKeyboard: boolean;
  acceptTab: boolean;
  /** Longest gap between two keystrokes of one scan. Human typing is slower (~100 ms+). */
  maxGapMs: number;
  minLength: number;
  vibrate: boolean;
}

export const DEFAULT_HANDHELD_SETTINGS: HandheldSettings = {
  enabled: false,
  hideKeyboard: true,
  acceptTab: true,
  maxGapMs: 50,
  minLength: 3,
  vibrate: true,
};

export const HANDHELD_STORAGE_KEY = 'wms_handheld_scanner_v1';
export const HANDHELD_CHANGE_EVENT = 'wms-handheld-change';
export const HANDHELD_SCAN_EVENT = 'wms-handheld-scan';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const defaultStorage = (): StorageLike | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export function loadHandheldSettings(storage: StorageLike | null = defaultStorage()): HandheldSettings {
  try {
    const raw = storage?.getItem(HANDHELD_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HANDHELD_SETTINGS };
    const parsed = JSON.parse(raw) || {};
    const s = { ...DEFAULT_HANDHELD_SETTINGS };
    if (typeof parsed.enabled === 'boolean') s.enabled = parsed.enabled;
    if (typeof parsed.hideKeyboard === 'boolean') s.hideKeyboard = parsed.hideKeyboard;
    if (typeof parsed.acceptTab === 'boolean') s.acceptTab = parsed.acceptTab;
    if (typeof parsed.vibrate === 'boolean') s.vibrate = parsed.vibrate;
    const gap = Number(parsed.maxGapMs);
    if (Number.isFinite(gap)) s.maxGapMs = Math.min(200, Math.max(10, Math.round(gap)));
    const min = Number(parsed.minLength);
    if (Number.isFinite(min)) s.minLength = Math.min(20, Math.max(1, Math.round(min)));
    return s;
  } catch {
    return { ...DEFAULT_HANDHELD_SETTINGS };
  }
}

export function saveHandheldSettings(settings: HandheldSettings, storage: StorageLike | null = defaultStorage()) {
  try {
    storage?.setItem(HANDHELD_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* private mode or full storage: keep the in-memory value */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(HANDHELD_CHANGE_EVENT, { detail: settings }));
}

/** Drops an AIM symbology identifier, control characters and surrounding spaces. */
export function normalizeScannedCode(raw: string): string {
  let code = String(raw ?? '');
  code = code.replace(/^\][A-Za-z][0-9A-Za-z]/, '');
  // eslint-disable-next-line no-control-regex
  code = code.replace(/[\u0000-\u001f\u007f]/g, '');
  return code.trim();
}

export interface BurstResult {
  code: string;
  isScanner: boolean;
  length: number;
  avgGapMs: number | null;
  maxGapMs: number | null;
}

/**
 * Tracks keystroke timing to tell a scanner from a person. Feed printable characters with
 * their event time, then call finish() on the terminator key.
 */
export function createBurstTracker(opts: { maxGapMs: number; minLength: number }) {
  let chars: string[] = [];
  let times: number[] = [];
  const reset = () => {
    chars = [];
    times = [];
  };
  return {
    feed(char: string, time: number) {
      const last = times[times.length - 1];
      // A long pause starts a new burst: earlier keys were typed by hand.
      if (last != null && time - last > opts.maxGapMs * 4) reset();
      chars.push(char);
      times.push(time);
    },
    size: () => chars.length,
    reset,
    /** The terminator's own gap is allowed some slack: some scanners pause before the suffix. */
    finish(time: number): BurstResult {
      const gaps: number[] = [];
      for (let i = 1; i < times.length; i += 1) gaps.push(times[i] - times[i - 1]);
      const last = times[times.length - 1];
      const tailGap = last == null ? Infinity : time - last;
      const maxGap = gaps.length ? Math.max(...gaps) : null;
      const avgGap = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
      const raw = chars.join('');
      const result: BurstResult = {
        code: normalizeScannedCode(raw),
        length: chars.length,
        avgGapMs: avgGap == null ? null : Math.round(avgGap * 10) / 10,
        maxGapMs: maxGap,
        isScanner:
          chars.length >= Math.max(1, opts.minLength) &&
          gaps.length > 0 &&
          (maxGap as number) <= opts.maxGapMs &&
          tailGap <= opts.maxGapMs * 4,
      };
      reset();
      return result;
    },
  };
}

const EDITABLE_INPUT_TYPES = new Set(['', 'text', 'search', 'tel', 'url', 'email', 'number', 'password']);

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  if (tag === 'INPUT') return EDITABLE_INPUT_TYPES.has(((el as HTMLInputElement).getAttribute('type') || '').toLowerCase());
  return false;
}

const isScanField = (el: Element | null): el is HTMLInputElement =>
  !!el && el.tagName === 'INPUT' && (el as HTMLElement).hasAttribute('data-wms-scan');

const defaultIsVisible = (el: HTMLElement) => el.getClientRects().length > 0;

/** Picks the scan field a stray scan belongs to: the last one used if still on screen, else the topmost dialog's, else the page's first. */
export function findScanTarget(
  doc: Document,
  lastUsed: HTMLInputElement | null,
  isVisible: (el: HTMLElement) => boolean = defaultIsVisible
): HTMLInputElement | null {
  const usable = (el: HTMLInputElement | null): el is HTMLInputElement =>
    !!el && el.isConnected && !el.disabled && !el.readOnly && isVisible(el);
  const dialogs = Array.from(doc.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"]')).filter(isVisible);
  const scope: ParentNode = dialogs.length ? dialogs[dialogs.length - 1] : doc;
  if (usable(lastUsed) && (scope === doc || (scope as HTMLElement).contains(lastUsed))) return lastUsed;
  const fields = Array.from(scope.querySelectorAll<HTMLInputElement>('input[data-wms-scan]'));
  return fields.find(usable) || null;
}

/** Sets a React-controlled input's value the way typing would. */
export function setNativeInputValue(el: HTMLInputElement, value: string) {
  const proto = Object.getPrototypeOf(el);
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Submits a scan field after its value was set. Deferred one tick so React has re-rendered
 * with the new value before the submit handler reads it.
 */
export function submitScanField(el: HTMLInputElement, schedule: (fn: () => void) => void = fn => setTimeout(fn, 0)) {
  const mode = el.getAttribute('data-wms-scan') || 'submit';
  schedule(() => {
    if (!el.isConnected) return;
    if (mode === 'field') {
      el.blur();
      return;
    }
    const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true } as KeyboardEventInit);
    const notCancelled = el.dispatchEvent(enter);
    if (notCancelled && el.form) {
      if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
      else el.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  });
}

export interface HandheldScanDetail extends BurstResult {
  terminator: 'Enter' | 'Tab';
  routed: 'focused' | 'injected' | 'none';
}

/**
 * Installs the document listeners. Returns a function that removes them and restores any
 * inputmode attribute it changed.
 */
export function attachHandheldScanner(
  doc: Document,
  settings: HandheldSettings,
  opts: { isVisible?: (el: HTMLElement) => boolean; schedule?: (fn: () => void) => void; onScan?: (d: HandheldScanDetail) => void } = {}
) {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const tracker = createBurstTracker(settings);
  let lastUsed: HTMLInputElement | null = null;
  const touched = new Set<HTMLInputElement>();

  const report = (d: HandheldScanDetail) => {
    opts.onScan?.(d);
    try {
      win?.dispatchEvent(new CustomEvent(HANDHELD_SCAN_EVENT, { detail: d }));
    } catch {
      /* old browsers without CustomEvent constructor */
    }
    if (settings.vibrate && d.routed !== 'none') {
      try {
        (win?.navigator as Navigator | undefined)?.vibrate?.(40);
      } catch {
        /* not supported */
      }
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    const el = e.target as Element | null;
    if (!isScanField(el)) return;
    lastUsed = el;
    if (settings.hideKeyboard && el.dataset.wmsKeyboard !== 'on' && !el.hasAttribute('inputmode')) {
      el.setAttribute('inputmode', 'none');
      touched.add(el);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    const active = doc.activeElement;
    const time = e.timeStamp || Date.now();

    if (e.key.length === 1) {
      tracker.feed(e.key, time);
      return;
    }
    const isTerminator = e.key === 'Enter' || (e.key === 'Tab' && settings.acceptTab && !e.shiftKey);
    if (!isTerminator) {
      if (e.key !== 'Shift' && e.key !== 'CapsLock') tracker.reset();
      return;
    }
    if (tracker.size() === 0) return;
    const burst = tracker.finish(time);
    const terminator = e.key as 'Enter' | 'Tab';
    if (!burst.isScanner) return;

    if (isScanField(active)) {
      // The scan went into the field already; only fix the suffix and a symbology prefix.
      const cleaned = normalizeScannedCode(active.value);
      const needsFix = cleaned !== active.value;
      if (terminator === 'Tab' || needsFix) {
        e.preventDefault();
        e.stopPropagation();
        if (needsFix) setNativeInputValue(active, cleaned);
        submitScanField(active, opts.schedule);
      }
      report({ ...burst, terminator, routed: 'focused' });
      return;
    }
    if (isEditableElement(active)) {
      // A field the operator chose on purpose (qty, notes): leave it alone.
      report({ ...burst, terminator, routed: 'none' });
      return;
    }
    const target = findScanTarget(doc, lastUsed, opts.isVisible);
    if (!target || !burst.code) {
      report({ ...burst, terminator, routed: 'none' });
      return;
    }
    // Stop Enter from pressing a focused button (e.g. "Selesai") with the scanner's suffix.
    e.preventDefault();
    e.stopPropagation();
    target.focus();
    setNativeInputValue(target, burst.code);
    submitScanField(target, opts.schedule);
    report({ ...burst, terminator, routed: 'injected' });
  };

  // While a scan is being typed with nothing focused, a space must not press a button or scroll.
  const onKeyPress = (e: KeyboardEvent) => {
    if (e.key === ' ' && tracker.size() > 0 && !isEditableElement(doc.activeElement)) e.preventDefault();
  };

  doc.addEventListener('focusin', onFocusIn, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('keypress', onKeyPress, true);
  // A field focused before the mode was switched on still gets the keyboard hidden.
  if (isScanField(doc.activeElement)) onFocusIn({ target: doc.activeElement } as unknown as FocusEvent);

  return () => {
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('keypress', onKeyPress, true);
    for (const el of touched) if (el.getAttribute('inputmode') === 'none') el.removeAttribute('inputmode');
    touched.clear();
  };
}

/** Shows the on-screen keyboard for one scan field until it loses focus (manual typing). */
export function showKeyboardFor(el: HTMLInputElement) {
  el.dataset.wmsKeyboard = 'on';
  el.removeAttribute('inputmode');
  // Refocus so the browser re-reads inputmode and opens the keyboard.
  el.blur();
  el.focus();
  const restore = () => {
    delete el.dataset.wmsKeyboard;
    el.removeEventListener('blur', restore);
  };
  el.addEventListener('blur', restore);
}

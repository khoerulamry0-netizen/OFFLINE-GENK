// GRN letterhead (kop) shown on the printed GRN and the GRN Excel export.
// Stored per branch in the 'settings' collection, document 'grn_letterhead'.
// Kept free of React/Supabase imports so node tests can import inboundGrn.ts.

export const GRN_LETTERHEAD_DOC_ID = 'grn_letterhead';
export const GRN_LETTERHEAD_TYPE = 'GRN_LETTERHEAD';
export const GRN_LOGO_MAX_BYTES = 200_000;

export interface GrnLetterhead {
  /** Text next to the logo (top left). Empty hides it. */
  brandName: string;
  /** Main title line of the letterhead, e.g. the company name. */
  companyName: string;
  addressLine1: string;
  addressLine2: string;
  phone: string;
  email: string;
  showLogo: boolean;
  /** Custom logo as a data: URL. Empty uses the app logo. */
  logoDataUrl: string;
}

export const DEFAULT_GRN_LETTERHEAD: GrnLetterhead = {
  brandName: 'OFFLINE DIVISION',
  companyName: 'OFFLINE DIVISION',
  addressLine1: '',
  addressLine2: '',
  phone: '',
  email: '',
  showLogo: true,
  logoDataUrl: '',
};

const STORAGE_KEY = 'wms_grn_letterhead_cache';

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function normalizeGrnLetterhead(raw: unknown): GrnLetterhead {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_GRN_LETTERHEAD };
  const r = raw as Record<string, unknown>;
  const logo = typeof r.logoDataUrl === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(r.logoDataUrl) && r.logoDataUrl.length <= GRN_LOGO_MAX_BYTES * 1.4
    ? r.logoDataUrl
    : '';
  return {
    brandName: text(r.brandName, 60),
    companyName: text(r.companyName, 120),
    addressLine1: text(r.addressLine1, 200),
    addressLine2: text(r.addressLine2, 200),
    phone: text(r.phone, 80),
    email: text(r.email, 120),
    showLogo: r.showLogo !== false,
    logoDataUrl: logo,
  };
}

/** Non-empty text lines under the title, in print order. */
export function grnLetterheadDetailLines(l: GrnLetterhead): string[] {
  const contact = [l.phone ? `Telp : ${l.phone}` : '', l.email ? `Email : ${l.email}` : ''].filter(Boolean).join('   ');
  return [l.addressLine1, l.addressLine2, contact].filter(Boolean);
}

let current: GrnLetterhead = readCache();
const subscribers = new Set<(value: GrnLetterhead) => void>();

function readCache(): GrnLetterhead {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_GRN_LETTERHEAD };
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeGrnLetterhead(JSON.parse(raw)) : { ...DEFAULT_GRN_LETTERHEAD };
  } catch {
    return { ...DEFAULT_GRN_LETTERHEAD };
  }
}

export function getGrnLetterhead(): GrnLetterhead {
  return current;
}

export function setCurrentGrnLetterhead(value: GrnLetterhead): void {
  current = normalizeGrnLetterhead(value);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Storage full or blocked: the in-memory value still applies.
  }
  subscribers.forEach(fn => fn(current));
}

export function subscribeGrnLetterhead(fn: (value: GrnLetterhead) => void): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

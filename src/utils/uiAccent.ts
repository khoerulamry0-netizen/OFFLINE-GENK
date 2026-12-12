export type UiAccent = 'safety' | 'default' | 'blue' | 'green' | 'yellow' | 'pink' | 'orange' | 'purple' | 'black' | 'custom';

// OFFLINE DIVISION keys: a fresh key so every browser starts on the Industrial safety-orange accent.
export const UI_ACCENT_KEY = 'offline_wms_accent';
export const UI_CUSTOM_ACCENT_KEY = 'offline_wms_custom_accent';
export const DEFAULT_UI_ACCENT: UiAccent = 'safety';
export const DEFAULT_CUSTOM_ACCENT = '#f97316';

const accents: UiAccent[] = ['safety', 'default', 'blue', 'green', 'yellow', 'pink', 'orange', 'purple', 'black', 'custom'];

export function readUiAccent(): UiAccent {
  try {
    const value = localStorage.getItem(UI_ACCENT_KEY) as UiAccent | null;
    return value && accents.includes(value) ? value : DEFAULT_UI_ACCENT;
  } catch {
    return DEFAULT_UI_ACCENT;
  }
}

export function readCustomAccent(): string {
  try {
    const value = localStorage.getItem(UI_CUSTOM_ACCENT_KEY);
    return value && /^#[0-9a-f]{6}$/i.test(value) ? value : DEFAULT_CUSTOM_ACCENT;
  } catch {
    return DEFAULT_CUSTOM_ACCENT;
  }
}

export function applyUiAccent(accent: UiAccent, customColor = readCustomAccent()) {
  document.documentElement.dataset.accent = accent;
  if (accent === 'custom') document.documentElement.style.setProperty('--custom-accent', customColor);
  else document.documentElement.style.removeProperty('--custom-accent');
  try {
    localStorage.setItem(UI_ACCENT_KEY, accent);
    if (accent === 'custom') localStorage.setItem(UI_CUSTOM_ACCENT_KEY, customColor);
  } catch { /* Accent still works with storage disabled. */ }
}

export const stockMonitoringOnly = import.meta.env.PROD;

export const isOperatorCountTab = (tab: string) => tab === 'daily-cycle-count' || tab === 'so-scan' || tab === 'inventory';
export const isOperatorInboundTab = (tab: string) => tab === 'inbound' || tab === 'inventory';
// Viewer: read-only + Export Excel, limited to Dashboard, Stok, Riwayat Order (B2B/Online) and Katalog.
export const VIEWER_TABS = ['dashboard', 'inventory', 'b2b-history', 'online-history', 'catalog'] as const;
export const isViewerTab = (tab: string) => (VIEWER_TABS as readonly string[]).includes(tab);

const stockMonitoringTabs = new Set([
  'dashboard', 'inventory', 'bulk-transfer', 'daily-cycle-count', 'inbound', 'catalog', 'users', 'shipment', 'sla-dashboard', 'distributors', 'logistics', 'erp-integration', 'grn-letterhead', 'branch-transfer', 'stock-out', 'stock-accuracy', 'so-scan',
  'picker-hub', 'b2b-input', 'b2b-picking', 'b2b-packing', 'b2b-history', 'b2b-productivity',
  'online-input', 'online-picking', 'online-sorting', 'online-packing', 'online-history',
]);

export function isStockMonitoringTab(tab: string): boolean {
  return stockMonitoringTabs.has(tab);
}

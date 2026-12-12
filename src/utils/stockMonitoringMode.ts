export const stockMonitoringOnly = import.meta.env.PROD;

export const isOperatorCountTab = (tab: string) => tab === 'count-barang' || tab === 'daily-cycle-count' || tab === 'so-scan' || tab === 'inventory';
export const isOperatorInboundTab = (tab: string) => tab === 'inbound' || tab === 'inventory';

const stockMonitoringTabs = new Set([
  'dashboard', 'inventory', 'bulk-transfer', 'daily-cycle-count', 'count-barang', 'inbound', 'catalog', 'users', 'erp-integration', 'grn-letterhead', 'branch-transfer', 'stock-accuracy', 'so-scan',
  'picker-hub', 'b2b-input', 'b2b-picking', 'b2b-packing', 'b2b-history', 'b2b-productivity',
  'online-input', 'online-picking', 'online-sorting', 'online-packing', 'online-history',
]);

export function isStockMonitoringTab(tab: string): boolean {
  return stockMonitoringTabs.has(tab);
}

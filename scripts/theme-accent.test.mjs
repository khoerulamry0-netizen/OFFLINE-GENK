import { componentSource } from './component-source.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const css=readFileSync(new URL('../src/index.css',import.meta.url),'utf8');
const shell=readFileSync(new URL('../src/components/AppShell.tsx',import.meta.url),'utf8');
const outbound=componentSource('MabangWmsOutbound');

test('every accent overrides theme variables directly on the body',()=>{
 for(const accent of ['default','blue','green','yellow','pink','orange','purple','black','custom']){
  assert.match(css,new RegExp(`html\\[data-accent="${accent}"\\] body\\.theme-citrus\\{[^}]*--gpt-accent:`));
 }
});

test('accent-driven controls consume the selected CSS variable',()=>{
 assert.match(css,/\.blues-button-primary[^}]*background:var\(--gpt-accent\)/);
 assert.match(css,/\[class\*="text-blue-"\][^{]*\{color:var\(--gpt-accent\)!important;/);
 assert.match(shell,/setAccent\(option\.id\)/);
 assert.match(shell,/setAccent\('custom'\)/);
});

test('wrong-scan alert banners preserve high-contrast red styling across all outbound stages',()=>{
 const alertMatches = outbound.match(/wms-scan-error-alert/g) || [];
 assert.equal(alertMatches.length, 3, 'Picking, Sortir, and Packing error alerts must each use wms-scan-error-alert');
 assert.match(css,/\.wms-scan-error-alert\.wms-scan-error-alert\[class\]\s*\{[^}]*background-color:\s*#dc2626\s*!important;[^}]*background-image:\s*linear-gradient/s);
 assert.match(css,/\.wms-scan-error-alert\s+\.wms-scan-error-message\s*\{[^}]*color:\s*#ffffff\s*!important;/s);
});

test('OFFLINE DIVISION Industrial identity: safety-orange default accent, Barlow type, charcoal sidebar',()=>{
 const industrial=readFileSync(new URL('../src/styles/industrial.css',import.meta.url),'utf8');
 const accent=readFileSync(new URL('../src/utils/uiAccent.ts',import.meta.url),'utf8');
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const main=readFileSync(new URL('../src/main.tsx',import.meta.url),'utf8');
 assert.match(accent,/DEFAULT_UI_ACCENT: UiAccent = 'safety'/);
 assert.match(html,/getItem\('offline_wms_accent'\) \|\| 'safety'/);
 assert.match(main,/import '\.\/index\.css';\s*import '\.\/styles\/industrial\.css';/);
 assert.match(industrial,/family=Barlow/);
 assert.match(industrial,/\.blues-sidebar \{[^}]*background: var\(--ind-charcoal\) !important/);
 assert.doesNotMatch(css,/Public\+Sans/);
});

test('Viewer only sees Dashboard, Stok, Riwayat Order and Katalog, and may export the catalog',async()=>{
 const mode=readFileSync(new URL('../src/utils/stockMonitoringMode.ts',import.meta.url),'utf8');
 assert.match(mode,/VIEWER_TABS = \['dashboard', 'inventory', 'b2b-history', 'online-history', 'catalog'\] as const/);
 const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
 assert.match(app,/role === 'Viewer'\) \{\s*if \(!isViewerTab\(activeTab\)\)/);
 assert.match(shell,/currentUser\?\.role !== 'Viewer' \|\| isViewerTab\(item\.id\)/);
 const catalog=readFileSync(new URL('../src/components/ProductCatalog.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(catalog,/!isViewer && \(\s*<button\s*onClick=\{handleExportCatalog\}/);
});

test('Picker and Packer may open Stok (view only) without being bounced back',()=>{
 const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
 assert.match(app,/allowedPickerTabs = \[\s*'picker-hub',\s*'inventory'/);
 assert.match(app,/allowedPackerTabs = \[\.\.\.packerWorkTabs, 'inventory'\]/);
 assert.match(app,/fallbackPackerTab = packerWorkTabs\[0\]/);
});

test('DCC: in production Admin gets the full daily cycle count (schedule) with a switch to the operator workflow', () => {
 const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
 assert.match(app,/const showFullDcc = !stockMonitoringOnly \|\| \(isDccAdmin && dccView === 'schedule'\);/);
 assert.match(app,/\(!stockMonitoringOnly \|\| isDccAdmin\) && currentUser\?\.role !== 'Operator Opname'[^\n]*hasVisitedDcc/);
 assert.match(app,/!\(isDccAdmin && showFullDcc\) && activeTab === 'daily-cycle-count' && \(\s*<StockCountWorkflow/);
 assert.match(app,/'DCC Harian \(Jadwal\)'/);
});

import { useMemo } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, Boxes, ClipboardCheck, Layers3, PackageCheck, PackageSearch, ShieldAlert } from 'lucide-react';
import type { CatalogItem, DccLog, OutboundItem, PhysicalAuditItem, StockItem } from '../types';
import { formatNumber, isToday } from '../utils/calculations';
import { getDashboardView, getMonthlyTurnover } from '../utils/dashboardView';
import { useLanguage } from '../i18n/LanguageContext';
import './StockMonitoringDashboard.css';

type Props = {
  catalog: CatalogItem[];
  stock: StockItem[];
  orders: OutboundItem[];
  logs: DccLog[];
  audits: PhysicalAuditItem[];
  canManage: boolean;
  onNavigate: (tab: string) => void;
  onInventory: (focus: string) => void;
};

export default function StockMonitoringDashboard({catalog, stock, orders, logs, audits, canManage, onNavigate, onInventory}: Props) {
  const {language} = useLanguage();
  const en = language === 'en';
  const view = useMemo(() => getDashboardView(stock, orders, logs, language), [stock, orders, logs, language]);
  const turnover = useMemo(() => canManage ? getMonthlyTurnover(orders, catalog) : [], [canManage, orders, catalog]);
  const monthName = new Intl.DateTimeFormat(en ? 'en' : 'id-ID', {month: 'long', year: 'numeric', timeZone: 'UTC'});
  const rupiah = new Intl.NumberFormat('id-ID', {style: 'currency', currency: 'IDR', minimumFractionDigits: 0, maximumFractionDigits: 20});
  const pending = new Set(audits.filter(row => row.stockCount?.state === 'PENDING').map(row => row.stockCount!.sessionId)).size;
  const inbound = logs.reduce((sum, log) => log.type === 'INBOUND' && isToday(log.timestamp) ? sum + log.qty : sum, 0);
  const shortcuts = [
    {id:'inventory', label:en ? 'Inventory' : 'Stok', Icon:PackageSearch},
    ...(canManage ? [
      {id:'daily-cycle-count', label:'DCC & Stock Opname', Icon:ClipboardCheck},
      {id:'inbound', label:'Inbound Upload', Icon:ArrowDownToLine},
      {id:'orders', label:en ? 'Outbound Order' : 'Input Order Outbound', Icon:ArrowUpFromLine},
    ] : []),
  ];
  const metrics = [
    {label:en ? 'Physical stock' : 'Stok fisik', value:view.totals.physical, unit:'pcs', focus:'ALL', Icon:Boxes, tone:'blue'},
    {label:en ? 'SKUs with stock' : 'SKU dengan stok', value:view.stockedSkus, unit:'SKU', focus:'ALL', Icon:Layers3, tone:'violet'},
    {label:en ? 'Available' : 'Stok tersedia', value:view.totals.available, unit:'pcs', focus:'AVAILABLE', Icon:PackageCheck, tone:'green'},
    {label:en ? 'On hold' : 'Stok ditahan', value:view.totals.held, unit:'pcs', focus:'BLOCKED', Icon:ShieldAlert, tone:'amber'},
  ];

  return <div className="tks-stock-dashboard">
    <header className="tks-stock-hero">
      <div>
        <h1>{en ? 'Warehouse dashboard' : 'Dashboard Gudang'}</h1>
        <p>{en ? 'Stock, expiry dates, and daily warehouse activity' : 'Stok, kedaluwarsa, dan aktivitas gudang harian'}</p>
      </div>
      <span className="tks-stock-hero-icon" aria-hidden="true"><Boxes size={46} strokeWidth={1.3} /></span>
    </header>
    <div className="tks-stock-metrics">
      {metrics.map(({label,value,unit,focus,Icon,tone}) => <button key={label} data-tone={tone} type="button" onClick={() => onInventory(focus)}>
        <span className="tks-stock-metric-top"><Icon aria-hidden="true" size={19} /><ArrowRight aria-hidden="true" size={15} /></span><span>{label}</span><strong>{formatNumber(value)} <small>{unit}</small></strong>
      </button>)}
    </div>
    <nav className="tks-stock-links" aria-label={en ? 'Warehouse shortcuts' : 'Akses cepat gudang'}>
      {shortcuts.map(({id,label,Icon}) => <button key={id} type="button" onClick={() => id === 'inventory' ? onInventory('ALL') : onNavigate(id)}>
        <span className="tks-stock-link-icon"><Icon aria-hidden="true" size={20} /></span><span>{label}</span><ArrowRight aria-hidden="true" size={15} />
      </button>)}
    </nav>
    {canManage && <section className="tks-stock-panel">
      <h2>{en ? 'Estimated monthly turnover' : 'Estimasi Omzet per Bulan'} <small>WIB</small></h2>
      <p className="text-sm">{en ? 'Completed outbound × current catalog price' : 'Outbound selesai × harga jual katalog saat ini'}</p>
      <dl className="tks-stock-activity">
        {turnover.map(row => <div key={row.month}>
          <dt>{monthName.format(new Date(row.month + '-01T00:00:00Z'))}</dt>
          <dd className="text-right">
            {rupiah.format(row.amount)}
            {row.unpricedQty > 0 && <small className="block font-normal">{formatNumber(row.unpricedQty)} {en ? 'pcs without price' : 'pcs tanpa harga'}</small>}
          </dd>
        </div>)}
      </dl>
    </section>}
    <div className="tks-stock-panels">
      <section className="tks-stock-panel">
        <h2>{en ? 'Stock by expiry' : 'Stok menurut kedaluwarsa'}</h2>
        {view.expiry.map(row => <button key={row.focus} type="button" className="tks-stock-expiry" onClick={() => onInventory(row.focus)}>
          <span>{row.label}</span>
          <span className="tks-stock-track" aria-hidden="true"><i data-tone={row.tone} style={{width:Math.min(100, row.percent) + '%'}} /></span>
          <strong>{formatNumber(row.qty)} pcs</strong>
        </button>)}
      </section>
      <section className="tks-stock-panel">
        <h2>{en ? 'Today’s activity' : 'Aktivitas hari ini'} <small>WIB</small></h2>
        <dl className="tks-stock-activity">
          <div><dt><ArrowDownToLine aria-hidden="true" size={17} /> Inbound</dt><dd>{formatNumber(inbound)} pcs</dd></div>
          <div><dt><ArrowUpFromLine aria-hidden="true" size={17} /> Outbound</dt><dd>{formatNumber(view.today.outbound)} pcs</dd></div>
          {canManage && <div><dt><ClipboardCheck aria-hidden="true" size={17} />{en ? 'Counts awaiting review' : 'Sesi hitung menunggu review'}</dt><dd>{formatNumber(pending)}</dd></div>}
        </dl>
      </section>
    </div>
  </div>;
}

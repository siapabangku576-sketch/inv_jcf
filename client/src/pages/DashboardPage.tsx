import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Boxes,
  ChefHat,
  ClipboardList,
  Clock,
  Download,
  PackageCheck,
  Percent,
  PieChart,
  Printer,
  RefreshCw,
  ShieldAlert,
  Store,
  Target,
  TrendingDown,
  TrendingUp,
  Truck,
} from 'lucide-react';
import type {
  DashboardDailyPoint,
  DashboardSummary,
  OrderOperationalStatus,
} from '@shared/types.ts';
import { formatIdr, formatJakartaDate, formatJakartaDateTime, getJakartaDateParts } from '@shared/utils.ts';
import { apiRequest, ApiError, downloadDashboardPdf } from '../lib/api.ts';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  OrderStatusBadge,
  PaginationBar,
  ProgressBar,
  SearchInput,
  ShipmentStatusBadge,
  StockStatusBadge,
  useToast,
} from '../components/UiPrimitives.tsx';

/* Interactive SVG donut chart */
interface DonutSlice {
  key: string;
  label: string;
  value: number;
  color: string;
  onClick?: () => void;
}

function InteractiveDonutChart({
  slices,
  centerValue,
  centerLabel,
}: {
  slices: DonutSlice[];
  centerValue: number | string;
  centerLabel: string;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const total = slices.reduce((s, sl) => s + sl.value, 0);
  const radius = 58;
  const strokeWidth = 22;
  const circumference = 2 * Math.PI * radius;

  let cumulative = 0;
  const segments = slices
    .filter((s) => s.value > 0)
    .map((s) => {
      const fraction = total > 0 ? s.value / total : 0;
      const length = fraction * circumference;
      const offset = cumulative;
      cumulative += length;
      return { ...s, length, offset, pct: Math.round(fraction * 1000) / 10 };
    });

  const activeSlice = segments.find((s) => s.key === hovered);

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row">
      <div className="relative h-44 w-44 shrink-0">
        <svg viewBox="0 0 160 160" className="h-full w-full -rotate-90">
          <circle
            cx="80"
            cy="80"
            r={radius}
            fill="none"
            stroke="#F3EFE6"
            strokeWidth={strokeWidth}
          />
          {segments.map((seg) => {
            const isActive = hovered === seg.key;
            return (
              <circle
                key={seg.key}
                cx="80"
                cy="80"
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={isActive ? strokeWidth + 4 : strokeWidth}
                strokeDasharray={`${Math.max(seg.length - 1.5, 0.5)} ${circumference}`}
                strokeDashoffset={-seg.offset}
                strokeLinecap="butt"
                className="cursor-pointer transition-all duration-200"
                opacity={hovered && !isActive ? 0.45 : 1}
                onMouseEnter={() => setHovered(seg.key)}
                onMouseLeave={() => setHovered(null)}
                onClick={seg.onClick}
              />
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="font-mono text-2xl font-extrabold text-stone-900 tabular-nums">
            {activeSlice ? activeSlice.value : centerValue}
          </span>
          <span className="max-w-[92px] truncate text-[10px] font-bold uppercase tracking-wider text-stone-500">
            {activeSlice ? `${activeSlice.pct}%` : centerLabel}
          </span>
        </div>
      </div>

      <div className="w-full flex-1 space-y-1.5">
        {slices.map((s) => {
          const pct = total > 0 ? Math.round((s.value / total) * 100) : 0;
          const isActive = hovered === s.key;
          return (
            <button
              key={s.key}
              type="button"
              onMouseEnter={() => setHovered(s.key)}
              onMouseLeave={() => setHovered(null)}
              onClick={s.onClick}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                isActive ? 'bg-amber-50 ring-1 ring-amber-300' : 'hover:bg-[#FAF8F4]'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                <span className="truncate font-semibold text-stone-700">{s.label}</span>
              </span>
              <span className="shrink-0 font-mono font-bold text-stone-900 tabular-nums">
                {s.value}{' '}
                <span className="font-normal text-[10px] text-stone-400">({pct}%)</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* Multi-series trend bar chart (PO vs Produksi Bagus vs Reject) */
function DailyTrendChart({ data }: { data: DashboardDailyPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [visible, setVisible] = useState({
    ordered: true,
    good: true,
    reject: true,
  });

  const maxVal = Math.max(
    10,
    ...data.map((d) =>
      Math.max(
        visible.ordered ? d.ordered_qty : 0,
        visible.good ? d.good_qty : 0,
        visible.reject ? d.reject_qty : 0
      )
    )
  );
  // Nice rounded upper grid bound with headroom for numeric labels above bars
  const niceMax = Math.ceil(maxVal / 10) * 10;
  const gridSteps = [0, 0.25, 0.5, 0.75, 1];

  const chartW = 760;
  const chartH = 250;
  const padL = 42;
  const padR = 16;
  const padT = 26;
  const padB = 34;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const groupW = data.length > 0 ? plotW / data.length : plotW;

  const activeSeriesCount =
    (visible.ordered ? 1 : 0) +
    (visible.good ? 1 : 0) +
    (visible.reject ? 1 : 0);
  const barW = Math.max(8, Math.min(18, (groupW - 14) / Math.max(activeSeriesCount, 1)));

  const activeDay = hoveredIdx !== null ? data[hoveredIdx] : data[data.length - 1];
  const activeDayRejPct =
    activeDay && activeDay.good_qty + activeDay.reject_qty > 0
      ? Math.round((activeDay.reject_qty / (activeDay.good_qty + activeDay.reject_qty)) * 1000) / 10
      : 0;

  const toggleSeries = (k: keyof typeof visible) => {
    setVisible((prev) => ({ ...prev, [k]: !prev[k] }));
  };

  return (
    <div className="space-y-3">
      {/* Interactive Legend + Hovered Day Summary */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {[
            { k: 'ordered' as const, label: 'Pesanan (PO)', color: '#2563EB' },
            { k: 'good' as const, label: 'Produksi Bagus', color: '#059669' },
            { k: 'reject' as const, label: 'Reject QC', color: '#E11D48' },
          ].map((s) => (
            <button
              key={s.k}
              type="button"
              onClick={() => toggleSeries(s.k)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                visible[s.k]
                  ? 'border-[#E2DACB] bg-white text-stone-800 shadow-2xs'
                  : 'border-transparent bg-stone-100 text-stone-400 line-through'
              }`}
            >
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: s.color }} />
              {s.label}
            </button>
          ))}
        </div>

        {activeDay && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] px-3 py-1.5 text-[11px]">
            <span className="font-bold text-stone-900">{activeDay.label}:</span>
            <span className="font-mono font-bold text-blue-700">PO {activeDay.ordered_qty}</span>
            <span className="font-mono font-bold text-emerald-700">Produksi {activeDay.good_qty}</span>
            <span className="font-mono font-bold text-rose-700">
              Reject {activeDay.reject_qty} ({activeDayRejPct}%)
            </span>
          </div>
        )}
      </div>

      {/* Responsive SVG Canvas */}
      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${chartW} ${chartH}`} className="h-64 w-full min-w-[560px]">
          {/* Gridlines & Y labels */}
          {gridSteps.map((step) => {
            const val = Math.round(niceMax * step);
            const y = padT + plotH - step * plotH;
            return (
              <g key={step}>
                <line
                  x1={padL}
                  y1={y}
                  x2={chartW - padR}
                  y2={y}
                  stroke={step === 0 ? '#CBD5E1' : '#EFEAE0'}
                  strokeDasharray={step === 0 ? undefined : '3 3'}
                />
                <text
                  x={padL - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-stone-400 font-mono text-[10px]"
                >
                  {val}
                </text>
              </g>
            );
          })}

          {/* Grouped Bars per Day with Numeric Value Labels on Top */}
          {data.map((d, idx) => {
            const cx = padL + idx * groupW + groupW / 2;
            const isHover = hoveredIdx === idx;
            const bars: Array<{ key: string; val: number; color: string; textColor: string }> = [];
            if (visible.ordered) bars.push({ key: 'o', val: d.ordered_qty, color: '#2563EB', textColor: '#1D4ED8' });
            if (visible.good) bars.push({ key: 'g', val: d.good_qty, color: '#059669', textColor: '#047857' });
            if (visible.reject) bars.push({ key: 'r', val: d.reject_qty, color: '#E11D48', textColor: '#BE123C' });

            const gap = 3;
            const totalBarsW = bars.length * barW + Math.max(bars.length - 1, 0) * gap;
            const startX = cx - totalBarsW / 2;

            return (
              <g
                key={d.date}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                <rect
                  x={padL + idx * groupW + 2}
                  y={padT - 8}
                  width={Math.max(groupW - 4, 8)}
                  height={plotH + 8}
                  rx="6"
                  fill={isHover ? '#EFF6FF' : 'transparent'}
                  opacity={isHover ? 0.7 : 0}
                />
                {bars.map((b, bIdx) => {
                  const rawH = niceMax > 0 ? (b.val / niceMax) * plotH : 0;
                  const h = Math.max(rawH, b.val > 0 ? 4 : 0);
                  const x = startX + bIdx * (barW + gap);
                  const y = padT + plotH - h;
                  return (
                    <g key={b.key}>
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={h}
                        rx="3"
                        fill={b.color}
                        opacity={hoveredIdx !== null && !isHover ? 0.5 : 0.95}
                        className="transition-all duration-200"
                      />
                      {b.val > 0 && (
                        <text
                          x={x + barW / 2}
                          y={Math.max(y - 4, 11)}
                          textAnchor="middle"
                          fill={b.textColor}
                          className="font-mono text-[9.5px] font-extrabold"
                        >
                          {b.val}
                        </text>
                      )}
                    </g>
                  );
                })}
                {/* Show X label (every day if <=12, every 2nd if >12) */}
                {(data.length <= 12 || idx % 2 === 0 || idx === data.length - 1) && (
                  <text
                    x={cx}
                    y={chartH - 10}
                    textAnchor="middle"
                    className={`font-mono text-[10px] ${
                      isHover ? 'fill-slate-900 font-bold' : 'fill-stone-500'
                    }`}
                  >
                    {d.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function DashboardPage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const today = getJakartaDateParts().isoDate;
  const [dateFrom, setDateFrom] = useState(`${today.slice(0, 7)}-01`);
  const [dateTo, setDateTo] = useState(today);
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pagination for compact feed panels
  const [lowStockPage, setLowStockPage] = useState(1);
  const [shipPage, setShipPage] = useState(1);
  const [actPage, setActPage] = useState(1);
  const [lossFilter, setLossFilter] = useState<'all' | 'production' | 'raw_material' | 'branch_warehouse'>('all');
  const [lossSearch, setLossSearch] = useState('');
  const [lossPage, setLossPage] = useState(1);
  const PANEL_SIZE = 5;
  const LOSS_PAGE_SIZE = 6;

  const handleDownloadDashboardPdf = async () => {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      await downloadDashboardPdf(dateFrom, dateTo, 'A4_LANDSCAPE');
      pushToast({
        type: 'success',
        title: 'PDF Dashboard berhasil diunduh',
        description: `Periode ${formatJakartaDate(dateFrom)} – ${formatJakartaDate(dateTo)} (A4 Landscape)`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengunduh PDF Dashboard',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<DashboardSummary>(
        `/api/dashboard?dateFrom=${encodeURIComponent(dateFrom)}&dateTo=${encodeURIComponent(dateTo)}`
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat ringkasan');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtimeData(
    ['orders', 'production', 'inventory', 'shipments', 'outlets', 'products', 'raw_materials', 'outlet_inventory'],
    () => {
      void load();
    }
  );

  const lowStockList = data?.low_stock_items ?? [];
  const lowStockTotalPages = Math.max(Math.ceil(lowStockList.length / PANEL_SIZE), 1);
  const pagedLowStock = lowStockList.slice((lowStockPage - 1) * PANEL_SIZE, lowStockPage * PANEL_SIZE);

  const recentShips = data?.recent_shipments ?? [];
  const shipTotalPages = Math.max(Math.ceil(recentShips.length / PANEL_SIZE), 1);
  const pagedShips = recentShips.slice((shipPage - 1) * PANEL_SIZE, shipPage * PANEL_SIZE);

  const activityList = data?.recent_activity ?? [];
  const actTotalPages = Math.max(Math.ceil(activityList.length / PANEL_SIZE), 1);
  const pagedActivity = activityList.slice((actPage - 1) * PANEL_SIZE, actPage * PANEL_SIZE);

  const orderStatusColors: Record<OrderOperationalStatus, string> = {
    'Menunggu produksi': '#A8A29E',
    Produksi: '#0284C7',
    'Siap dikirim': '#D97706',
    Parsial: '#6366F1',
    Terkirim: '#10B981',
    Dibatalkan: '#F43F5E',
  };

  const orderDonutSlices: DonutSlice[] = data
    ? (Object.keys(orderStatusColors) as OrderOperationalStatus[]).map((st) => ({
        key: st,
        label: st,
        value: data.orders_by_status[st] ?? 0,
        color: orderStatusColors[st],
        onClick: () => navigate(`/orders?status=${encodeURIComponent(st)}`),
      }))
    : [];

  const totalOrdersCount = orderDonutSlices.reduce((s, x) => s + x.value, 0);

  const stockDonutSlices: DonutSlice[] = data
    ? [
        { key: 'AMAN', label: 'Stok Aman', value: data.healthy_stock_count ?? 0, color: '#10B981', onClick: () => navigate('/inventory') },
        { key: 'MENIPIS', label: 'Stok Menipis', value: data.low_stock_count, color: '#F59E0B', onClick: () => navigate('/inventory') },
        { key: 'HABIS', label: 'Stok Habis', value: data.out_of_stock_count, color: '#F43F5E', onClick: () => navigate('/inventory') },
      ]
    : [];

  const typeBadge: Record<string, { label: string; cls: string }> = {
    order: { label: 'PO', cls: 'bg-amber-100 text-amber-900' },
    production: { label: 'Produksi', cls: 'bg-sky-100 text-sky-900' },
    shipment: { label: 'Surat Jalan', cls: 'bg-emerald-100 text-emerald-900' },
    adjustment: { label: 'Adjustment', cls: 'bg-violet-100 text-violet-900' },
  };

  const maxProductStock = Math.max(
    20,
    ...(data?.product_stock_bars ?? []).map((p) => Math.max(p.on_hand, p.minimum_stock))
  );

  // Filtered Loss & Shrinkage Audit Events (Master & Supervisor only)
  const lossReport = data?.loss_report;
  const filteredLossEvents = (lossReport?.events ?? []).filter((ev) => {
    if (lossFilter === 'production' && ev.source !== 'production_reject') return false;
    if (
      lossFilter === 'raw_material' &&
      ev.source !== 'raw_material_so_loss' &&
      ev.source !== 'raw_material_waste'
    ) {
      return false;
    }
    if (
      lossFilter === 'branch_warehouse' &&
      ev.source !== 'branch_loss' &&
      ev.source !== 'branch_waste' &&
      ev.source !== 'warehouse_loss'
    ) {
      return false;
    }
    const q = lossSearch.trim().toLowerCase();
    if (
      q &&
      !`${ev.event_date} ${ev.source_label} ${ev.location} ${ev.ref_no} ${ev.item_name} ${ev.reason ?? ''} ${ev.pic_name}`
        .toLowerCase()
        .includes(q)
    ) {
      return false;
    }
    return true;
  });
  const lossTotalPages = Math.max(Math.ceil(filteredLossEvents.length / LOSS_PAGE_SIZE), 1);
  const pagedLossEvents = filteredLossEvents.slice(
    (lossPage - 1) * LOSS_PAGE_SIZE,
    lossPage * LOSS_PAGE_SIZE
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
            Dashboard & Grafik Operasional
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Visualisasi realtime pesanan cabang, produksi, pemenuhan stok, dan pengiriman.
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-xl border border-[#E2DACB] bg-white px-3 py-1.5 text-xs">
            <span className="font-semibold text-stone-500">Periode:</span>
            <input
              type="date"
              aria-label="Tanggal mulai"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="font-mono text-stone-800 outline-none"
            />
            <span className="text-stone-400">–</span>
            <input
              type="date"
              aria-label="Tanggal akhir"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="font-mono text-stone-800 outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            <Printer className="h-3.5 w-3.5" />
            Atur Kertas / Cetak
          </button>
          <button
            type="button"
            disabled={downloadingPdf}
            onClick={() => void handleDownloadDashboardPdf()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-3.5 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {downloadingPdf ? 'Menyusun PDF...' : 'Download PDF Dashboard'}
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Primary KPI Strip (5 Analytical Cards including Dedicated % Reject QC) */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            <Link
              to="/orders"
              className="group rounded-2xl border border-[#E8E2D6] bg-white p-5 transition hover:border-blue-400 hover:shadow-sm"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                  Total Pesanan (PO)
                </span>
                <div className="rounded-xl bg-blue-50 p-2 text-blue-700">
                  <ClipboardList className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <p className="font-mono text-3xl font-extrabold text-stone-900 tabular-nums">
                  {(data.orders_by_status['Terkirim'] ?? 0) + data.active_orders}
                </p>
                <span className="text-xs font-semibold text-stone-400">PO</span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1 text-[11px] font-bold">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-emerald-700">
                    Done: {data.orders_by_status['Terkirim'] ?? 0}
                  </span>
                  <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-amber-800">
                    Menunggu: {data.waiting_production}
                  </span>
                  <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-sky-700">
                    Proses: {data.in_production + data.ready_to_ship + data.partial_orders}
                  </span>
                </div>
                <ArrowRight className="h-3.5 w-3.5 text-stone-400 transition group-hover:translate-x-0.5" />
              </div>
            </Link>

            <Link
              to="/shipments"
              className="group rounded-2xl border border-[#E8E2D6] bg-white p-5 transition hover:border-emerald-400 hover:shadow-sm"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                  Siap Kirim &amp; SJ
                </span>
                <div className="rounded-xl bg-emerald-50 p-2 text-emerald-700">
                  <Truck className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2.5">
                <p className="font-mono text-3xl font-extrabold text-stone-900 tabular-nums">
                  {data.ready_to_ship}
                </p>
                <span className="text-xs font-semibold text-emerald-700">
                  {data.shipped_today} SJ hari ini
                </span>
              </div>
              <p className="mt-2 flex items-center justify-between text-xs text-stone-500">
                <span>{data.partial_orders} PO parsial</span>
                <ArrowRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" />
              </p>
            </Link>

            <Link
              to="/production?filter=good"
              className="group rounded-2xl border border-[#E8E2D6] bg-white p-5 transition hover:border-emerald-400 hover:shadow-sm"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                  Produksi Bagus
                </span>
                <div className="rounded-xl bg-emerald-50 p-2 text-emerald-700">
                  <ChefHat className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <p className="font-mono text-3xl font-extrabold text-emerald-700 tabular-nums">
                  {data.period_good_qty}
                </p>
                <span className="text-xs font-medium text-stone-500">unit</span>
              </div>
              <p className="mt-2 flex items-center justify-between text-xs text-stone-500">
                <span>Lihat khusus list produksi bagus</span>
                <ArrowRight className="h-3.5 w-3.5 text-stone-400 transition group-hover:translate-x-0.5" />
              </p>
            </Link>

            <Link
              to="/production?filter=reject"
              className={`group rounded-2xl border bg-white p-5 transition hover:shadow-sm ${
                data.reject_rate_pct > 5
                  ? 'border-rose-300 bg-rose-50/30 hover:border-rose-500'
                  : 'border-[#E8E2D6] hover:border-rose-400'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
                  Persentase Reject QC
                </span>
                <div className="rounded-xl bg-rose-50 p-2 text-rose-700">
                  <Percent className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <p className="font-mono text-3xl font-extrabold text-rose-700 tabular-nums">
                  {data.reject_rate_pct}%
                </p>
                <span className="text-xs font-semibold text-rose-600">
                  ({data.period_reject_qty} unit)
                </span>
              </div>
              <p className="mt-2 flex items-center justify-between text-xs text-stone-500">
                <span>
                  {data.reject_rate_pct <= 2
                    ? 'Kualitas QC sangat baik'
                    : data.reject_rate_pct <= 5
                      ? 'Dalam batas toleransi QC'
                      : 'Perlu evaluasi lini produksi'}
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-stone-400 transition group-hover:translate-x-0.5" />
              </p>
            </Link>

            <Link
              to="/inventory"
              className="group rounded-2xl border border-[#E8E2D6] bg-white p-5 transition hover:border-amber-400 hover:shadow-sm"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                  Batas Aman Stok
                </span>
                <div
                  className={`rounded-xl p-2 ${
                    data.out_of_stock_count > 0
                      ? 'bg-rose-50 text-rose-700'
                      : 'bg-amber-50 text-amber-700'
                  }`}
                >
                  <Boxes className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2.5">
                <p className="font-mono text-3xl font-extrabold text-stone-900 tabular-nums">
                  {data.healthy_stock_count ?? 0}
                  <span className="text-base font-semibold text-stone-400">
                    /{(data.healthy_stock_count ?? 0) + data.low_stock_count + data.out_of_stock_count}
                  </span>
                </p>
                <span className="text-xs font-semibold text-emerald-700">aman</span>
              </div>
              <p className="mt-2 flex items-center justify-between text-xs">
                <span>
                  <strong className="text-rose-700">{data.out_of_stock_count} habis</strong> ·{' '}
                  <strong className="text-amber-700">{data.low_stock_count} menipis</strong>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-stone-400 transition group-hover:translate-x-0.5" />
              </p>
            </Link>
          </div>

          {lossReport && (
            <div className="overflow-hidden rounded-xl border border-[#DDD4C7] bg-white">
              <div className="border-b border-[#2A211A] bg-[#1A1613] px-5 py-5 text-[#FAF7F2]">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#E6A493]">
                      Khusus Master &amp; Supervisor / Valuasi HPP Hari Kejadian
                    </p>
                    <h2 className="text-lg font-bold tracking-tight text-[#FAF7F2]">
                      Laporan Kerugian Total &amp; Audit Kehilangan / Reject
                    </h2>
                    <p className="max-w-2xl text-xs text-[#C8BEB3]">
                      Seluruh kerugian dari <strong className="text-[#FAF7F2]">Reject QC Produksi</strong>,{' '}
                      <strong className="text-[#FAF7F2]">Susut SO / Waste Bahan Baku</strong>, hingga{' '}
                      <strong className="text-[#FAF7F2]">Hilang / Rusak Cabang &amp; Gudang</strong> otomatis dihitung memakai{' '}
                      <strong className="text-[#E2C27A]">HPP tepat di hari kejadiannya</strong>.
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#9C3A1F]/70 bg-[#2A1914] px-5 py-3 text-right">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-[#E6A493]">
                      Total Kerugian Periode
                    </p>
                    <p className="mt-0.5 font-mono text-2xl font-bold text-[#FAF7F2] tabular-nums">
                      {formatIdr(lossReport.total_loss_idr)}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-[#E6A493]">
                      {lossReport.total_events} kejadian tercatat ({formatJakartaDate(data.period_start)} s/d {formatJakartaDate(data.period_end)})
                    </p>
                  </div>
                </div>

                {/* 3 Breakdown Loss Categories */}
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-white/10 bg-white/[0.06] px-4 py-3">
                    <div className="flex items-center justify-between text-[11px] text-zinc-300">
                      <span className="font-bold">Reject QC Produksi</span>
                      <span className="rounded bg-rose-500/25 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-200">
                        {lossReport.production_reject_count} kasus
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-base font-extrabold text-[#F4C954] tabular-nums">
                      {formatIdr(lossReport.production_reject_loss_idr)}
                    </p>
                    <p className="text-[10px] text-zinc-400">Bahan baku FIFO terbuang pada kue reject</p>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.06] px-4 py-3">
                    <div className="flex items-center justify-between text-[11px] text-zinc-300">
                      <span className="font-bold">Susut SO &amp; Waste Bahan</span>
                      <span className="rounded bg-amber-500/25 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                        {lossReport.raw_material_loss_count} kasus
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-base font-extrabold text-[#F4C954] tabular-nums">
                      {formatIdr(lossReport.raw_material_loss_idr)}
                    </p>
                    <p className="text-[10px] text-zinc-400">Selisih kurang SO &amp; bahan rusak/expired</p>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.06] px-4 py-3">
                    <div className="flex items-center justify-between text-[11px] text-zinc-300">
                      <span className="font-bold">Hilang / Rusak Cabang &amp; Gudang</span>
                      <span className="rounded bg-rose-500/25 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-200">
                        {lossReport.branch_and_warehouse_loss_count} kasus
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-base font-extrabold text-[#F4C954] tabular-nums">
                      {formatIdr(lossReport.branch_and_warehouse_loss_idr)}
                    </p>
                    <p className="text-[10px] text-zinc-400">Kue hilang/rusak dinilai HPP hari kejadian</p>
                  </div>
                </div>
              </div>

              {/* Filter Tabs & SearchInput */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFECE4] bg-[#FAF9F5] px-5 py-3">
                <div className="inline-flex flex-wrap rounded-xl border border-[#E5E0D5] bg-white p-1 text-[11px] font-bold">
                  {[
                    { id: 'all' as const, label: `Semua (${lossReport.total_events})` },
                    { id: 'production' as const, label: `Reject Produksi (${lossReport.production_reject_count})` },
                    { id: 'raw_material' as const, label: `Bahan Baku (${lossReport.raw_material_loss_count})` },
                    { id: 'branch_warehouse' as const, label: `Cabang & Gudang (${lossReport.branch_and_warehouse_loss_count})` },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setLossFilter(f.id);
                        setLossPage(1);
                      }}
                      className={`rounded-lg px-3 py-1.5 transition ${
                        lossFilter === f.id
                          ? 'bg-[#141619] text-[#F4C954]'
                          : 'text-zinc-600 hover:bg-[#FAF9F5]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <SearchInput
                  value={lossSearch}
                  onChange={(v) => {
                    setLossSearch(v);
                    setLossPage(1);
                  }}
                  placeholder="Cari tanggal, cabang, barang, ref, alasan, PIC..."
                  className="w-full sm:w-80"
                  resultCount={filteredLossEvents.length}
                />
              </div>

              {pagedLossEvents.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-zinc-500">
                  <TrendingDown className="mx-auto mb-2 h-6 w-6 text-emerald-500" />
                  Tidak ada catatan kerugian atau kehilangan pada periode &amp; filter ini.
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFECE4] bg-[#FAF9F5] text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                        <tr>
                          <th className="px-4 py-3">Kapan Kejadian</th>
                          <th className="px-4 py-3">Kategori &amp; Lokasi</th>
                          <th className="px-4 py-3">Barang / Bahan &amp; Ref</th>
                          <th className="px-4 py-3 text-right">Qty</th>
                          <th className="px-4 py-3 text-right">HPP Hari Itu</th>
                          <th className="px-4 py-3 text-right">Total Kerugian (Rp)</th>
                          <th className="px-4 py-3">Alasan &amp; PIC</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F1EEE7]">
                        {pagedLossEvents.map((ev) => {
                          const badgeCls =
                            ev.source === 'production_reject'
                              ? 'border-rose-200 bg-rose-50 text-rose-700'
                              : ev.source === 'raw_material_so_loss' || ev.source === 'raw_material_waste'
                                ? 'border-amber-300 bg-amber-50 text-amber-800'
                                : 'border-red-200 bg-red-50 text-red-700';
                          return (
                            <tr key={ev.id} className="hover:bg-rose-50/25">
                              <td className="whitespace-nowrap px-4 py-3">
                                <p className="font-mono font-extrabold text-[#141619]">
                                  {formatJakartaDate(ev.event_date)}
                                </p>
                                <p className="font-mono text-[10px] font-semibold text-zinc-500">
                                  {ev.event_time_wib}
                                </p>
                              </td>
                              <td className="px-4 py-3">
                                <span
                                  className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeCls}`}
                                >
                                  {ev.source_label}
                                </span>
                                <p className="mt-1 text-[11px] font-semibold text-zinc-600">
                                  {ev.location}
                                </p>
                              </td>
                              <td className="px-4 py-3">
                                <p className="font-bold text-[#141619]">{ev.item_name}</p>
                                <p className="font-mono text-[10px] text-[#A6740A]">{ev.ref_no}</p>
                              </td>
                              <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-extrabold text-rose-700 tabular-nums">
                                -{ev.qty_lost.toLocaleString('id-ID')} {ev.unit}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums">
                                <p className="font-bold text-[#141619]">
                                  {formatIdr(ev.hpp_unit_on_date_idr)}
                                  <span className="text-[10px] font-normal text-zinc-400">/{ev.unit}</span>
                                </p>
                                <p className="text-[10px] text-zinc-400">{ev.hpp_basis}</p>
                              </td>
                              <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-sm font-extrabold text-rose-700 tabular-nums">
                                {formatIdr(ev.loss_value_idr)}
                              </td>
                              <td className="max-w-xs px-4 py-3">
                                <p className="text-zinc-700">{ev.reason || '-'}</p>
                                <p className="mt-0.5 text-[10px] font-semibold text-zinc-400">
                                  PIC: {ev.pic_name}
                                </p>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    page={lossPage}
                    totalPages={lossTotalPages}
                    total={filteredLossEvents.length}
                    pageSize={LOSS_PAGE_SIZE}
                    onPageChange={setLossPage}
                  />
                </>
              )}
            </div>
          )}

          {/* PLAN PRODUKSI BERDASARKAN PO & ANTREAN PO SIAP DIKIRIM (Fokus Operasional Admin/Pusat) */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* Production Plan by PO */}
            <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white xl:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFEAE0] px-5 py-4">
                <div className="flex items-center gap-2">
                  <div className="rounded-lg bg-blue-50 p-1.5 text-blue-700">
                    <Target className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-stone-900">
                      Plan Produksi Berdasarkan PO &amp; % Pencapaian
                    </h2>
                    <p className="text-[11px] text-stone-500">
                      Target produksi aktif dari seluruh PO cabang yang belum selesai dikirim.
                    </p>
                  </div>
                </div>
                <Link
                  to="/production"
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
                >
                  Input Produksi →
                </Link>
              </div>
              {(data.production_plan ?? []).length === 0 ? (
                <div className="flex items-center gap-2 px-5 py-8 text-xs text-emerald-700">
                  <PackageCheck className="h-4 w-4" /> Semua kebutuhan PO cabang saat ini sudah terpenuhi 100%.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-[10px] font-bold uppercase tracking-wider text-stone-500">
                      <tr>
                        <th className="px-4 py-2.5">SKU &amp; Produk</th>
                        <th className="px-3 py-2.5 text-right">Jml PO</th>
                        <th className="px-3 py-2.5 text-right">Target PO</th>
                        <th className="px-3 py-2.5 text-right">Tercapai</th>
                        <th className="px-3 py-2.5 text-right">Sisa Prod</th>
                        <th className="px-4 py-2.5 w-36">% Tercapai</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3EFE6]">
                      {(data.production_plan ?? []).map((plan) => (
                        <tr key={plan.product_id} className="hover:bg-blue-50/20">
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              {plan.image_url ? (
                                <img
                                  src={plan.image_url}
                                  alt={plan.product_name}
                                  className="h-7 w-7 rounded-lg border border-slate-200 object-cover"
                                />
                              ) : null}
                              <div className="min-w-0">
                                <p className="truncate font-bold text-stone-900">{plan.product_name}</p>
                                <p className="font-mono text-[10px] text-stone-400">
                                  {plan.sku ?? '-'} · Satuan: {plan.base_unit}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold text-stone-600">
                            {plan.po_count}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-stone-900">
                            {plan.ordered_qty}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700">
                            {plan.achieved_qty}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-extrabold text-amber-700">
                            {plan.remaining_qty}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              <ProgressBar
                                value={plan.achievement_pct}
                                max={100}
                                colorClass={
                                  plan.achievement_pct >= 100
                                    ? 'bg-emerald-500'
                                    : plan.achievement_pct >= 60
                                      ? 'bg-blue-500'
                                      : 'bg-amber-500'
                                }
                              />
                              <span className="w-10 text-right font-mono text-[11px] font-bold text-stone-800">
                                {plan.achievement_pct}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Ready to Ship / Partial PO Queue */}
            <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white xl:col-span-5">
              <div className="flex items-center justify-between border-b border-[#EFEAE0] px-5 py-4">
                <div className="flex items-center gap-2">
                  <div className="rounded-lg bg-emerald-50 p-1.5 text-emerald-700">
                    <Truck className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-stone-900">
                      Antrean PO Siap Dikirim ({(data.ready_to_ship_orders ?? []).length})
                    </h2>
                    <p className="text-[11px] text-stone-500">
                      PO dengan stok sudah teralokasi &amp; menunggu Surat Jalan.
                    </p>
                  </div>
                </div>
                <Link to="/shipments" className="text-xs font-semibold text-blue-700 hover:underline">
                  Buat SJ →
                </Link>
              </div>
              {(data.ready_to_ship_orders ?? []).length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-stone-500">
                  Tidak ada antrean PO yang menunggu pengiriman saat ini.
                </div>
              ) : (
                <div className="divide-y divide-[#F3EFE6]">
                  {(data.ready_to_ship_orders ?? []).slice(0, 6).map((po) => (
                    <div key={po.id} className="flex items-center justify-between gap-3 px-5 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-extrabold text-stone-900">
                            {po.order_no}
                          </span>
                          <OrderStatusBadge status={po.status} />
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-stone-500">
                          <span className="font-mono font-bold text-stone-700">{po.outlet_code}</span> ·{' '}
                          {po.outlet_name}
                          {po.requested_delivery_date
                            ? ` · Target ${formatJakartaDate(po.requested_delivery_date)}`
                            : ''}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono text-sm font-extrabold text-emerald-700 tabular-nums">
                          {po.total_remaining_ship}{' '}
                          <span className="text-[10px] font-normal text-stone-400">siap</span>
                        </p>
                        <p className="font-mono text-[10px] text-stone-400">
                          {po.total_shipped_qty}/{po.total_ordered_qty} terkirim
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* CHART ROW 1: Daily Operational Trend Chart (PO vs Produksi vs Reject with Bar Numbers) */}
          <div className="rounded-2xl border border-[#E8E2D6] bg-white p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="rounded-lg bg-blue-50 p-1.5 text-blue-700">
                  <TrendingUp className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-stone-900">
                    Grafik Tren Operasional Harian (PO vs Produksi vs Reject)
                  </h2>
                  <p className="text-[11px] text-stone-500">
                    Angka unit tampil langsung di atas setiap batang agar pemenuhan PO &amp; tingkat reject mudah dibaca.
                  </p>
                </div>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800">
                Analisa Reject Periode: <span className="font-mono">{data.reject_rate_pct}%</span> ({data.period_reject_qty} unit)
              </div>
            </div>
            <DailyTrendChart data={data.daily_trend ?? []} />
          </div>

          {/* CHART ROW 2: Two Interactive Donut Charts (Order Status + Stock Health) */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#E8E2D6] bg-white p-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <PieChart className="h-4 w-4 text-amber-700" />
                  <h2 className="text-sm font-bold text-stone-900">
                    Grafik Distribusi Status Pesanan Cabang
                  </h2>
                </div>
                <Link to="/orders" className="text-xs font-semibold text-amber-700 hover:underline">
                  Kelola PO →
                </Link>
              </div>
              <InteractiveDonutChart
                slices={orderDonutSlices}
                centerValue={totalOrdersCount}
                centerLabel="Total PO"
              />
            </div>

            <div className="rounded-2xl border border-[#E8E2D6] bg-white p-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Store className="h-4 w-4 text-emerald-700" />
                  <h2 className="text-sm font-bold text-stone-900">
                    Grafik Pemenuhan Pesanan per Outlet
                  </h2>
                </div>
                <Link to="/reports" className="text-xs font-semibold text-amber-700 hover:underline">
                  Detail Laporan →
                </Link>
              </div>
              {(data.outlet_bars ?? []).length === 0 ? (
                <div className="py-12 text-center text-xs text-stone-500">
                  Belum ada pesanan outlet pada periode ini.
                </div>
              ) : (
                <div className="space-y-3.5">
                  {(data.outlet_bars ?? []).map((ob) => {
                    const allocPct =
                      ob.ordered_qty > 0
                        ? Math.min(Math.round((ob.allocated_qty / ob.ordered_qty) * 100), 100)
                        : 0;
                    const shipPct = Math.min(ob.fulfillment_pct, 100);
                    return (
                      <div key={ob.outlet_code} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                              {ob.outlet_code}
                            </span>
                            <span className="truncate font-semibold text-stone-800">
                              {ob.outlet_name}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-[11px] text-stone-600 tabular-nums">
                            <strong className="text-emerald-700">{ob.shipped_qty}</strong> /{' '}
                            <span className="text-sky-700">{ob.allocated_qty} siap</span> /{' '}
                            <strong>{ob.ordered_qty}</strong> ({ob.fulfillment_pct}%)
                          </span>
                        </div>
                        <div className="relative h-3 w-full overflow-hidden rounded-full bg-stone-100">
                          <div
                            className="absolute inset-y-0 left-0 rounded-full bg-sky-300/80 transition-all duration-300"
                            style={{ width: `${allocPct}%` }}
                            title={`Siap/Teralokasi: ${ob.allocated_qty}`}
                          />
                          <div
                            className="absolute inset-y-0 left-0 rounded-full bg-emerald-500 transition-all duration-300"
                            style={{ width: `${shipPct}%` }}
                            title={`Terkirim: ${ob.shipped_qty}`}
                          />
                        </div>
                      </div>
                    );
                  })}
                  <div className="flex flex-wrap gap-3 pt-1 text-[10px] font-semibold text-stone-500">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-emerald-500" /> Sudah Terkirim
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-sky-300" /> Sudah Dialokasikan (Produksi/Stok)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-2 w-2 rounded-full bg-stone-200" /> Sisa Belum Terpenuhi
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* CHART ROW 3: Stock Health Donut + Per-Product Stock Composition Bar Chart */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="rounded-2xl border border-[#E8E2D6] bg-white p-5 lg:col-span-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Boxes className="h-4 w-4 text-amber-700" />
                  <h2 className="text-sm font-bold text-stone-900">Komposisi Kesehatan Stok</h2>
                </div>
                <Link to="/inventory" className="text-xs font-semibold text-amber-700 hover:underline">
                  Buka Inventory →
                </Link>
              </div>
              <InteractiveDonutChart
                slices={stockDonutSlices}
                centerValue={(data.healthy_stock_count ?? 0) + data.low_stock_count + data.out_of_stock_count}
                centerLabel="Produk Aktif"
              />
            </div>

            <div className="rounded-2xl border border-[#E8E2D6] bg-white p-5 lg:col-span-7">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-sky-700" />
                  <h2 className="text-sm font-bold text-stone-900">
                    Grafik Stok Bebas vs Teralokasi PO per Produk
                  </h2>
                </div>
                <div className="flex items-center gap-2.5 text-[10px] font-bold text-stone-500">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-sm bg-emerald-500" /> Bebas (Bisa Penuhi PO)
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-sm bg-sky-500" /> Teralokasi
                  </span>
                </div>
              </div>
              <div className="space-y-2.5">
                {(data.product_stock_bars ?? []).map((p) => {
                  const freeW = Math.round((p.free_stock / maxProductStock) * 100);
                  const allocW = Math.round((p.allocated_unshipped / maxProductStock) * 100);
                  const minPos = Math.min(Math.round((p.minimum_stock / maxProductStock) * 100), 98);
                  return (
                    <div key={p.product_id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-semibold text-stone-800">{p.product_name}</span>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-[11px] text-stone-600 tabular-nums">
                            <strong className="text-emerald-700">{p.free_stock}</strong> bebas ·{' '}
                            <span className="text-sky-700">{p.allocated_unshipped}</span> alok ·{' '}
                            <strong className="text-stone-900">{p.on_hand}</strong> {p.base_unit}
                          </span>
                          <StockStatusBadge status={p.status} />
                        </div>
                      </div>
                      <div className="relative flex h-2.5 w-full overflow-hidden rounded-full bg-stone-100">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-300"
                          style={{ width: `${freeW}%` }}
                        />
                        <div
                          className="h-full bg-sky-500 transition-all duration-300"
                          style={{ width: `${allocW}%` }}
                        />
                        {p.minimum_stock > 0 && (
                          <div
                            className="absolute inset-y-0 w-0.5 bg-rose-500"
                            style={{ left: `${minPos}%` }}
                            title={`Batas stok minimum: ${p.minimum_stock}`}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Live Cross-User Input Feed (Paginated!) */}
          <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
            <div className="flex items-center justify-between border-b border-[#EFEAE0] px-5 py-4">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-emerald-600" />
                <h2 className="text-sm font-bold text-stone-900">
                  Log Inputan Terbaru Lintas Akun (Realtime)
                </h2>
              </div>
              <Link to="/reports" className="text-xs font-semibold text-amber-700 hover:underline">
                Buka Laporan Lengkap →
              </Link>
            </div>
            {activityList.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-stone-500">
                Belum ada aktivitas inputan tercatat.
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold uppercase tracking-wider text-stone-500">
                      <tr>
                        <th className="px-4 py-2.5">Modul</th>
                        <th className="px-4 py-2.5">Referensi</th>
                        <th className="px-4 py-2.5">Ringkasan Inputan</th>
                        <th className="px-4 py-2.5">Diinput Oleh</th>
                        <th className="px-4 py-2.5 text-right">Waktu (WIB)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3EFE6]">
                      {pagedActivity.map((act) => {
                        const badge = typeBadge[act.type] ?? { label: act.type, cls: 'bg-stone-100 text-stone-700' };
                        return (
                          <tr key={act.id} className="hover:bg-amber-50/20">
                            <td className="px-4 py-3">
                              <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${badge.cls}`}>
                                {badge.label}
                              </span>
                            </td>
                            <td className="px-4 py-3 font-mono font-bold text-stone-900">{act.ref_no}</td>
                            <td className="px-4 py-3 text-stone-700">{act.summary}</td>
                            <td className="px-4 py-3">
                              <AuthorBadge name={act.actor_name} role={act.actor_role} />
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-[11px] text-stone-500 whitespace-nowrap">
                              {formatJakartaDateTime(act.created_at)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <PaginationBar
                  page={actPage}
                  totalPages={actTotalPages}
                  total={activityList.length}
                  pageSize={PANEL_SIZE}
                  onPageChange={setActPage}
                />
              </>
            )}
          </div>

          {/* Two-column Compact Operational Alerts */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
              <div className="flex items-center justify-between border-b border-[#EFEAE0] px-5 py-4">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  <h2 className="text-sm font-bold text-stone-900">
                    Peringatan Barang Di Bawah Batas Aman ({lowStockList.length})
                  </h2>
                </div>
                <Link to="/inventory" className="text-xs font-semibold text-amber-700 hover:underline">
                  Buka Inventory →
                </Link>
              </div>
              {lowStockList.length === 0 ? (
                <div className="flex items-center gap-2 px-5 py-10 text-sm text-emerald-700">
                  <PackageCheck className="h-5 w-5" /> Semua produk aktif berada di atas batas aman stok.
                </div>
              ) : (
                <>
                  <div className="divide-y divide-[#F3EFE6]">
                    {pagedLowStock.map((item) => (
                      <div key={item.product_id} className="flex items-center justify-between px-5 py-3.5">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-stone-900">
                            {item.product_name}
                          </p>
                          <p className="text-xs text-stone-500">
                            Batas Aman: <span className="font-mono font-semibold text-stone-700">{item.minimum_stock}</span> {item.base_unit} ·
                            Bebas: <span className="font-mono">{item.free_stock}</span>
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono text-base font-bold text-stone-900 tabular-nums">
                            {item.on_hand} {item.base_unit}
                          </span>
                          <StockStatusBadge status={item.status} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <PaginationBar
                    page={lowStockPage}
                    totalPages={lowStockTotalPages}
                    total={lowStockList.length}
                    pageSize={PANEL_SIZE}
                    onPageChange={setLowStockPage}
                  />
                </>
              )}
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
              <div className="flex items-center justify-between border-b border-[#EFEAE0] px-5 py-4">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-stone-500" />
                  <h2 className="text-sm font-bold text-stone-900">
                    Surat Jalan Terbaru ({recentShips.length})
                  </h2>
                </div>
                <Link to="/shipments" className="text-xs font-semibold text-amber-700 hover:underline">
                  Semua SJ →
                </Link>
              </div>
              {recentShips.length === 0 ? (
                <div className="px-5 py-10 text-center text-sm text-stone-500">
                  Belum ada surat jalan tercatat.
                </div>
              ) : (
                <>
                  <div className="divide-y divide-[#F3EFE6]">
                    {pagedShips.map((sj) => (
                      <div key={sj.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                        <div className="min-w-0">
                          <p className="font-mono text-sm font-bold text-stone-900">
                            {sj.shipment_no}
                          </p>
                          <p className="truncate text-xs text-stone-500">
                            {sj.outlet_code} · {sj.outlet_name} · {formatJakartaDate(sj.shipment_date)}
                          </p>
                          <p className="text-[10px] text-stone-400">
                            Diinput: {sj.created_by_name}
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-mono text-xs font-semibold text-stone-600 tabular-nums">
                            {sj.items.reduce((s, i) => s + i.qty, 0)} item
                          </span>
                          <ShipmentStatusBadge status={sj.status} />
                        </div>
                      </div>
                    ))}
                  </div>
                  <PaginationBar
                    page={shipPage}
                    totalPages={shipTotalPages}
                    total={recentShips.length}
                    pageSize={PANEL_SIZE}
                    onPageChange={setShipPage}
                  />
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  Clock,
  Database,
  Download,
  FileSpreadsheet,
  History,
  Printer,
  Search,
  ShieldCheck,
  Square,
} from 'lucide-react';
import {
  DATABASE_EXPORT_CATALOG,
  ROLE_LABELS,
  type DatabaseExportDataset,
  type MasterInputFeedRow,
  type MasterOutletSummaryRow,
  type MasterUserActivityRow,
  type OrderWithProgress,
  type OutletBranchSummary,
  type ReportDownloadHistoryItem,
  type Shipment,
  type UserDirectoryItem,
} from '@shared/types.ts';
import { formatJakartaDate, formatJakartaDateTime, getJakartaDateParts } from '@shared/utils.ts';
import {
  apiRequest,
  ApiError,
  downloadCsvReport,
  downloadDatabaseReportBundle,
  type ExportableReportType,
} from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  OrderStatusBadge,
  PaginationBar,
  ProgressBar,
  ShipmentStatusBadge,
  StockStatusBadge,
  UserAvatar,
  useToast,
} from '../components/UiPrimitives.tsx';

type ReportTab = ExportableReportType;

interface ReportPayload {
  type: ReportTab;
  date_from: string;
  date_to: string;
  totals: Record<string, number>;
  rows: Array<Record<string, unknown>>;
}

export function ReportsPage() {
  const { user, can, settings } = useAuth();
  const { pushToast } = useToast();
  const isMaster = can('master:full_reports');
  const canDatabaseExport = can('reports:database_export');

  const today = getJakartaDateParts().isoDate;
  const [tab, setTab] = useState<ReportTab>(isMaster ? 'master_executive' : 'orders');
  const [dateFrom, setDateFrom] = useState(`${today.slice(0, 7)}-01`);
  const [dateTo, setDateTo] = useState(today);
  const [search, setSearch] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);

  const [report, setReport] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Master & Supervisor Multi-Dataset Database Export Modal + Download History
  const [dbExportOpen, setDbExportOpen] = useState(false);
  const [selectedDatasets, setSelectedDatasets] = useState<DatabaseExportDataset[]>(
    DATABASE_EXPORT_CATALOG.map((c) => c.id)
  );
  const [exportFormat, setExportFormat] = useState<'excel' | 'csv'>('excel');
  const [exportTitle, setExportTitle] = useState('');
  const [exportingDb, setExportingDb] = useState(false);
  const [downloadHistory, setDownloadHistory] = useState<ReportDownloadHistoryItem[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Pagination for every report table!
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        type: tab,
        dateFrom,
        dateTo,
        ...(createdByFilter ? { createdBy: createdByFilter } : {}),
      });
      const res = await apiRequest<ReportPayload>(`/api/reports?${qs.toString()}`);
      setReport(res);
    } finally {
      setLoading(false);
    }
  }, [tab, dateFrom, dateTo, createdByFilter]);

  useEffect(() => {
    apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory')
      .then((r) => setUsersDir(r.data))
      .catch(() => { });
  }, []);

  const loadHistory = useCallback(async () => {
    if (!canDatabaseExport) return;
    try {
      const res = await apiRequest<{ data: ReportDownloadHistoryItem[] }>(
        '/api/reports/download-history'
      );
      setDownloadHistory(res.data);
    } catch {
      // ignore if forbidden
    }
  }, [canDatabaseExport]);

  useEffect(() => {
    void load();
    void loadHistory();
  }, [load, loadHistory]);

  const toggleDataset = (id: DatabaseExportDataset) => {
    setSelectedDatasets((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleDatabaseExport = async () => {
    if (selectedDatasets.length === 0) {
      pushToast({ type: 'error', title: 'Pilih minimal 1 tabel laporan untuk diunduh' });
      return;
    }
    setExportingDb(true);
    try {
      await downloadDatabaseReportBundle({
        datasets: selectedDatasets,
        dateFrom,
        dateTo,
        format: exportFormat,
        reportTitle: exportTitle.trim() || undefined,
      });
      pushToast({
        type: 'success',
        title: `Laporan Database (${selectedDatasets.length} tabel) berhasil diunduh`,
        description: `PIC: ${user?.full_name} · Format ${exportFormat === 'excel' ? 'Excel Multi-Sheet (.xls)' : 'CSV Bundle'}`,
      });
      setDbExportOpen(false);
      void loadHistory();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengunduh laporan database',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setExportingDb(false);
    }
  };

  useRealtimeData(['orders', 'production', 'inventory', 'shipments', 'users', 'outlet_inventory'], () => {
    void load();
  });

  const handleExportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await downloadCsvReport(tab, dateFrom, dateTo, createdByFilter || undefined);
      pushToast({
        type: 'success',
        title: 'CSV berhasil diunduh',
        description: 'UTF-8 BOM aktif dan formula injection telah dinetralkan.',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengekspor CSV',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setExporting(false);
    }
  };

  const tabs: Array<{ id: ReportTab; label: string; masterOnly?: boolean }> = [
    ...(isMaster
      ? [
        { id: 'master_executive' as const, label: 'Eksekutif Master', masterOnly: true },
        { id: 'master_branches' as const, label: 'Laporan Semua Daerah / Toko', masterOnly: true },
        { id: 'master_users' as const, label: 'Kinerja Per Akun', masterOnly: true },
        { id: 'master_feed' as const, label: 'Semua Inputan User', masterOnly: true },
      ]
      : []),
    { id: 'orders', label: 'Rekap Pesanan (PO)' },
    { id: 'production', label: 'Produksi & Reject' },
    { id: 'inventory', label: 'Mutasi & Saldo Stok' },
    { id: 'shipments', label: 'Rekap Pengiriman (SJ)' },
  ];

  // Filter rows locally by search query, then paginate cleanly
  const filteredRows = useMemo(() => {
    const raw = report?.rows ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter((row) => JSON.stringify(row).toLowerCase().includes(q));
  }, [report?.rows, search]);

  const totalRows = filteredRows.length;
  const totalPages = Math.max(Math.ceil(totalRows / pageSize), 1);
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredRows, safePage, pageSize]
  );

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
              {isMaster ? 'Laporan Lengkap Master & Operasional' : 'Laporan Operasional'}
            </h1>
            {isMaster && (
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-0.5 text-xs font-bold text-white">
                <ShieldCheck className="h-3.5 w-3.5 text-slate-300" /> AKSES MASTER
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-stone-500">
            {isMaster
              ? 'Termasuk laporan eksklusif Master: ringkasan eksekutif per outlet, kinerja tiap akun user, dan audit semua inputan.'
              : 'Angka laporan cocok langsung dengan database & ledger · Dilengkapi pencarian & pagination.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canDatabaseExport && (
            <>
              <button
                type="button"
                onClick={() => {
                  void loadHistory();
                  setHistoryOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <History className="h-4 w-4 text-slate-500" /> Histori Unduhan ({downloadHistory.length})
              </button>
              <button
                type="button"
                onClick={() => setDbExportOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700"
              >
                <Database className="h-4 w-4" /> Unduh Laporan Database (Pilih Ceklis)
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD4C4] bg-white px-3.5 py-2 text-xs font-bold text-stone-700 hover:bg-stone-50"
          >
            <Printer className="h-4 w-4" /> Cetak / PDF
          </button>
          {can('reports:export') && (
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-4 w-4" /> {exporting ? 'Menyiapkan CSV...' : 'Ekspor Tab Ini (CSV)'}
            </button>
          )}
        </div>
      </div>

      {/* Controls */}
      <div className="no-print space-y-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <div className="flex flex-wrap gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setPage(1);
                setSearch('');
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${tab === t.id
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#F3EFE6] pt-3">
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative min-w-[200px] flex-1 max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-stone-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari di dalam tabel laporan..."
                className="w-full rounded-xl border border-[#E2DACB] bg-[#FAF8F4] py-1.5 pl-8 pr-3 text-xs outline-none focus:border-amber-500 focus:bg-white"
              />
            </div>

            {tab === 'master_feed' && (
              <select
                aria-label="Filter user penginput"
                value={createdByFilter}
                onChange={(e) => {
                  setCreatedByFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-xl border border-[#E2DACB] bg-white px-3 py-1.5 text-xs font-medium text-stone-700"
              >
                <option value="">Semua Akun User</option>
                {usersDir.map((u) => (
                  <option key={u.user_id} value={u.user_id}>
                    {u.full_name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-[#E2DACB] bg-[#FAF8F4] px-3 py-1.5 text-xs">
            <span className="font-semibold text-stone-500">Rentang:</span>
            <input
              type="date"
              aria-label="Dari tanggal"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="bg-transparent font-mono text-stone-900 outline-none"
            />
            <span className="text-stone-400">–</span>
            <input
              type="date"
              aria-label="Sampai tanggal"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="bg-transparent font-mono text-stone-900 outline-none"
            />
          </div>
        </div>
      </div>

      {/* Printable Report Sheet */}
      <div className="print-sheet overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
        <div className="p-5">
          <div className="mb-4 flex flex-wrap items-end justify-between border-b border-[#EFEAE0] pb-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-amber-700">
                {settings?.company_name || 'Jakarta Cheese Factory'} · CheeseOps
              </p>
              <h2 className="mt-0.5 text-lg font-extrabold text-stone-900">
                {tabs.find((t) => t.id === tab)?.label}
              </h2>
            </div>
            <div className="text-right text-xs text-stone-600">
              <p>
                Periode:{' '}
                <strong className="font-mono text-stone-900">
                  {formatJakartaDate(dateFrom)} – {formatJakartaDate(dateTo)}
                </strong>
              </p>
              <p className="text-[11px] text-stone-400">Zona Waktu: Asia/Jakarta (WIB)</p>
            </div>
          </div>

          {loading || !report ? (
            <div className="py-12 text-center text-sm text-stone-500">Menyusun laporan...</div>
          ) : (
            <>
              {/* Totals strip */}
              <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {Object.entries(report.totals).map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      {k.replace(/_pct$/, ' (%)').replace(/_/g, ' ')}
                    </p>
                    <p className="mt-1 font-mono text-xl font-extrabold text-stone-900 tabular-nums">
                      {k.endsWith('_pct') ? `${v}%` : v}
                    </p>
                  </div>
                ))}
              </div>

              {pagedRows.length === 0 ? (
                <EmptyState
                  title="Tidak ada data laporan pada periode/filter ini"
                  description="Coba perluas rentang tanggal atau ubah kata kunci pencarian."
                />
              ) : (
                <div className="overflow-x-auto">
                  {/* MASTER BRANCHES / REGIONAL STORES REPORT */}
                  {report.type === 'master_branches' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">Cabang / Daerah</th>
                          <th className="px-3 py-2.5 text-right">Stok Fisik Cabang</th>
                          <th className="px-3 py-2.5 text-right">Stok In-Transit</th>
                          <th className="px-3 py-2.5 text-right">Terima Pusat (GRN)</th>
                          <th className="px-3 py-2.5 text-right">Penjualan Harian</th>
                          <th className="px-3 py-2.5 text-right">Non-Penjualan</th>
                          <th className="px-3 py-2.5 text-right">SJ Pending</th>
                          <th className="px-3 py-2.5 text-right">PO Aktif</th>
                          <th className="px-3 py-2.5 text-right">SKU Menipis / Habis</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {(pagedRows as unknown as OutletBranchSummary[]).map((b) => (
                          <tr key={b.outlet_id} className="hover:bg-amber-50/20">
                            <td className="px-3 py-3">
                              <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono font-bold text-blue-900">
                                {b.outlet_code}
                              </span>{' '}
                              <span className="font-semibold text-stone-900">{b.outlet_name}</span>
                              {b.area && (
                                <span className="block text-[10px] text-stone-400">{b.area}</span>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-extrabold text-stone-900">
                              {b.total_on_hand.toLocaleString('id-ID')}
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-bold text-amber-800">
                              {b.in_transit_qty.toLocaleString('id-ID')}
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-semibold text-emerald-700">
                              +{b.period_received_qty.toLocaleString('id-ID')}
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-semibold text-blue-700">
                              -{b.period_daily_sales_qty.toLocaleString('id-ID')}
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-semibold text-rose-700">
                              -{b.period_non_sale_out_qty.toLocaleString('id-ID')}
                            </td>
                            <td className="px-3 py-3 text-right font-mono">{b.pending_incoming_shipments}</td>
                            <td className="px-3 py-3 text-right font-mono">{b.active_orders_count}</td>
                            <td className="px-3 py-3 text-right font-mono">
                              <span className="text-amber-700">{b.low_stock_skus}</span> /{' '}
                              <span className="text-rose-700 font-bold">{b.out_of_stock_skus}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* MASTER EXECUTIVE REPORT */}
                  {report.type === 'master_executive' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">Outlet</th>
                          <th className="px-3 py-2.5 text-right">Jumlah PO</th>
                          <th className="px-3 py-2.5 text-right">Total Dipesan</th>
                          <th className="px-3 py-2.5 text-right">Teralokasi</th>
                          <th className="px-3 py-2.5 text-right">Terkirim</th>
                          <th className="px-3 py-2.5 w-44">Rasio Pemenuhan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {(pagedRows as unknown as MasterOutletSummaryRow[]).map((r) => (
                          <tr key={r.outlet_id} className="hover:bg-amber-50/20">
                            <td className="px-3 py-3">
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono font-bold text-amber-900">
                                {r.outlet_code}
                              </span>{' '}
                              <span className="font-semibold text-stone-900">{r.outlet_name}</span>
                            </td>
                            <td className="px-3 py-3 text-right font-mono font-bold">{r.order_count}</td>
                            <td className="px-3 py-3 text-right font-mono">{r.total_ordered}</td>
                            <td className="px-3 py-3 text-right font-mono text-sky-800">{r.total_allocated}</td>
                            <td className="px-3 py-3 text-right font-mono font-bold text-emerald-700">{r.total_shipped}</td>
                            <td className="px-3 py-3">
                              <div className="flex items-center gap-2">
                                <ProgressBar
                                  value={r.fulfillment_pct}
                                  max={100}
                                  colorClass={r.fulfillment_pct >= 80 ? 'bg-emerald-500' : 'bg-amber-500'}
                                />
                                <span className="w-11 text-right font-mono font-bold text-stone-800">
                                  {r.fulfillment_pct}%
                                </span>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* MASTER PER-USER ACTIVITY REPORT */}
                  {report.type === 'master_users' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">Akun Staf</th>
                          <th className="px-3 py-2.5">Role & Status</th>
                          <th className="px-3 py-2.5 text-right">PO (Qty)</th>
                          <th className="px-3 py-2.5 text-right">Batch (Bagus/Rej)</th>
                          <th className="px-3 py-2.5 text-right">SJ (Qty)</th>
                          <th className="px-3 py-2.5 text-right">Adj</th>
                          <th className="px-3 py-2.5 text-right">Total Input</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {(pagedRows as unknown as MasterUserActivityRow[]).map((u) => (
                          <tr key={u.user_id} className="hover:bg-amber-50/20">
                            <td className="px-3 py-3">
                              <div className="flex items-center gap-2.5">
                                <UserAvatar
                                  name={u.full_name}
                                  size="sm"
                                  isOnline={u.is_online}
                                  showPresence
                                />
                                <div>
                                  <p className="font-bold text-stone-900">{u.full_name}</p>
                                  <p className="font-mono text-[10px] text-stone-500">{u.email}</p>
                                </div>
                              </div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="flex flex-wrap gap-1">
                                {u.roles.map((r) => (
                                  <span
                                    key={r}
                                    className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-bold text-stone-700"
                                  >
                                    {ROLE_LABELS[r]}
                                  </span>
                                ))}
                              </div>
                              <p
                                className={`mt-0.5 text-[10px] font-semibold ${u.is_online ? 'text-emerald-600' : 'text-stone-400'
                                  }`}
                              >
                                {u.is_online ? '● Online' : '○ Offline'}
                              </p>
                            </td>
                            <td className="px-3 py-3 text-right font-mono">
                              <strong>{u.orders_created}</strong>{' '}
                              <span className="text-stone-400">({u.orders_qty_total})</span>
                            </td>
                            <td className="px-3 py-3 text-right font-mono">
                              <strong>{u.batches_created}</strong>{' '}
                              <span className="text-emerald-700">(+{u.production_good_qty}</span>
                              <span className="text-rose-700">/{u.production_reject_qty})</span>
                            </td>
                            <td className="px-3 py-3 text-right font-mono">
                              <strong>{u.shipments_created}</strong>{' '}
                              <span className="text-stone-400">({u.shipments_qty_total})</span>
                            </td>
                            <td className="px-3 py-3 text-right font-mono">{u.adjustments_created}</td>
                            <td className="px-3 py-3 text-right font-mono text-sm font-extrabold text-stone-900">
                              {u.total_inputs}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* MASTER UNIFIED INPUT FEED */}
                  {report.type === 'master_feed' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">Waktu Input</th>
                          <th className="px-3 py-2.5">Modul</th>
                          <th className="px-3 py-2.5">No Referensi</th>
                          <th className="px-3 py-2.5">Ringkasan Inputan</th>
                          <th className="px-3 py-2.5">Diinput Oleh</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {(pagedRows as unknown as MasterInputFeedRow[]).map((f) => (
                          <tr key={f.id} className="hover:bg-amber-50/20">
                            <td className="px-3 py-3 font-mono text-[11px] text-stone-500 whitespace-nowrap">
                              {formatJakartaDateTime(f.created_at)}
                            </td>
                            <td className="px-3 py-3">
                              <span className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] font-bold text-stone-800">
                                {f.module}
                              </span>
                            </td>
                            <td className="px-3 py-3 font-mono font-bold text-stone-900">{f.ref_no}</td>
                            <td className="px-3 py-3 text-stone-700">{f.summary}</td>
                            <td className="px-3 py-3">
                              <AuthorBadge
                                name={f.actor_name}
                                role={f.actor_role}
                                updatedByName={f.updated_by_name}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* STANDARD ORDERS REPORT */}
                  {report.type === 'orders' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">No PO</th>
                          <th className="px-3 py-2.5">Tanggal</th>
                          <th className="px-3 py-2.5">Outlet</th>
                          <th className="px-3 py-2.5">Diinput Oleh</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5 text-right">Pesan</th>
                          <th className="px-3 py-2.5 text-right">Alokasi</th>
                          <th className="px-3 py-2.5 text-right">Terkirim</th>
                          <th className="px-3 py-2.5 text-right">Sisa Kirim</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {(pagedRows as unknown as OrderWithProgress[]).map((o) => (
                          <tr key={o.id} className="hover:bg-amber-50/20">
                            <td className="px-3 py-2.5 font-mono font-bold">{o.order_no}</td>
                            <td className="px-3 py-2.5">{formatJakartaDate(o.order_date)}</td>
                            <td className="px-3 py-2.5">
                              <span className="font-mono font-semibold">{o.outlet_code}</span> · {o.outlet_name}
                            </td>
                            <td className="px-3 py-2.5">
                              <AuthorBadge name={o.created_by_name} role={o.created_by_role} />
                            </td>
                            <td className="px-3 py-2.5">
                              <OrderStatusBadge status={o.status} />
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono">{o.total_ordered_qty}</td>
                            <td className="px-3 py-2.5 text-right font-mono">{o.total_allocated_qty}</td>
                            <td className="px-3 py-2.5 text-right font-mono">{o.total_shipped_qty}</td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold">{o.total_remaining_ship}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* STANDARD PRODUCTION REPORT */}
                  {report.type === 'production' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">Batch</th>
                          <th className="px-3 py-2.5">Tanggal &amp; Jam (WIB)</th>
                          <th className="px-3 py-2.5">PIC Input / Edit</th>
                          <th className="px-3 py-2.5">Produk</th>
                          <th className="px-3 py-2.5 text-right">Bagus</th>
                          <th className="px-3 py-2.5 text-right">Reject</th>
                          <th className="px-3 py-2.5">Alasan Reject</th>
                          <th className="px-3 py-2.5 text-right">Alokasi PO</th>
                          <th className="px-3 py-2.5 text-right">Stok Bebas</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {pagedRows.map((r, i) => (
                          <tr key={i} className="hover:bg-amber-50/20">
                            <td className="px-3 py-2.5 font-mono font-bold">{String(r.batch_no)}</td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div>{formatJakartaDate(String(r.production_date))}</div>
                              <div className="font-mono text-[10px] font-bold text-blue-700">
                                {String(r.production_time || '07:00')} WIB
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <AuthorBadge
                                name={String(r.created_by_name || r.pic_name)}
                                role={String(r.created_by_role || 'Produksi')}
                                updatedByName={r.updated_by_name ? String(r.updated_by_name) : null}
                              />
                            </td>
                            <td className="px-3 py-2.5 font-semibold">{String(r.product_name)}</td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700">
                              {Number(r.good_qty)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-rose-700">
                              {Number(r.reject_qty)}
                            </td>
                            <td className="px-3 py-2.5 text-stone-500">{String(r.reject_reason || '—')}</td>
                            <td className="px-3 py-2.5 text-right font-mono">{Number(r.allocated_qty)}</td>
                            <td className="px-3 py-2.5 text-right font-mono">{Number(r.free_stock_qty)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* STANDARD INVENTORY REPORT */}
                  {report.type === 'inventory' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">Produk</th>
                          <th className="px-3 py-2.5 text-right">Saldo Awal</th>
                          <th className="px-3 py-2.5 text-right">Prod Bagus</th>
                          <th className="px-3 py-2.5 text-right">Adj/Retur +</th>
                          <th className="px-3 py-2.5 text-right">Dispatch −</th>
                          <th className="px-3 py-2.5 text-right">Adj −</th>
                          <th className="px-3 py-2.5 text-right">Saldo Akhir</th>
                          <th className="px-3 py-2.5">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {pagedRows.map((r, i) => (
                          <tr key={i} className="hover:bg-amber-50/20">
                            <td className="px-3 py-2.5 font-semibold">{String(r.product_name)}</td>
                            <td className="px-3 py-2.5 text-right font-mono">{Number(r.period_opening)}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-emerald-700">
                              +{Number(r.period_production_good)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-sky-700">
                              +{Number(r.period_adjustment_in)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-amber-800">
                              -{Number(r.period_dispatched)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-rose-700">
                              -{Number(r.period_adjustment_out)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-stone-900">
                              {Number(r.on_hand)} {String(r.base_unit)}
                            </td>
                            <td className="px-3 py-2.5">
                              <StockStatusBadge status={r.status as 'AMAN' | 'MENIPIS' | 'HABIS'} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* STANDARD SHIPMENTS REPORT */}
                  {report.type === 'shipments' && (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-600">
                        <tr>
                          <th className="px-3 py-2.5">No SJ</th>
                          <th className="px-3 py-2.5">Tanggal</th>
                          <th className="px-3 py-2.5">Outlet</th>
                          <th className="px-3 py-2.5">Diinput Oleh</th>
                          <th className="px-3 py-2.5">PO Terkait</th>
                          <th className="px-3 py-2.5 text-right">Qty Kirim</th>
                          <th className="px-3 py-2.5">PIC / Penerima</th>
                          <th className="px-3 py-2.5">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {(pagedRows as unknown as Shipment[]).map((s) => (
                          <tr key={s.id} className="hover:bg-amber-50/20">
                            <td className="px-3 py-2.5 font-mono font-bold">{s.shipment_no}</td>
                            <td className="px-3 py-2.5">{formatJakartaDate(s.shipment_date)}</td>
                            <td className="px-3 py-2.5">
                              <span className="font-mono font-semibold">{s.outlet_code}</span> · {s.outlet_name}
                            </td>
                            <td className="px-3 py-2.5">
                              <AuthorBadge name={s.created_by_name} role={s.created_by_role} />
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[11px]">{s.order_nos.join(', ')}</td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold">
                              {s.items.reduce((sum, i) => sum + i.qty, 0)}
                            </td>
                            <td className="px-3 py-2.5">
                              {s.pic_name_snapshot}
                              {s.received_by_name ? ` → ${s.received_by_name}` : ''}
                            </td>
                            <td className="px-3 py-2.5">
                              <ShipmentStatusBadge status={s.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Pagination on EVERY report tab! */}
        {!loading && report && totalRows > 0 && (
          <PaginationBar
            page={safePage}
            totalPages={totalPages}
            total={totalRows}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        )}
      </div>

      {/* MASTER & SUPERVISOR: MULTI-DATASET DATABASE REPORT DOWNLOAD MODAL */}
      <Modal
        open={dbExportOpen}
        onClose={() => setDbExportOpen(false)}
        title="Pusat Unduh Laporan Database Lengkap"
        subtitle="Ceklis tabel database yang ingin diunduh, tentukan rentang tanggal & format. Setiap baris dilengkapi PIC pembuat dan PIC edit terakhir."
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          {/* Metadata Preview Banner */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs sm:grid-cols-3">
            <div>
              <p className="text-[10px] font-bold uppercase text-slate-400">PIC Pengunduh Laporan</p>
              <p className="mt-0.5 font-bold text-slate-900">{user?.full_name}</p>
              <p className="font-mono text-[10px] text-slate-500">{user?.email}</p>
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase text-slate-400">Tanggal Laporan Dibuat</p>
              <p className="mt-0.5 inline-flex items-center gap-1 font-mono font-bold text-blue-700">
                <Clock className="h-3.5 w-3.5" /> {formatJakartaDateTime(new Date().toISOString())}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase text-slate-400">Rentang Tanggal Data</p>
              <div className="mt-1 flex items-center gap-1">
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-[11px]"
                />
                <span>–</span>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-[11px]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Judul Laporan (Opsional)</label>
              <input
                type="text"
                value={exportTitle}
                onChange={(e) => setExportTitle(e.target.value)}
                placeholder="Contoh: Laporan Tutup Buku Mingguan JCF"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Format File Unduhan</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExportFormat('excel')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                    exportFormat === 'excel'
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <FileSpreadsheet className="h-4 w-4" /> Excel Multi-Sheet (.xls)
                </button>
                <button
                  type="button"
                  onClick={() => setExportFormat('csv')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                    exportFormat === 'csv'
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Download className="h-4 w-4" /> CSV Gabungan (.csv)
                </button>
              </div>
            </div>
          </div>

          {/* Dataset Checkboxes */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-extrabold text-slate-800">
                Ceklis Data Database yang Ingin Diunduh ({selectedDatasets.length} / {DATABASE_EXPORT_CATALOG.length} dipilih)
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedDatasets(DATABASE_EXPORT_CATALOG.map((c) => c.id))}
                  className="text-xs font-bold text-blue-700 hover:underline"
                >
                  Pilih Semua
                </button>
                <span className="text-slate-300">·</span>
                <button
                  type="button"
                  onClick={() => setSelectedDatasets([])}
                  className="text-xs font-bold text-slate-500 hover:underline"
                >
                  Hapus Pilihan
                </button>
              </div>
            </div>

            {(['Operasional Pusat', 'Gudang & Cabang', 'Master Data & Audit'] as const).map((cat) => (
              <div key={cat} className="space-y-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{cat}</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {DATABASE_EXPORT_CATALOG.filter((item) => item.category === cat).map((item) => {
                    const checked = selectedDatasets.includes(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => toggleDataset(item.id)}
                        className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                          checked
                            ? 'border-blue-500 bg-blue-50/50'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        {checked ? (
                          <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
                        ) : (
                          <Square className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900">{item.label}</p>
                          <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                            {item.description}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setDbExportOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={exportingDb || selectedDatasets.length === 0}
              onClick={() => void handleDatabaseExport()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
            >
              <Download className="h-4 w-4" />
              {exportingDb
                ? 'Menyusun Laporan...'
                : `Download ${selectedDatasets.length} Laporan (${exportFormat === 'excel' ? '.xls' : '.csv'})`}
            </button>
          </div>
        </div>
      </Modal>

      {/* REPORT DOWNLOAD HISTORY MODAL (PIC WHO CREATED/DOWNLOADED REPORTS) */}
      <Modal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="Histori Pembuatan & Unduhan Laporan (Jejak PIC)"
        subtitle="Mencatat siapa PIC yang membuat/mengunduh laporan, tanggal dibuat (WIB), rentang data, dan tabel yang dipilih."
        maxWidth="max-w-3xl"
      >
        {downloadHistory.length === 0 ? (
          <EmptyState
            title="Belum ada histori unduhan laporan"
            description="Setiap laporan yang diunduh oleh Master atau Supervisor akan tercatat otomatis di sini."
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">Tanggal Dibuat (WIB)</th>
                  <th className="px-3 py-2.5">PIC Pengunduh</th>
                  <th className="px-3 py-2.5">Rentang Data</th>
                  <th className="px-3 py-2.5">Format</th>
                  <th className="px-3 py-2.5">Dataset Dipilih</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {downloadHistory.map((h) => (
                  <tr key={h.id}>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-slate-600">
                      {formatJakartaDateTime(h.downloaded_at)}
                    </td>
                    <td className="px-3 py-2.5">
                      <AuthorBadge name={h.pic_name} role={h.pic_role} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] text-slate-700">
                      {h.date_from && h.date_to ? `${h.date_from} s/d ${h.date_to}` : '—'}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                        {h.format}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-slate-600">
                      {h.datasets.join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
    </div>
  );
}

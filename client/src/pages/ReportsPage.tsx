import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  Clock,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Printer,
  ShieldCheck,
  Square,
  X,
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
  downloadDatabaseReportBundle,
  downloadTabReport,
  type ExportableReportType,
} from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  MultiSelect,
  OrderStatusBadge,
  PaginationBar,
  ProgressBar,
  SearchInput,
  ShipmentStatusBadge,
  SingleSelect,
  StockStatusBadge,
  UserAvatar,
  useToast,
} from '../components/UiPrimitives.tsx';

const TAB_TO_DATASETS: Record<ExportableReportType, DatabaseExportDataset[]> = {
  master_executive: ['orders', 'outlets'],
  master_branches: ['branch_summary', 'branch_movements'],
  master_users: ['users'],
  master_feed: ['audit_logs'],
  orders: ['orders'],
  production: ['production'],
  inventory: ['inventory_balances', 'inventory_movements'],
  shipments: ['shipments'],
};

type ReportTab = ExportableReportType;
type PaperSizeOption = 'A4_PORTRAIT' | 'A4_LANDSCAPE' | 'F4_LANDSCAPE' | 'LETTER_LANDSCAPE';

interface ReportPayload {
  type: ReportTab;
  date_from: string;
  date_to: string;
  totals: Record<string, number>;
  rows: Array<Record<string, unknown>>;
}

interface PreviewBundleResponse {
  meta: {
    companyName: string;
    reportTitle: string;
    generatedAtWib: string;
    dateFrom: string;
    dateTo: string;
    timeRangeLabel?: string;
    picName: string;
    picEmail: string;
    picRoles: string;
  };
  sheets: Array<{
    id: string;
    sheetName: string;
    title: string;
    headers: string[];
    rows: Array<Array<string | number | null | undefined>>;
  }>;
}

const PAPER_CSS_MAP: Record<PaperSizeOption, { label: string; cssSize: string }> = {
  A4_LANDSCAPE: { label: 'A4 Landscape (Melebar, Disarankan)', cssSize: 'A4 landscape' },
  A4_PORTRAIT: { label: 'A4 Portrait (Tegak)', cssSize: 'A4 portrait' },
  F4_LANDSCAPE: { label: 'F4 / Folio Landscape (330 x 215mm)', cssSize: '330mm 215mm' },
  LETTER_LANDSCAPE: { label: 'Letter Landscape', cssSize: 'letter landscape' },
};

export function ReportsPage() {
  const { user, can, settings } = useAuth();
  const { pushToast } = useToast();
  const isMaster = can('master:full_reports');
  const canDatabaseExport = can('reports:database_export');

  const today = getJakartaDateParts().isoDate;
  const [tab, setTab] = useState<ReportTab>(isMaster ? 'master_executive' : 'orders');
  const [selectedTabs, setSelectedTabs] = useState<ReportTab[]>([
    isMaster ? 'master_executive' : 'orders',
  ]);
  const [dateFrom, setDateFrom] = useState(`${today.slice(0, 7)}-01`);
  const [dateTo, setDateTo] = useState(today);
  const [timeFrom, setTimeFrom] = useState('');
  const [timeTo, setTimeTo] = useState('');
  const [search, setSearch] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);

  const [report, setReport] = useState<ReportPayload | null>(null);
  const [reportsByTab, setReportsByTab] = useState<Partial<Record<ReportTab, ReportPayload>>>({});
  const [loading, setLoading] = useState(true);
  const [exportingFormat, setExportingFormat] = useState<'pdf' | 'excel' | null>(null);

  // Master & Supervisor Multi-Dataset Database Export Modal + Paper Print Preview + Download History
  const [dbExportOpen, setDbExportOpen] = useState(false);
  const [selectedDatasets, setSelectedDatasets] = useState<DatabaseExportDataset[]>(
    DATABASE_EXPORT_CATALOG.map((c) => c.id)
  );
  const [exportFormat, setExportFormat] = useState<'pdf' | 'excel'>('pdf');
  const [paperSize, setPaperSize] = useState<PaperSizeOption>('A4_LANDSCAPE');
  const [exportTitle, setExportTitle] = useState('');
  const [exportingDb, setExportingDb] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [pdfPreviewData, setPdfPreviewData] = useState<PreviewBundleResponse | null>(null);
  const [downloadHistory, setDownloadHistory] = useState<ReportDownloadHistoryItem[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Pagination for every report table!
  const [page, setPage] = useState(1);
  // Independent pagination per selected report section
  const [pageByTab, setPageByTab] = useState<Partial<Record<ReportTab, number>>>({});
  const [pageSize, setPageSize] = useState(10);

  const resetAllPages = useCallback(() => {
    setPageByTab({});
  }, []);

  const load = useCallback(async () => {
    if (selectedTabs.length === 0) {
      setReportsByTab({});
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        type: tab,
        dateFrom,
        dateTo,
        ...(tab === 'production' && timeFrom ? { timeFrom } : {}),
        ...(tab === 'production' && timeTo ? { timeTo } : {}),
        ...(createdByFilter ? { createdBy: createdByFilter } : {}),
      });
      const res = await apiRequest<ReportPayload>(`/api/reports?${qs.toString()}`);
      setReport(res);
      const results = await Promise.all(
        selectedTabs.map(async (t) => {
          const qs = new URLSearchParams({
            type: t,
            dateFrom,
            dateTo,
            ...(t === 'production' && timeFrom ? { timeFrom } : {}),
            ...(t === 'production' && timeTo ? { timeTo } : {}),
            ...(t === 'master_feed' && createdByFilter ? { createdBy: createdByFilter } : {}),
          });
          const res = await apiRequest<ReportPayload>(`/api/reports?${qs.toString()}`);
          return [t, res] as const;
        })
      );
      const nextMap: Partial<Record<ReportTab, ReportPayload>> = {};
      for (const [t, payload] of results) {
        nextMap[t] = payload;
      }
      setReportsByTab(nextMap);
    } finally {
      setLoading(false);
    }
  }, [tab, dateFrom, dateTo, timeFrom, timeTo, createdByFilter]);
  }, [selectedTabs, dateFrom, dateTo, timeFrom, timeTo, createdByFilter]);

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

  const handleDatabaseExport = async (overrideFormat?: 'pdf' | 'excel') => {
    if (selectedDatasets.length === 0) {
      pushToast({ type: 'error', title: 'Pilih minimal 1 tabel laporan untuk diunduh' });
      return;
    }
    const fmt = overrideFormat ?? exportFormat;
    setExportingDb(true);
    try {
      await downloadDatabaseReportBundle({
        datasets: selectedDatasets,
        dateFrom,
        dateTo,
        timeFrom: timeFrom || undefined,
        timeTo: timeTo || undefined,
        format: fmt,
        paperSize,
        reportTitle: exportTitle.trim() || undefined,
      });
      pushToast({
        type: 'success',
        title: `Laporan Database (${selectedDatasets.length} sub-tabel) berhasil diunduh`,
        description: `PIC: ${user?.full_name} · Format ${fmt === 'pdf' ? `PDF (${PAPER_CSS_MAP[paperSize].label.split(' (')[0]})` : 'Excel Multi-Sheet (.xls)'}`,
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

  const handleOpenPdfPaperPreview = async () => {
    if (selectedDatasets.length === 0) {
      pushToast({ type: 'error', title: 'Pilih minimal 1 tabel laporan untuk pratinjau cetak' });
      return;
    }
    setLoadingPreview(true);
    try {
      const preview = await apiRequest<PreviewBundleResponse>('/api/reports/export-database/preview', {
        method: 'POST',
        body: {
          datasets: selectedDatasets,
          dateFrom,
          dateTo,
          timeFrom: timeFrom || undefined,
          timeTo: timeTo || undefined,
          format: 'pdf',
          paperSize,
          reportTitle: exportTitle.trim() || undefined,
        },
      });
      setPdfPreviewData(preview);
      setDbExportOpen(false);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyusun pratinjau cetak PDF',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setLoadingPreview(false);
    }
  };

  useRealtimeData(['orders', 'production', 'inventory', 'shipments', 'users', 'outlet_inventory'], () => {
    void load();
  });

  const handleExportTab = async (fmt: 'pdf' | 'excel') => {
    if (exportingFormat) return;
    if (exportingFormat || selectedTabs.length === 0) return;
    setExportingFormat(fmt);
    try {
      await downloadTabReport({
        type: tab,
        dateFrom,
        dateTo,
        timeFrom: tab === 'production' && timeFrom ? timeFrom : undefined,
        timeTo: tab === 'production' && timeTo ? timeTo : undefined,
        createdBy: createdByFilter || undefined,
        format: fmt,
        paperSize,
      });
      pushToast({
        type: 'success',
        title: fmt === 'pdf' ? 'PDF Laporan berhasil diunduh' : 'Excel (.xls) Laporan berhasil diunduh',
        description:
          tab === 'production' && (timeFrom || timeTo)
            ? `Filter jam: ${timeFrom || '00:00'} – ${timeTo || '23:59'} WIB termasuk ringkasan Total Output.`
            : 'Dokumen siap dibuka atau dibagikan.',
      });
      if (selectedTabs.length === 1) {
        const singleTab = selectedTabs[0];
        await downloadTabReport({
          type: singleTab,
          dateFrom,
          dateTo,
          timeFrom: singleTab === 'production' && timeFrom ? timeFrom : undefined,
          timeTo: singleTab === 'production' && timeTo ? timeTo : undefined,
          createdBy: singleTab === 'master_feed' && createdByFilter ? createdByFilter : undefined,
          format: fmt,
          paperSize,
        });
        pushToast({
          type: 'success',
          title: fmt === 'pdf' ? 'PDF Laporan berhasil diunduh' : 'Excel (.xls) Laporan berhasil diunduh',
          description:
            singleTab === 'production' && (timeFrom || timeTo)
              ? `Filter jam: ${timeFrom || '00:00'} s/d ${timeTo || '23:59'} WIB termasuk ringkasan Total Output.`
              : 'Dokumen siap dibuka atau dibagikan.',
        });
      } else if (canDatabaseExport) {
        const mappedDatasets = Array.from(
          new Set(selectedTabs.flatMap((t) => TAB_TO_DATASETS[t] ?? []))
        );
        const titleLabel =
          selectedTabs.length === tabs.length
            ? 'Laporan Gabungan Lengkap (Semua Modul)'
            : `Laporan Gabungan (${selectedTabs.length} Modul)`;
        await downloadDatabaseReportBundle({
          datasets: mappedDatasets,
          dateFrom,
          dateTo,
          timeFrom: selectedTabs.includes('production') && timeFrom ? timeFrom : undefined,
          timeTo: selectedTabs.includes('production') && timeTo ? timeTo : undefined,
          format: fmt,
          paperSize,
          reportTitle: titleLabel,
        });
        pushToast({
          type: 'success',
          title: `${fmt === 'pdf' ? 'PDF' : 'Excel (.xls)'} Gabungan (${selectedTabs.length} laporan) berhasil diunduh`,
          description: `Berisi ${mappedDatasets.length} sub-tabel tergabung dalam 1 dokumen.`,
        });
        void loadHistory();
      } else {
        for (const t of selectedTabs) {
          await downloadTabReport({
            type: t,
            dateFrom,
            dateTo,
            timeFrom: t === 'production' && timeFrom ? timeFrom : undefined,
            timeTo: t === 'production' && timeTo ? timeTo : undefined,
            format: fmt,
            paperSize,
          });
        }
        pushToast({
          type: 'success',
          title: `${selectedTabs.length} Laporan ${fmt.toUpperCase()} berhasil diunduh`,
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: `Gagal mengekspor ${fmt.toUpperCase()}`,
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setExportingFormat(null);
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
  const tabs: Array<{ id: ReportTab; label: string; masterOnly?: boolean }> = useMemo(
    () => [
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
    ],
    [isMaster]
  );

  // Filter rows locally by search query, then paginate cleanly
  const filteredRows = useMemo(() => {
    const raw = report?.rows ?? [];
  const totalMatchingRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter((row) => JSON.stringify(row).toLowerCase().includes(q));
  }, [report?.rows, search]);
    return selectedTabs.reduce((acc, t) => {
      const raw = reportsByTab[t]?.rows ?? [];
      if (!q) return acc + raw.length;
      return acc + raw.filter((row) => JSON.stringify(row).toLowerCase().includes(q)).length;
    }, 0);
  }, [selectedTabs, reportsByTab, search]);

  const totalRows = filteredRows.length;
  const totalPages = Math.max(Math.ceil(totalRows / pageSize), 1);
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredRows, safePage, pageSize]
  );
  const hasProductionSelected = selectedTabs.includes('production');
  const hasFeedSelected = selectedTabs.includes('master_feed');
  const allTabsSelected = selectedTabs.length === tabs.length;

  return (
    <div className="space-y-5">
      <div className="no-print rounded-2xl border border-[#2A211A] bg-[#1A1613] p-6 text-[#FAF7F2]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#E2C27A]">
              {isMaster ? 'Akses Master / ' : ''}Tersinkron Realtime Database &amp; Ledger
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[#FAF7F2]">
              {isMaster ? 'Pusat Laporan Master & Operasional' : 'Pusat Laporan Operasional'}
            </h1>
            <p className="max-w-2xl text-xs text-[#C8BEB3]">
              {isMaster
                ? 'Pilih modul laporan di bawah untuk menelaah ringkasan eksekutif outlet, kinerja akun, audit inputan, produksi, stok, hingga ekspor multi-tabel PDF & Excel.'
                : 'Telaah & unduh laporan pesanan cabang, produksi, saldo stok, dan pengiriman dalam format PDF & Excel.'}
            </p>
          </div>

          {canDatabaseExport && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void loadHistory();
                  setHistoryOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#3D332B] bg-[#231D18] px-3.5 py-2.5 text-xs font-semibold text-[#FAF7F2] transition-colors hover:border-[#C9921A] hover:bg-[#2A211A]"
              >
                <History className="h-4 w-4 text-[#E2C27A]" /> Histori Unduhan ({downloadHistory.length})
              </button>
              <button
                type="button"
                onClick={() => setDbExportOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-4 py-2.5 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
              >
                <Database className="h-4 w-4" /> Unduh Laporan Database (Multi-Sheet)
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Zone 2: Structured 2-Row Filter & Export Control Bar */}
      <div className="no-print space-y-3 rounded-2xl border border-[#E8E4DA] bg-white p-4 shadow-2xs">
        {/* Row A: Single-Select Jenis Laporan + Periode Tanggal + Aksi Ekspor Tab */}
      <div className="no-print space-y-3 rounded-2xl border border-[#DDD4C7] bg-white p-4">
        {/* Row A: Multi-Select Jenis Laporan (+ Select All) + Periode Tanggal + Aksi Ekspor */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <SingleSelect
              ariaLabel="Pilih jenis laporan"
            <MultiSelect
              ariaLabel="Pilih satu atau lebih jenis laporan"
              prefixLabel="Laporan"
              className="min-w-[260px]"
              value={tab}
              onChange={(val) => {
                setTab(val as ReportTab);
                setPage(1);
                setSearch('');
              allLabel="Semua Laporan"
              className="min-w-[275px]"
              values={selectedTabs}
              onChange={(vals) => {
                setSelectedTabs(vals as ReportTab[]);
                resetAllPages();
              }}
              options={tabs.map((t) => ({
                value: t.id,
                label: t.label,
                badge: t.masterOnly ? 'MASTER' : 'OPS',
                dotColor: t.masterOnly ? 'gold' : 'sky',
              }))}
            />

            <div className="flex items-center gap-2 rounded-xl border border-[#E2DDD0] bg-[#FAF9F5] px-3 py-2 text-xs">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">
            <button
              type="button"
              onClick={() => {
                if (allTabsSelected) {
                  setSelectedTabs([tabs[0].id]);
                } else {
                  setSelectedTabs(tabs.map((t) => t.id));
                }
                resetAllPages();
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors ${
                allTabsSelected
                  ? 'border-[#1E1A16] bg-[#1E1A16] text-[#E2C27A]'
                  : 'border-[#DDD4C7] bg-[#FAF7F2] text-[#1E1A16] hover:border-[#C9921A]'
              }`}
            >
              {allTabsSelected ? (
                <CheckSquare className="h-3.5 w-3.5" />
              ) : (
                <Square className="h-3.5 w-3.5 text-[#7A7065]" />
              )}
              <span>{allTabsSelected ? 'Semua Aktif' : 'Pilih Semua'}</span>
            </button>

            <div className="flex items-center gap-2 rounded-xl border border-[#DDD4C7] bg-[#FAF7F2] px-3 py-2 text-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#7A7065]">
                Periode
              </span>
              <input
                type="date"
                aria-label="Dari tanggal"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                  resetAllPages();
                }}
                className="bg-transparent font-mono font-bold text-[#141619] outline-none"
                className="bg-transparent font-mono font-semibold text-[#1E1A16] outline-none"
              />
              <span className="text-zinc-400">s/d</span>
              <span className="text-[#8E857B]">s/d</span>
              <input
                type="date"
                aria-label="Sampai tanggal"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                  resetAllPages();
                }}
                className="bg-transparent font-mono font-bold text-[#141619] outline-none"
                className="bg-transparent font-mono font-semibold text-[#1E1A16] outline-none"
              />
            </div>
          </div>

          {/* Compact Export Group for Current Active Report */}
          {/* Compact Export Group for Selected Report(s) */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 text-xs font-bold text-[#141619] hover:bg-[#FAF9F5]"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDD4C7] bg-white px-3 py-2 text-xs font-semibold text-[#1E1A16] hover:bg-[#FAF7F2]"
            >
              <Printer className="h-3.5 w-3.5 text-zinc-500" /> Cetak
              <Printer className="h-3.5 w-3.5 text-[#5E564C]" /> Cetak
            </button>
            {can('reports:export') && (
              <>
                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExportTab('pdf')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#141619] px-3.5 py-2 text-xs font-bold text-[#F4C954] hover:bg-[#23262C] disabled:opacity-50"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1E1A16] px-3.5 py-2 text-xs font-semibold text-[#E2C27A] hover:bg-[#2A211A] disabled:opacity-50"
                >
                  <FileText className="h-3.5 w-3.5" />
                  {exportingFormat === 'pdf' ? 'Menyusun...' : 'PDF'}
                  {exportingFormat === 'pdf'
                    ? 'Menyusun...'
                    : selectedTabs.length > 1
                      ? `PDF (${selectedTabs.length})`
                      : 'PDF'}
                </button>
                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleExportTab('excel')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  {exportingFormat === 'excel' ? 'Menyusun...' : 'Excel (.xls)'}
                  {exportingFormat === 'excel'
                    ? 'Menyusun...'
                    : selectedTabs.length > 1
                      ? `Excel (${selectedTabs.length})`
                      : 'Excel (.xls)'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Active Multi-Selection Chips (visible when > 1 report is active) */}
        {selectedTabs.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[#EFEAE1] pt-2.5">
            <span className="mr-1 text-[11px] font-semibold text-[#5E564C]">
              Menampilkan {selectedTabs.length} laporan:
            </span>
            {selectedTabs.map((tId) => {
              const info = tabs.find((x) => x.id === tId);
              if (!info) return null;
              return (
                <span
                  key={tId}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#DDD4C7] bg-[#FAF7F2] py-0.5 pl-2.5 pr-1.5 text-[11px] font-semibold text-[#1E1A16]"
                >
                  <span>{info.label}</span>
                  <button
                    type="button"
                    aria-label={`Hapus ${info.label}`}
                    onClick={() => {
                      if (selectedTabs.length <= 1) return;
                      setSelectedTabs((prev) => prev.filter((x) => x !== tId));
                    }}
                    className="flex h-4 w-4 items-center justify-center rounded-full text-[#7A7065] transition-colors hover:bg-[#ECE5DC] hover:text-[#1E1A16]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Row B: SearchInput + Contextual Dependent Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#F1EEE7] pt-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EFEAE1] pt-3">
          <SearchInput
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
              resetAllPages();
            }}
            placeholder="Cari data di dalam tabel laporan ini..."
            resultCount={totalRows}
            placeholder={
              selectedTabs.length > 1
                ? `Cari data di seluruh ${selectedTabs.length} laporan aktif...`
                : 'Cari data di dalam tabel laporan ini...'
            }
            resultCount={totalMatchingRows}
            className="min-w-[240px] flex-1 max-w-md"
          />

          <div className="flex flex-wrap items-center gap-2">
            {tab === 'master_feed' && (
            {hasFeedSelected && (
              <SingleSelect
                ariaLabel="Filter user penginput"
                prefixLabel="User"
                className="min-w-[215px]"
                value={createdByFilter}
                onChange={(val) => {
                  setCreatedByFilter(val);
                  setPage(1);
                  resetAllPages();
                }}
                options={[
                  { value: '', label: 'Semua Akun User' },
                  ...usersDir.map((u) => ({ value: u.user_id, label: u.full_name })),
                ]}
              />
            )}

            {tab === 'production' && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E5E0D5] bg-[#FAF9F5] px-3 py-1.5 text-xs">
                <Clock className="h-3.5 w-3.5 text-[#C48B11]" />
                <span className="font-bold text-[#141619]">Jam WIB:</span>
            {hasProductionSelected && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#DDD4C7] bg-[#FAF7F2] px-3 py-1.5 text-xs">
                <Clock className="h-3.5 w-3.5 text-[#8E640E]" />
                <span className="font-semibold text-[#1E1A16]">Jam WIB:</span>
                <input
                  type="time"
                  aria-label="Dari jam produksi"
                  value={timeFrom}
                  onChange={(e) => {
                    setTimeFrom(e.target.value);
                    setPage(1);
                    resetAllPages();
                  }}
                  className="rounded-lg border border-[#DDD7C9] bg-white px-2 py-0.5 font-mono text-xs font-bold text-[#141619] outline-none"
                  className="rounded-lg border border-[#DDD4C7] bg-white px-2 py-0.5 font-mono text-xs font-semibold text-[#1E1A16] outline-none"
                />
                <span className="text-zinc-400">s/d</span>
                <span className="text-[#8E857B]">s/d</span>
                <input
                  type="time"
                  aria-label="Sampai jam produksi"
                  value={timeTo}
                  onChange={(e) => {
                    setTimeTo(e.target.value);
                    setPage(1);
                    resetAllPages();
                  }}
                  className="rounded-lg border border-[#DDD7C9] bg-white px-2 py-0.5 font-mono text-xs font-bold text-[#141619] outline-none"
                  className="rounded-lg border border-[#DDD4C7] bg-white px-2 py-0.5 font-mono text-xs font-semibold text-[#1E1A16] outline-none"
                />
                <div className="inline-flex rounded-lg bg-white p-0.5 ring-1 ring-[#E5E0D5]">
                <div className="inline-flex rounded-lg bg-white p-0.5 ring-1 ring-[#DDD4C7]">
                  {[
                    { label: 'Shift 1', from: '06:00', to: '14:00' },
                    { label: 'Shift 2', from: '14:00', to: '22:00' },
                    { label: 'Semua', from: '', to: '' },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setTimeFrom(p.from);
                        setTimeTo(p.to);
                        setPage(1);
                        resetAllPages();
                      }}
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition ${timeFrom === p.from && timeTo === p.to
                        ? 'bg-[#141619] text-[#F4C954]'
                        : 'text-zinc-600 hover:bg-[#FAF9F5]'
                        }`}
                      className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                        timeFrom === p.from && timeTo === p.to
                          ? 'bg-[#1E1A16] text-[#E2C27A]'
                          : 'text-[#5E564C] hover:bg-[#FAF7F2]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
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
              {tab === 'production' && (timeFrom || timeTo) && (
                <p className="font-mono text-[11px] font-bold text-blue-700">
                  Filter Jam: {timeFrom || '00:00'} s/d {timeTo || '23:59'} WIB
                </p>
              )}
              <p className="text-[11px] text-stone-400">Zona Waktu: Asia/Jakarta (WIB)</p>
            </div>
          </div>
      {/* Printable Report Sheet(s): renders 1 or multiple selected reports cleanly */}
      {loading && Object.keys(reportsByTab).length === 0 ? (
        <div className="rounded-2xl border border-[#DDD4C7] bg-white py-14 text-center text-sm text-[#5E564C]">
          Menyusun {selectedTabs.length > 1 ? `${selectedTabs.length} laporan` : 'laporan'}...
        </div>
      ) : (
        <div className="space-y-6">
          {selectedTabs.map((currentTab, sectionIdx) => {
            const report = reportsByTab[currentTab];
            const tabMeta = tabs.find((t) => t.id === currentTab);
            const rawRows = report?.rows ?? [];
            const q = search.trim().toLowerCase();
            const filteredRows = q
              ? rawRows.filter((row) => JSON.stringify(row).toLowerCase().includes(q))
              : rawRows;
            const totalRows = filteredRows.length;
            const totalPages = Math.max(Math.ceil(totalRows / pageSize), 1);
            const safePage = Math.min(pageByTab[currentTab] ?? 1, totalPages);
            const pagedRows = filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize);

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
            return (
              <div
                key={currentTab}
                className="print-sheet overflow-hidden rounded-2xl border border-[#DDD4C7] bg-white"
              >
                <div className="p-5">
                  <div className="mb-4 flex flex-wrap items-end justify-between border-b border-[#EAE2D7] pb-4">
                    <div className="flex items-start gap-3">
                      {selectedTabs.length > 1 && (
                        <span className="mt-0.5 inline-flex h-7 min-w-[28px] items-center justify-center rounded-lg bg-[#1E1A16] px-2 font-mono text-xs font-bold text-[#E2C27A]">
                          {String(sectionIdx + 1).padStart(2, '0')}
                        </span>
                      )}
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-[#8E640E]">
                          {settings?.company_name || 'Jakarta Cheese Factory'} · CheeseOps
                        </p>
                        <h2 className="mt-0.5 text-lg font-bold text-[#1E1A16]">
                          {tabMeta?.label}
                        </h2>
                      </div>
                    </div>
                    <div className="text-right text-xs text-[#5E564C]">
                      <p>
                        Periode:{' '}
                        <strong className="font-mono text-[#1E1A16]">
                          {formatJakartaDate(dateFrom)} s/d {formatJakartaDate(dateTo)}
                        </strong>
                      </p>
                      {currentTab === 'production' && (timeFrom || timeTo) && (
                        <p className="font-mono text-[11px] font-semibold text-blue-700">
                          Filter Jam: {timeFrom || '00:00'} s/d {timeTo || '23:59'} WIB
                        </p>
                      )}
                      <p className="text-[11px] text-[#7A7065]">Zona Waktu: Asia/Jakarta (WIB)</p>
                    </div>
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
                  {!report ? (
                    <div className="py-10 text-center text-xs text-[#5E564C]">
                      Memuat {tabMeta?.label}...
                    </div>
                  ) : (
                    <>
                      {/* Totals strip */}
                      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {Object.entries(report.totals).map(([k, v]) => (
                          <div key={k} className="rounded-xl border border-[#EAE2D7] bg-[#FAF7F2] p-3">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5E564C]">
                              {k.replace(/_pct$/, ' (%)').replace(/_/g, ' ')}
                            </p>
                            <p className="mt-1 font-mono text-xl font-bold text-[#1E1A16] tabular-nums">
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
                              <AuthorBadge
                                name={o.created_by_name}
                                role={o.created_by_role}
                                updatedByName={o.updated_by_name}
                                entityTable="orders"
                                entityId={o.id}
                                entityLabel={o.order_no}
                              />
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
                                entityTable="production_batches"
                                entityId={r.batch_id ? String(r.batch_id) : undefined}
                                entityLabel={String(r.batch_no)}
                              />
                            </td>
                            <td className="px-3 py-2.5 font-semibold">{String(r.product_name)}</td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700">
                              {Number(r.good_qty)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-rose-700">
                              {Number(r.reject_qty)}
                            </td>
                            <td className="px-3 py-2.5 text-stone-500">{String(r.reject_reason || '-')}</td>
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
                              <AuthorBadge
                                name={s.created_by_name}
                                role={s.created_by_role}
                                updatedByName={s.updated_by_name}
                                entityTable="shipments"
                                entityId={s.id}
                                entityLabel={s.shipment_no}
                              />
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
              )}
            </>
          )}

                {report && totalRows > 0 && (
                  <PaginationBar
                    page={safePage}
                    totalPages={totalPages}
                    total={totalRows}
                    pageSize={pageSize}
                    onPageChange={(nextP) =>
                      setPageByTab((prev) => ({ ...prev, [currentTab]: nextP }))
                    }
                    onPageSizeChange={(nextSize) => {
                      setPageSize(nextSize);
                      resetAllPages();
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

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
              <label className="mb-1 block text-xs font-bold text-slate-700">Format Laporan (PDF &amp; Excel)</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExportFormat('pdf')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${exportFormat === 'pdf'
                    ? 'border-blue-600 bg-blue-50 text-blue-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                >
                  <FileText className="h-4 w-4" /> PDF Profesional (.pdf)
                </button>
                <button
                  type="button"
                  onClick={() => setExportFormat('excel')}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${exportFormat === 'excel'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                >
                  <FileSpreadsheet className="h-4 w-4" /> Excel Multi-Sheet (.xls)
                </button>
              </div>
            </div>
          </div>

          {/* Paper Size & Production Time Range Controls */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-blue-100 bg-blue-50/40 p-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">
                Ukuran &amp; Orientasi Kertas PDF
              </label>
              <SingleSelect
                ariaLabel="Ukuran kertas PDF"
                value={paperSize}
                onChange={(v) => setPaperSize(v as PaperSizeOption)}
                className="w-full"
                options={(Object.keys(PAPER_CSS_MAP) as PaperSizeOption[]).map((k) => ({
                  value: k,
                  label: PAPER_CSS_MAP[k].label,
                  dotColor: 'gold' as const,
                }))}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-700">
                Filter Jam Produksi (Opsional: Dari Jam s/d Sampai Jam WIB)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="time"
                  value={timeFrom}
                  onChange={(e) => setTimeFrom(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                />
                <span className="text-xs font-bold text-slate-400">–</span>
                <input
                  type="time"
                  value={timeTo}
                  onChange={(e) => setTimeTo(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                />
                {(timeFrom || timeTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setTimeFrom('');
                      setTimeTo('');
                    }}
                    className="shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-bold text-slate-600 hover:bg-slate-100"
                  >
                    Reset
                  </button>
                )}
              </div>
              <p className="mt-1 text-[10px] text-slate-500">
                Otomatis menghitung baris <strong>TOTAL OUTPUT &amp; % Reject</strong> pada sub-laporan Produksi.
              </p>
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
                        className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition ${checked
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

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setDbExportOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
            >
              Batal
            </button>
            {exportFormat === 'pdf' ? (
              <>
                <button
                  type="button"
                  disabled={loadingPreview || selectedDatasets.length === 0}
                  onClick={() => void handleOpenPdfPaperPreview()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-4 py-2 text-xs font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                >
                  <Printer className="h-4 w-4" />
                  {loadingPreview ? 'Menyiapkan Pratinjau...' : 'Atur Kertas & Cetak PDF'}
                </button>
                <button
                  type="button"
                  disabled={exportingDb || selectedDatasets.length === 0}
                  onClick={() => void handleDatabaseExport('pdf')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-5 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
                >
                  <Download className="h-4 w-4" />
                  {exportingDb
                    ? 'Menyusun PDF...'
                    : `Download PDF Langsung (${selectedDatasets.length} Sub)`}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={exportingDb || selectedDatasets.length === 0}
                onClick={() => void handleDatabaseExport('excel')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
              >
                <FileSpreadsheet className="h-4 w-4" />
                {exportingDb
                  ? 'Menyusun Excel...'
                  : `Download Excel Multi-Sheet (${selectedDatasets.length} Sheet .xls)`}
              </button>
            )}
          </div>
        </div>
      </Modal>

      {/* DESIGNED CORPORATE PDF PAPER-SETUP & PRINT PREVIEW MODAL */}
      <Modal
        open={Boolean(pdfPreviewData)}
        onClose={() => setPdfPreviewData(null)}
        title="Pratinjau Cetak PDF Profesional (Atur Kertas)"
        subtitle="Desain dokumen resmi Jakarta Cheese Factory dengan sub-tabel terstruktur sesuai database yang dipilih."
        maxWidth="max-w-5xl"
      >
        {pdfPreviewData && (
          <div className="space-y-4">
            <style>{`@media print { @page { size: ${PAPER_CSS_MAP[paperSize].cssSize}; margin: 10mm; } }`}</style>
            <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E8E4DA] bg-[#FAF9F5] p-3">
              <div className="flex items-center gap-2">
                <label className="text-xs font-bold text-[#141619]">Bentuk Kertas:</label>
                <select
                  value={paperSize}
                  onChange={(e) => setPaperSize(e.target.value as PaperSizeOption)}
                  className="rounded-lg border border-[#DDD7C9] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#141619] outline-none focus:border-[#D99B16]"
                >
                  {(Object.keys(PAPER_CSS_MAP) as PaperSizeOption[]).map((k) => (
                    <option key={k} value={k}>
                      {PAPER_CSS_MAP[k].label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDatabaseExport('pdf')}
                  disabled={exportingDb}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD7C9] bg-white px-3.5 py-2 text-xs font-bold text-[#141619] hover:bg-[#FAF9F5]"
                >
                  <Download className="h-4 w-4 text-[#C48B11]" /> Download PDF Langsung
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-4 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
                >
                  <Printer className="h-4 w-4" /> Cetak / Simpan sebagai PDF
                </button>
              </div>
            </div>

            {/* Designed Executive JCF Corporate Document Sheet */}
            <div className="print-sheet space-y-6 rounded-2xl border border-[#E6E2D8] bg-white p-7 shadow-sm">
              {/* Luxury Obsidian & Gold Masthead with Official JCF Logo */}
              <div className="relative overflow-hidden rounded-xl border border-[#2A211A] bg-[#1A1613] px-6 py-5 text-[#FAF7F2]">
                <div className="absolute inset-x-0 top-0 h-1 bg-[#C9921A]" />
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <img
                      src="/jcf-logo.png"
                      alt="Jakarta Cheese Factory"
                      className="h-14 w-14 shrink-0 rounded-xl border border-[#E8B229]/50 bg-[#141414] object-cover"
                    />
                    <div>
                      <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-[#F4C954]">
                        {pdfPreviewData.meta.companyName} · OFFICIAL OPERATIONAL REPORT
                      </p>
                      <h3 className="mt-1 text-lg font-extrabold tracking-tight text-white">
                        {pdfPreviewData.meta.reportTitle}
                      </h3>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        Dokumen Resmi Operasional &amp; Audit Internal · Zona Waktu Asia/Jakarta (WIB)
                      </p>
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#E8B229]/40 bg-black/35 px-4 py-2.5 text-right text-[11px]">
                    <p className="font-mono text-[10px] font-extrabold tracking-wider text-[#F4C954]">
                      CHEESEOPS ERP / WMS
                    </p>
                    <p className="mt-0.5 text-zinc-200">
                      Kertas: <strong>{PAPER_CSS_MAP[paperSize].label.split(' (')[0]}</strong>
                    </p>
                    <p className="font-mono text-[10px] text-zinc-400">
                      Ref: JCF-{pdfPreviewData.meta.dateTo.replace(/-/g, '')}
                    </p>
                  </div>
                </div>
              </div>

              {/* 4 Rounded Executive Metadata Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[#E8E4DA] border-l-[3px] border-l-[#E6AE24] bg-[#FAF9F5] px-3.5 py-2.5">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider text-[#A6740A]">Periode Laporan</p>
                  <p className="mt-0.5 font-mono text-xs font-extrabold text-[#141619]">
                    {pdfPreviewData.meta.dateFrom} s/d {pdfPreviewData.meta.dateTo}
                  </p>
                  <p className="mt-0.5 text-[10px] text-zinc-500">
                    {pdfPreviewData.meta.timeRangeLabel
                      ? `Jam: ${pdfPreviewData.meta.timeRangeLabel}`
                      : 'Seluruh Jam Operasional'}
                  </p>
                </div>
                <div className="rounded-xl border border-[#E8E4DA] border-l-[3px] border-l-[#E6AE24] bg-[#FAF9F5] px-3.5 py-2.5">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider text-[#A6740A]">PIC Pengunduh</p>
                  <p className="mt-0.5 truncate text-xs font-extrabold text-[#141619]">{pdfPreviewData.meta.picName}</p>
                  <p className="mt-0.5 truncate text-[10px] text-zinc-500">{pdfPreviewData.meta.picRoles}</p>
                </div>
                <div className="rounded-xl border border-[#E8E4DA] border-l-[3px] border-l-[#E6AE24] bg-[#FAF9F5] px-3.5 py-2.5">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider text-[#A6740A]">Tanggal Cetak (WIB)</p>
                  <p className="mt-0.5 font-mono text-xs font-extrabold text-[#141619]">
                    {pdfPreviewData.meta.generatedAtWib}
                  </p>
                  <p className="mt-0.5 text-[10px] text-zinc-500">Tersinkron Realtime Database</p>
                </div>
                <div className="rounded-xl border border-[#E8E4DA] border-l-[3px] border-l-[#E6AE24] bg-[#FAF9F5] px-3.5 py-2.5">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider text-[#A6740A]">Cakupan Dokumen</p>
                  <p className="mt-0.5 text-xs font-extrabold text-[#141619]">
                    {pdfPreviewData.sheets.length} Sub-Laporan
                  </p>
                  <p className="mt-0.5 font-mono text-[10px] text-zinc-500">
                    {pdfPreviewData.sheets.reduce((s, sh) => s + sh.rows.length, 0)} Total Baris Data
                  </p>
                </div>
              </div>

              {/* Sub-sections matching selected database tables */}
              {pdfPreviewData.sheets.map((sheet, idx) => (
                <div key={sheet.id} className="space-y-2.5">
                  <div className="flex items-center justify-between border-b border-[#E8E4DA] pb-2">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex h-6 min-w-[28px] items-center justify-center rounded-md bg-[#111214] px-1.5 font-mono text-[11px] font-extrabold text-[#F4C954]">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <h4 className="text-sm font-extrabold tracking-tight text-[#141619]">
                        {sheet.title}
                      </h4>
                    </div>
                    <span className="rounded-full border border-[#EDD388] bg-[#FDF8E8] px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#9A6B08]">
                      {sheet.rows.length} baris
                    </span>
                  </div>
                  {sheet.rows.length === 0 ? (
                    <p className="rounded-xl border border-[#EAE6DD] bg-[#FAF9F5] px-4 py-3 text-center text-xs italic text-zinc-400">
                      Tidak ada catatan pada rentang tanggal/jam yang dipilih.
                    </p>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-[#E6E2D8]">
                      <table className="w-full text-left text-[11px]">
                        <thead className="border-b-2 border-[#E6AE24] bg-[#1B1D22] text-[10px] font-bold uppercase tracking-wide text-white">
                          <tr>
                            {sheet.headers.map((h, hi) => (
                              <th
                                key={h}
                                className={`whitespace-nowrap px-3 py-2.5 ${hi === 0 ? 'text-[#F4C954]' : 'text-white'}`}
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EFECE4]">
                          {sheet.rows.map((row, rIdx) => {
                            const isTotalRow = String(row[0] ?? '').toUpperCase().startsWith('TOTAL');
                            return (
                              <tr
                                key={rIdx}
                                className={
                                  isTotalRow
                                    ? 'border-t-2 border-[#E6AE24] bg-[#FDF8E8] font-extrabold text-[#111214]'
                                    : rIdx % 2 === 1
                                      ? 'bg-[#FAF9F5]'
                                      : 'bg-white'
                                }
                              >
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className={`px-3 py-2 align-top leading-relaxed ${cIdx === 0 ? 'font-bold text-[#141619]' : 'text-[#3A3E47]'}`}
                                  >
                                    {cell === null || cell === undefined || cell === '' ? '-' : String(cell)}
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}

              {/* Executive Verification & Approval Signature Block */}
              <div className="rounded-xl border border-[#E8E4DA] bg-[#FAF9F5] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E4DA] pb-2">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                    Verifikasi &amp; Pengesahan Dokumen
                  </p>
                  <p className="font-mono text-[10px] text-zinc-500">
                    Dicetak otomatis dari CheeseOps WMS · {pdfPreviewData.meta.generatedAtWib}
                  </p>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-6 text-center text-[11px]">
                  <div>
                    <p className="font-bold text-zinc-500">Disiapkan Oleh (PIC)</p>
                    <div className="mx-auto mt-10 w-36 border-b border-dashed border-zinc-400" />
                    <p className="mt-1.5 font-extrabold text-[#141619]">{pdfPreviewData.meta.picName}</p>
                    <p className="text-[10px] text-zinc-500">{pdfPreviewData.meta.picRoles}</p>
                  </div>
                  <div>
                    <p className="font-bold text-zinc-500">Diperiksa Oleh</p>
                    <div className="mx-auto mt-10 w-36 border-b border-dashed border-zinc-400" />
                    <p className="mt-1.5 font-extrabold text-[#141619]">( ............................ )</p>
                    <p className="text-[10px] text-zinc-500">Supervisor Operasional</p>
                  </div>
                  <div>
                    <p className="font-bold text-zinc-500">Disetujui Oleh</p>
                    <div className="mx-auto mt-10 w-36 border-b border-dashed border-zinc-400" />
                    <p className="mt-1.5 font-extrabold text-[#141619]">( ............................ )</p>
                    <p className="text-[10px] text-zinc-500">Master / Manajemen JCF</p>
                  </div>
                </div>
              </div>

              {/* Document Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E6AE24] pt-2.5 text-[10px] text-zinc-500">
                <div className="flex items-center gap-2">
                  <img
                    src="/daysheet-logo.png"
                    alt="DaySheet.id"
                    className="h-4 w-4 rounded-full border border-[#E8E4DA] bg-white object-contain"
                  />
                  <span>
                    {pdfPreviewData.meta.companyName} · Copyright by{' '}
                    <strong className="font-extrabold text-teal-700">DaySheet.id</strong> · PIC:{' '}
                    {pdfPreviewData.meta.picName}
                  </span>
                </div>
                <span className="rounded-full bg-[#111214] px-2.5 py-0.5 font-mono text-[9px] font-bold text-[#F4C954]">
                  Dokumen Resmi JCF WMS
                </span>
              </div>
            </div>
          </div>
        )}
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
                      {h.date_from && h.date_to ? `${h.date_from} s/d ${h.date_to}` : '-'}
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

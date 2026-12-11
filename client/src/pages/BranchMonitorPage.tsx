import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Boxes,
  Building2,
  ClipboardList,
  Download,
  Eye,
  MapPin,
  Plus,
  Search,
  ShoppingBag,
  Store,
  Trash2,
  Truck,
  Warehouse,
} from 'lucide-react';
import {
  OUTLET_MOVEMENT_LABELS,
  type MasterBranchOverviewResponse,
  type OutletBranchSummary,
  type OutletInventoryBalance,
  type OutletInventoryMovement,
  type OutletMovementType,
  type PaginatedResponse,
  type Product,
} from '@shared/types.ts';
import { formatJakartaDate, getJakartaDateParts } from '@shared/utils.ts';
import { apiRequest, ApiError, downloadCsvReport, generateIdempotencyKey } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  PaginationBar,
  SearchInput,
  SingleSelect,
  StockStatusBadge,
  useToast,
} from '../components/UiPrimitives.tsx';

function OutletMovementBadge({ type }: { type: OutletMovementType }) {
  const styles: Record<OutletMovementType, string> = {
    opening_store: 'bg-slate-100 text-slate-700',
    receive_shipment: 'bg-emerald-100 text-emerald-800',
    daily_sale: 'bg-blue-100 text-blue-800',
    waste_damage: 'bg-rose-100 text-rose-800',
    internal_use: 'bg-amber-100 text-amber-900',
    stock_loss: 'bg-red-100 text-red-800',
    other_out: 'bg-orange-100 text-orange-800',
    adjustment_in: 'bg-teal-100 text-teal-800',
  };
  return (
    <span className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-bold ${styles[type]}`}>
      {OUTLET_MOVEMENT_LABELS[type]}
    </span>
  );
}

export function BranchMonitorPage() {
  const { can } = useAuth();
  const { pushToast } = useToast();
  const today = getJakartaDateParts().isoDate;
  const firstOfMonth = `${today.slice(0, 7)}-01`;

  const [dateFrom, setDateFrom] = useState(firstOfMonth);
  const [dateTo, setDateTo] = useState(today);
  const [overview, setOverview] = useState<MasterBranchOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Matrix search & pagination
  const [matrixSearch, setMatrixSearch] = useState('');
  const [matrixPage, setMatrixPage] = useState(1);
  const [matrixPageSize, setMatrixPageSize] = useState(10);

  // Drill-down modal state
  const [selectedBranch, setSelectedBranch] = useState<OutletBranchSummary | null>(null);
  const [detailTab, setDetailTab] = useState<'inventory' | 'movements'>('inventory');
  const [branchInv, setBranchInv] = useState<PaginatedResponse<OutletInventoryBalance> | null>(null);
  const [branchInvSearch, setBranchInvSearch] = useState('');
  const [branchInvPage, setBranchInvPage] = useState(1);
  const [branchInvPageSize, setBranchInvPageSize] = useState(10);

  const [branchMov, setBranchMov] = useState<PaginatedResponse<OutletInventoryMovement> | null>(null);
  const [branchMovSearch, setBranchMovSearch] = useState('');
  const [branchMovType, setBranchMovType] = useState<OutletMovementType | ''>('');
  const [branchMovPage, setBranchMovPage] = useState(1);
  const [branchMovPageSize, setBranchMovPageSize] = useState(10);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Master Opening Stock Modal for any branch
  const [products, setProducts] = useState<Product[]>([]);
  const [openingBranch, setOpeningBranch] = useState<OutletBranchSummary | null>(null);
  const [openingDate, setOpeningDate] = useState(today);
  const [openingReason, setOpeningReason] = useState('');
  const [openingItems, setOpeningItems] = useState<Array<{ product_id: string; qty: number }>>([
    { product_id: '', qty: 10 },
  ]);
  const [savingOpening, setSavingOpening] = useState(false);

  // Non-Sale Losses & Shrinkage Monitor (Waste, Opname Loss, Internal Use, Other Out)
  const [lossesRes, setLossesRes] = useState<PaginatedResponse<OutletInventoryMovement> | null>(null);
  const [lossOutletFilter, setLossOutletFilter] = useState('');
  const [lossTypeFilter, setLossTypeFilter] = useState<OutletMovementType | ''>('');
  const [lossSearch, setLossSearch] = useState('');
  const [lossPage, setLossPage] = useState(1);
  const [lossPageSize, setLossPageSize] = useState(10);

  const loadOverview = useCallback(async () => {
    try {
      const data = await apiRequest<MasterBranchOverviewResponse>(
        `/api/branches/overview?dateFrom=${dateFrom}&dateTo=${dateTo}`
      );
      setOverview(data);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal memuat monitoring Gudang & Toko',
        description: err instanceof ApiError ? err.message : 'Kesalahan jaringan',
      });
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, pushToast]);

  const loadBranchDetail = useCallback(async () => {
    if (!selectedBranch) return;
    setLoadingDetail(true);
    try {
      const invQs = new URLSearchParams({
        dateFrom,
        dateTo,
        page: String(branchInvPage),
        pageSize: String(branchInvPageSize),
        ...(branchInvSearch ? { search: branchInvSearch } : {}),
      });
      const movQs = new URLSearchParams({
        dateFrom,
        dateTo,
        page: String(branchMovPage),
        pageSize: String(branchMovPageSize),
        ...(branchMovSearch ? { search: branchMovSearch } : {}),
        ...(branchMovType ? { movementType: branchMovType } : {}),
      });
      const [inv, mov] = await Promise.all([
        apiRequest<PaginatedResponse<OutletInventoryBalance>>(
          `/api/branches/${selectedBranch.outlet_id}/inventory?${invQs.toString()}`
        ),
        apiRequest<PaginatedResponse<OutletInventoryMovement>>(
          `/api/branches/${selectedBranch.outlet_id}/movements?${movQs.toString()}`
        ),
      ]);
      setBranchInv(inv);
      setBranchMov(mov);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal memuat detail cabang',
        description: err instanceof ApiError ? err.message : 'Kesalahan jaringan',
      });
    } finally {
      setLoadingDetail(false);
    }
  }, [
    selectedBranch,
    dateFrom,
    dateTo,
    branchInvPage,
    branchInvPageSize,
    branchInvSearch,
    branchMovPage,
    branchMovPageSize,
    branchMovSearch,
    branchMovType,
    pushToast,
  ]);

  const loadLosses = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        dateFrom,
        dateTo,
        page: String(lossPage),
        pageSize: String(lossPageSize),
        ...(lossOutletFilter ? { outletId: lossOutletFilter } : {}),
        ...(lossTypeFilter ? { movementType: lossTypeFilter } : {}),
        ...(lossSearch ? { search: lossSearch } : {}),
      });
      const res = await apiRequest<PaginatedResponse<OutletInventoryMovement>>(
        `/api/branches/non-sale-losses?${qs.toString()}`
      );
      setLossesRes(res);
    } catch {
      // ignore
    }
  }, [dateFrom, dateTo, lossPage, lossPageSize, lossOutletFilter, lossTypeFilter, lossSearch]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    void loadLosses();
  }, [loadLosses]);

  useEffect(() => {
    apiRequest<PaginatedResponse<Product>>('/api/products?activeOnly=true&pageSize=100')
      .then((res) => setProducts(res.data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadBranchDetail();
  }, [loadBranchDetail]);

  useRealtimeData(['inventory', 'outlet_inventory', 'shipments', 'orders'], () => {
    void loadOverview();
    void loadLosses();
    if (selectedBranch) void loadBranchDetail();
  });

  const filteredMatrix = useMemo(() => {
    const rows = overview?.matrix ?? [];
    const q = matrixSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.product_name.toLowerCase().includes(q) ||
        (r.sku ?? '').toLowerCase().includes(q) ||
        (r.category_name ?? '').toLowerCase().includes(q)
    );
  }, [overview, matrixSearch]);

  const matrixTotalPages = Math.max(Math.ceil(filteredMatrix.length / matrixPageSize), 1);
  const safeMatrixPage = Math.min(matrixPage, matrixTotalPages);
  const matrixSlice = filteredMatrix.slice(
    (safeMatrixPage - 1) * matrixPageSize,
    safeMatrixPage * matrixPageSize
  );

  const handleExportBranches = async () => {
    setExporting(true);
    try {
      await downloadCsvReport('master_branches', dateFrom, dateTo);
      pushToast({ type: 'success', title: 'Laporan CSV Semua Daerah berhasil diunduh' });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal export CSV',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setExporting(false);
    }
  };

  const openBranchDetail = (branch: OutletBranchSummary, initialTab: 'inventory' | 'movements' = 'inventory') => {
    setSelectedBranch(branch);
    setDetailTab(initialTab);
    setBranchInvPage(1);
    setBranchMovPage(1);
    setBranchInvSearch('');
    setBranchMovSearch('');
    setBranchMovType('');
  };

  const openOpeningStockModal = (branch: OutletBranchSummary) => {
    setOpeningBranch(branch);
    setOpeningDate(today);
    setOpeningReason(`Input stok awal cabang ${branch.outlet_code}`);
    setOpeningItems([{ product_id: products[0]?.id ?? '', qty: 10 }]);
  };

  const handleSaveOpeningStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openingBranch) return;
    const valid = openingItems.filter((i) => i.product_id && i.qty > 0);
    if (valid.length === 0) return;
    setSavingOpening(true);
    try {
      await apiRequest('/api/outlet/stock-usage', {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey('master-open-branch'),
        body: {
          outlet_id: openingBranch.outlet_id,
          business_date: openingDate,
          movement_type: 'opening_store',
          reason: openingReason.trim() || `Stok awal cabang ${openingBranch.outlet_code}`,
          items: valid.map((i) => ({ product_id: i.product_id, qty: Number(i.qty) })),
        },
      });
      pushToast({
        type: 'success',
        title: `Stok awal cabang ${openingBranch.outlet_code} ditambahkan`,
        description: 'Saldo toko langsung diperbarui secara realtime.',
      });
      setOpeningBranch(null);
      await loadOverview();
      if (selectedBranch?.outlet_id === openingBranch.outlet_id) {
        await loadBranchDetail();
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyimpan stok awal cabang',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setSavingOpening(false);
    }
  };

  const kpis = overview?.kpis;
  const branches = overview?.branches ?? [];
  const totalCompany = kpis?.company_grand_total ?? 0;
  const centralSharePct =
    totalCompany > 0 ? Math.round(((kpis?.central_warehouse_total ?? 0) / totalCompany) * 100) : 0;
  const transitSharePct =
    totalCompany > 0 ? Math.round(((kpis?.in_transit_total ?? 0) / totalCompany) * 100) : 0;
  const branchesSharePct = Math.max(0, totalCompany > 0 ? 100 - centralSharePct - transitSharePct : 0);

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="rounded-2xl border border-[#2A211A] bg-[#1A1613] p-5 text-[#FAF7F2]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#E8B229]/15 px-2.5 py-1 text-[11px] font-bold text-[#F4C954] ring-1 ring-[#E8B229]/35">
              <Building2 className="h-3.5 w-3.5 text-[#E8B229]" /> MONITORING MULTI-GUDANG · GUDANG PUSAT, IN-TRANSIT &amp; GUDANG CABANG
            </div>
            <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">
              Inventory Gudang Pusat vs Gudang Cabang
            </h1>
            <p className="max-w-2xl text-xs text-zinc-300">
              Pantau stok fisik (On-Hand) di Gudang Pusat, Stok In-Transit (Dalam Perjalanan menuju cabang),
              serta stok fisik, penjualan harian &amp; pengeluaran non-penjualan setiap Gudang Cabang secara realtime.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs font-semibold text-white outline-none focus:border-[#E8B229]"
            />
            <span className="text-xs text-zinc-400">s/d</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs font-semibold text-white outline-none focus:border-[#E8B229]"
            />
            {can('master:full_reports') && (
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportBranches()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-50"
              >
                <Download className="h-4 w-4" />
                {exporting ? 'Mengekspor...' : 'Export CSV Daerah'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 5 Executive KPI Cards: Gudang Besar + Ngambang (In-Transit) + Semua Toko + Grand Total + Penjualan */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Stok Gudang Pusat
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
              <Warehouse className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {(kpis?.central_warehouse_total ?? 0).toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-slate-400">unit</span>
          </p>
          <p className="mt-1.5 text-[11px] font-semibold text-slate-500">
            {centralSharePct}% (termasuk stok terpesan belum SJ)
          </p>
        </div>

        <div className="rounded-2xl border border-amber-300 bg-amber-50/40 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-900">
              Stok In-Transit
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-800">
              <Truck className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-amber-950 tabular-nums">
            {(kpis?.in_transit_total ?? 0).toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-amber-700">unit</span>
          </p>
          <p className="mt-1.5 text-[11px] font-semibold text-amber-800">
            Dalam perjalanan · {kpis?.pending_incoming_total ?? 0} SJ belum GRN
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Stok Gudang Cabang
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
              <Store className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {(kpis?.all_branches_total ?? 0).toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-slate-400">unit</span>
          </p>
          <p className="mt-1.5 text-[11px] font-semibold text-slate-500">
            {branchesSharePct}% di {kpis?.active_branches_count ?? 0} toko aktif
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Total Perusahaan
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
              <Boxes className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {totalCompany.toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-slate-400">unit</span>
          </p>
          <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div className="bg-[#141619]" style={{ width: `${centralSharePct}%` }} title="Gudang Besar" />
            <div className="bg-amber-500" style={{ width: `${transitSharePct}%` }} title="Dalam Pengiriman (Ngambang)" />
            <div className="bg-emerald-500" style={{ width: `${branchesSharePct}%` }} title="Toko Daerah" />
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Penjualan &amp; Keluar
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
              <ShoppingBag className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-emerald-700 tabular-nums">
            {(kpis?.period_total_sales ?? 0).toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-slate-400">terjual</span>
          </p>
          <p className="mt-1.5 text-[11px] font-semibold text-rose-700">
            Non-penjualan: <strong>{(kpis?.period_total_non_sale_out ?? 0).toLocaleString('id-ID')}</strong> unit
          </p>
        </div>
      </div>

      {loading && (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Memuat data Gudang Besar & semua cabang...
        </div>
      )}

      {/* Per-Branch Cards Grid */}
      {!loading && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold uppercase tracking-wider text-slate-700">
              Ringkasan Masing-Masing Toko Daerah ({branches.length} Cabang Aktif)
            </h2>
            <span className="text-xs text-slate-500">
              Klik cabang untuk melihat rincian stok SKU & histori penjualan/pengurangan
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {branches.map((br) => {
              const anyOnline = br.branch_users.some((u) => u.is_online);
              return (
                <div
                  key={br.outlet_id}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-blue-300 hover:shadow-md"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="rounded-md bg-[#141619] px-2 py-0.5 font-mono text-[11px] font-extrabold text-[#F4C954]">
                            {br.outlet_code}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              anyOnline
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                anyOnline ? 'bg-emerald-500' : 'bg-slate-400'
                              }`}
                            />
                            {anyOnline ? 'Akun Online' : 'Offline'}
                          </span>
                        </div>
                        <h3 className="mt-1.5 text-sm font-extrabold text-slate-900">
                          {br.outlet_name}
                        </h3>
                        {br.area && (
                          <p className="flex items-center gap-1 text-[11px] text-slate-500">
                            <MapPin className="h-3 w-3 text-slate-400" /> {br.area}
                          </p>
                        )}
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] font-bold uppercase text-slate-400">Stok Toko</p>
                        <p className="font-mono text-xl font-extrabold text-slate-900 tabular-nums">
                          {br.total_on_hand.toLocaleString('id-ID')}
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-xl bg-slate-50 p-2.5 text-center">
                      <div>
                        <p className="text-[10px] font-semibold text-slate-500">Terima</p>
                        <p className="font-mono text-xs font-extrabold text-emerald-700">
                          +{br.period_received_qty}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-slate-500">Terjual</p>
                        <p className="font-mono text-xs font-extrabold text-blue-700">
                          -{br.period_daily_sales_qty}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-slate-500">Non-Jual</p>
                        <p className="font-mono text-xs font-extrabold text-rose-700">
                          -{br.period_non_sale_out_qty}
                        </p>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap gap-1.5 text-[10px] font-bold">
                      {br.in_transit_qty > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-amber-900">
                          <Truck className="h-3 w-3" /> In-Transit: {br.in_transit_qty} unit ({br.pending_incoming_shipments} SJ)
                        </span>
                      )}
                      {br.active_orders_count > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-slate-700">
                          <ClipboardList className="h-3 w-3" /> {br.active_orders_count} PO Aktif
                        </span>
                      )}
                      {br.out_of_stock_skus > 0 && (
                        <span className="rounded-md bg-rose-50 px-2 py-0.5 text-rose-700">
                          {br.out_of_stock_skus} SKU Habis
                        </span>
                      )}
                    </div>

                    {br.branch_users.length > 0 && (
                      <p className="mt-2 truncate text-[10px] text-slate-400">
                        Akun: {br.branch_users.map((u) => u.email).join(', ')}
                      </p>
                    )}
                  </div>

                  <div className="mt-3 flex gap-1.5 border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      onClick={() => openBranchDetail(br, 'inventory')}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-slate-900 px-2.5 py-2 text-[11px] font-bold text-white transition hover:bg-slate-800"
                    >
                      <Eye className="h-3.5 w-3.5" /> Detail
                    </button>
                    <button
                      type="button"
                      onClick={() => openOpeningStockModal(br)}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-bold text-slate-700 transition hover:bg-slate-50"
                      title={`Input stok awal cabang ${br.outlet_code}`}
                    >
                      <ArrowUpCircle className="h-3.5 w-3.5" /> Stok Awal
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Side-by-Side Comparison Matrix: Gudang Besar vs Each Store */}
      {!loading && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Matriks Perbandingan Stok: Gudang Besar vs Masing-Masing Toko Daerah
              </h2>
              <p className="text-xs text-slate-500">
                Posisi stok real-time setiap SKU di Gudang Besar dibandingkan dengan seluruh cabang.
              </p>
            </div>
            <SearchInput
              value={matrixSearch}
              onChange={(v) => {
                setMatrixSearch(v);
                setMatrixPage(1);
              }}
              placeholder="Cari SKU atau produk..."
              resultCount={filteredMatrix.length}
              className="w-64"
            />
          </div>

          {matrixSlice.length === 0 ? (
            <EmptyState title="SKU tidak ditemukan" description="Coba ubah kata kunci pencarian." />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">SKU & Produk</th>
                      <th className="bg-blue-50/70 px-4 py-3 text-right text-blue-900">
                        Gudang Pusat
                      </th>
                      <th className="bg-amber-50/80 px-3 py-3 text-right text-amber-900">
                        In-Transit (Di Jalan)
                      </th>
                      {branches.map((br) => (
                        <th key={br.outlet_id} className="px-3 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => openBranchDetail(br, 'inventory')}
                            className="font-mono font-extrabold text-slate-700 underline decoration-dotted hover:text-blue-700"
                            title={`Lihat detail ${br.outlet_name}`}
                          >
                            {br.outlet_code}
                          </button>
                        </th>
                      ))}
                      <th className="bg-indigo-50/60 px-4 py-3 text-right text-indigo-900">
                        Total Toko
                      </th>
                      <th className="bg-slate-100 px-4 py-3 text-right text-slate-900">
                        Grand Total
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {matrixSlice.map((row) => (
                      <tr key={row.product_id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            {row.image_url && (
                              <img
                                src={row.image_url}
                                alt={row.product_name}
                                className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 object-cover"
                              />
                            )}
                            <div>
                              <p className="font-bold text-slate-900">{row.product_name}</p>
                              <p className="font-mono text-[10px] text-slate-400">
                                {row.sku ?? '-'} · {row.base_unit}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="bg-blue-50/40 px-4 py-3 text-right">
                          <p className="font-mono text-sm font-extrabold text-blue-900 tabular-nums">
                            {row.central_on_hand.toLocaleString('id-ID')}
                          </p>
                          <p className="text-[10px] text-slate-500">
                            Bebas: {row.central_free_stock.toLocaleString('id-ID')}
                          </p>
                        </td>
                        <td className="bg-amber-50/50 px-3 py-3 text-right font-mono text-xs font-extrabold tabular-nums">
                          {row.in_transit_qty > 0 ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">
                              {row.in_transit_qty.toLocaleString('id-ID')}
                            </span>
                          ) : (
                            <span className="text-slate-300">0</span>
                          )}
                        </td>
                        {branches.map((br) => {
                          const qty = row.by_outlet[br.outlet_id] ?? 0;
                          return (
                            <td
                              key={br.outlet_id}
                              className="px-3 py-3 text-right font-mono text-xs font-bold tabular-nums"
                            >
                              <span
                                className={
                                  qty === 0
                                    ? 'text-rose-500'
                                    : qty <= 5
                                      ? 'text-amber-700'
                                      : 'text-slate-800'
                                }
                              >
                                {qty.toLocaleString('id-ID')}
                              </span>
                            </td>
                          );
                        })}
                        <td className="bg-indigo-50/40 px-4 py-3 text-right font-mono text-sm font-extrabold text-indigo-900 tabular-nums">
                          {row.total_branches_on_hand.toLocaleString('id-ID')}
                        </td>
                        <td className="bg-slate-50 px-4 py-3 text-right font-mono text-sm font-extrabold text-slate-950 tabular-nums">
                          {row.grand_total_on_hand.toLocaleString('id-ID')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={safeMatrixPage}
                totalPages={matrixTotalPages}
                total={filteredMatrix.length}
                pageSize={matrixPageSize}
                onPageChange={setMatrixPage}
                onPageSizeChange={setMatrixPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* Non-Sale Losses, Opname Discrepancies & Notes across All Branches (Master & Supervisor) */}
      {!loading && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Catatan Kehilangan &amp; Pengeluaran Non-Penjualan Semua Cabang
              </h2>
              <p className="text-xs text-slate-500">
                Memantau setiap pengeluaran barang di luar penjualan harian (Rusak/Basi, Selisih/Hilang SO, Tester/Display, Lainnya) lengkap dengan catatan &amp; PIC cabang.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput
                value={lossSearch}
                onChange={(v) => {
                  setLossSearch(v);
                  setLossPage(1);
                }}
                placeholder="Cari barang, cabang, atau catatan..."
                resultCount={lossesRes?.total}
                className="w-64"
              />
              <SingleSelect
                ariaLabel="Filter cabang non-jual"
                prefixLabel="Cabang"
                className="min-w-[195px]"
                value={lossOutletFilter}
                onChange={(v) => {
                  setLossOutletFilter(v);
                  setLossPage(1);
                }}
                options={[
                  { value: '', label: 'Semua Cabang' },
                  ...branches.map((br) => ({
                    value: br.outlet_id,
                    label: br.outlet_name,
                    badge: br.outlet_code,
                  })),
                ]}
              />
              <SingleSelect
                ariaLabel="Filter kategori non-jual"
                prefixLabel="Kategori"
                className="min-w-[215px]"
                value={lossTypeFilter}
                onChange={(v) => {
                  setLossTypeFilter(v as OutletMovementType | '');
                  setLossPage(1);
                }}
                options={[
                  { value: '', label: 'Semua Kategori Non-Jual' },
                  { value: 'stock_loss', label: 'Selisih / Hilang Opname (SO)', dotColor: 'rose' },
                  { value: 'waste_damage', label: 'Rusak / Basi / Expired', dotColor: 'rose' },
                  { value: 'internal_use', label: 'Display / Tester / Internal', dotColor: 'amber' },
                  { value: 'other_out', label: 'Pengurangan Lainnya', dotColor: 'slate' },
                ]}
              />
            </div>
          </div>

          {!lossesRes || lossesRes.data.length === 0 ? (
            <EmptyState
              title="Tidak ada catatan kehilangan / pengeluaran non-penjualan pada periode ini"
              description="Jika ada barang rusak, tester, atau selisih Stock Opname dari cabang mana pun, catatannya akan tampil otomatis di sini."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Tanggal &amp; Ref</th>
                      <th className="px-4 py-3">Cabang</th>
                      <th className="px-4 py-3">Kategori</th>
                      <th className="px-4 py-3">Barang</th>
                      <th className="px-4 py-3 text-right">Qty Keluar</th>
                      <th className="px-4 py-3">Catatan / Keterangan Cabang</th>
                      <th className="px-4 py-3">PIC Cabang</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lossesRes.data.map((m) => (
                      <tr key={m.id} className="hover:bg-rose-50/20">
                        <td className="px-4 py-3 align-top">
                          <p className="font-semibold text-slate-900">{formatJakartaDate(m.business_date)}</p>
                          <p className="font-mono text-[10px] text-slate-400">{m.source_ref ?? '-'}</p>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                            {m.outlet_code}
                          </span>
                          <p className="mt-0.5 text-[11px] font-semibold text-slate-700">{m.outlet_name}</p>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <OutletMovementBadge type={m.movement_type} />
                        </td>
                        <td className="px-4 py-3 align-top font-bold text-slate-900">
                          {m.product_name}
                        </td>
                        <td className="px-4 py-3 text-right align-top font-mono text-sm font-extrabold text-rose-700 tabular-nums">
                          {m.qty_delta} <span className="text-[10px] font-normal text-slate-400">{m.unit_snapshot}</span>
                        </td>
                        <td className="max-w-sm px-4 py-3 align-top text-slate-700">
                          {m.reason || '-'}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <AuthorBadge name={m.created_by_name} role={m.created_by_role} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={lossesRes.page}
                totalPages={lossesRes.totalPages}
                total={lossesRes.total}
                pageSize={lossPageSize}
                onPageChange={setLossPage}
                onPageSizeChange={setLossPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* DRILL-DOWN MODAL: DETAIL STOK & MUTASI PER CABANG                 */}
      {/* ================================================================= */}
      <Modal
        open={Boolean(selectedBranch)}
        onClose={() => setSelectedBranch(null)}
        title={
          selectedBranch
            ? `Detail Cabang [${selectedBranch.outlet_code}]: ${selectedBranch.outlet_name}`
            : ''
        }
        subtitle={
          selectedBranch
            ? `${selectedBranch.area ?? 'Cabang Daerah'} · Periode ${formatJakartaDate(dateFrom)} s/d ${formatJakartaDate(dateTo)}`
            : undefined
        }
        maxWidth="max-w-5xl"
      >
        {selectedBranch && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1">
                <button
                  type="button"
                  onClick={() => setDetailTab('inventory')}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    detailTab === 'inventory'
                      ? 'bg-[#141619] text-[#F4C954] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Saldo Stok Toko
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('movements')}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    detailTab === 'movements'
                      ? 'bg-[#141619] text-[#F4C954] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Riwayat Penjualan & Pengurangan
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-lg bg-emerald-50 px-2.5 py-1 font-bold text-emerald-800">
                  Terima: +{selectedBranch.period_received_qty}
                </span>
                <span className="rounded-lg bg-blue-50 px-2.5 py-1 font-bold text-blue-800">
                  Terjual: -{selectedBranch.period_daily_sales_qty}
                </span>
                <span className="rounded-lg bg-rose-50 px-2.5 py-1 font-bold text-rose-800">
                  Non-Jual: -{selectedBranch.period_non_sale_out_qty}
                </span>
              </div>
            </div>

            {loadingDetail && (
              <p className="py-6 text-center text-xs text-slate-500">Memuat rincian cabang...</p>
            )}

            {!loadingDetail && detailTab === 'inventory' && (
              <div className="overflow-hidden rounded-xl border border-slate-200">
                <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5">
                  <input
                    type="text"
                    value={branchInvSearch}
                    onChange={(e) => {
                      setBranchInvSearch(e.target.value);
                      setBranchInvPage(1);
                    }}
                    placeholder="Cari SKU atau nama produk di cabang ini..."
                    className="w-full max-w-xs rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                  />
                </div>
                {!branchInv || branchInv.data.length === 0 ? (
                  <EmptyState title="Tidak ada data stok" description="Belum ada produk cocok." />
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                        <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500">
                          <tr>
                            <th className="px-3 py-2.5">Produk</th>
                            <th className="px-3 py-2.5 text-right">Stok Toko</th>
                            <th className="px-3 py-2.5">Status</th>
                            <th className="px-3 py-2.5 text-right">Terima Pusat</th>
                            <th className="px-3 py-2.5 text-right">Penjualan</th>
                            <th className="px-3 py-2.5 text-right">Non-Penjualan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {branchInv.data.map((b) => (
                            <tr key={b.product_id}>
                              <td className="px-3 py-2.5">
                                <p className="font-bold text-slate-900">{b.product_name}</p>
                                <p className="font-mono text-[10px] text-slate-400">{b.sku ?? '-'}</p>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-extrabold text-slate-900">
                                {b.on_hand.toLocaleString('id-ID')} {b.base_unit}
                              </td>
                              <td className="px-3 py-2.5">
                                <StockStatusBadge status={b.status} />
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-semibold text-emerald-700">
                                +{b.received_period}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-semibold text-blue-700">
                                -{b.sold_period}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-semibold text-rose-700">
                                -{b.non_sale_out_period}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <PaginationBar
                      page={branchInv.page}
                      totalPages={branchInv.totalPages}
                      total={branchInv.total}
                      pageSize={branchInvPageSize}
                      onPageChange={setBranchInvPage}
                      onPageSizeChange={setBranchInvPageSize}
                    />
                  </>
                )}
              </div>
            )}

            {!loadingDetail && detailTab === 'movements' && (
              <div className="overflow-hidden rounded-xl border border-slate-200">
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5">
                  <input
                    type="text"
                    value={branchMovSearch}
                    onChange={(e) => {
                      setBranchMovSearch(e.target.value);
                      setBranchMovPage(1);
                    }}
                    placeholder="Cari produk, ref, keterangan..."
                    className="w-52 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-blue-500"
                  />
                  <select
                    value={branchMovType}
                    onChange={(e) => {
                      setBranchMovType(e.target.value as OutletMovementType | '');
                      setBranchMovPage(1);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold outline-none focus:border-blue-500"
                  >
                    <option value="">Semua Jenis Mutasi</option>
                    {(Object.keys(OUTLET_MOVEMENT_LABELS) as OutletMovementType[]).map((k) => (
                      <option key={k} value={k}>
                        {OUTLET_MOVEMENT_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>
                {!branchMov || branchMov.data.length === 0 ? (
                  <EmptyState title="Belum ada mutasi" description="Belum ada transaksi di periode ini." />
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                        <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500">
                          <tr>
                            <th className="px-3 py-2.5">Tanggal & Ref</th>
                            <th className="px-3 py-2.5">Jenis</th>
                            <th className="px-3 py-2.5">Produk</th>
                            <th className="px-3 py-2.5 text-right">Qty</th>
                            <th className="px-3 py-2.5">Alasan / Catatan</th>
                            <th className="px-3 py-2.5">Diinput Oleh</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {branchMov.data.map((m) => (
                            <tr key={m.id}>
                              <td className="px-3 py-2.5">
                                <p className="font-semibold text-slate-900">
                                  {formatJakartaDate(m.business_date)}
                                </p>
                                <p className="font-mono text-[10px] text-slate-400">{m.source_ref ?? '-'}</p>
                              </td>
                              <td className="px-3 py-2.5">
                                <OutletMovementBadge type={m.movement_type} />
                              </td>
                              <td className="px-3 py-2.5 font-semibold text-slate-800">
                                {m.product_name}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-extrabold">
                                <span className={m.qty_delta >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                                  {m.qty_delta >= 0 ? '+' : ''}
                                  {m.qty_delta}
                                </span>
                              </td>
                              <td className="max-w-xs px-3 py-2.5 text-slate-600">{m.reason ?? '-'}</td>
                              <td className="px-3 py-2.5">
                                <AuthorBadge name={m.created_by_name} role={m.created_by_role} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <PaginationBar
                      page={branchMov.page}
                      totalPages={branchMov.totalPages}
                      total={branchMov.total}
                      pageSize={branchMovPageSize}
                      onPageChange={setBranchMovPage}
                      onPageSizeChange={setBranchMovPageSize}
                    />
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Master Input Opening Stock Modal for Any Branch */}
      <Modal
        open={Boolean(openingBranch)}
        onClose={() => setOpeningBranch(null)}
        title={
          openingBranch
            ? `Input Stok Awal Cabang [${openingBranch.outlet_code}]: ${openingBranch.outlet_name}`
            : ''
        }
        subtitle="Tambahkan saldo awal fisik produk yang tersedia di cabang ini."
        maxWidth="max-w-2xl"
      >
        {openingBranch && (
          <form onSubmit={handleSaveOpeningStock} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Tanggal Saldo Awal *</label>
              <input
                type="date"
                required
                value={openingDate}
                onChange={(e) => setOpeningDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-700">Daftar Produk Stok Awal *</label>
                <button
                  type="button"
                  onClick={() =>
                    setOpeningItems((prev) => [
                      ...prev,
                      { product_id: products[0]?.id ?? '', qty: 10 },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-200"
                >
                  <Plus className="h-3.5 w-3.5" /> Tambah SKU
                </button>
              </div>
              {openingItems.map((row, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-12 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5"
                >
                  <div className="col-span-8">
                    <select
                      required
                      value={row.product_id}
                      onChange={(e) =>
                        setOpeningItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, product_id: e.target.value } : it))
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold outline-none focus:border-blue-500"
                    >
                      <option value="">-- Pilih Produk --</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.base_unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-3">
                    <input
                      type="number"
                      min={1}
                      step="any"
                      required
                      value={row.qty}
                      onChange={(e) =>
                        setOpeningItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, qty: Number(e.target.value) } : it))
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs font-bold outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={openingItems.length <= 1}
                      onClick={() => setOpeningItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                      aria-label="Hapus baris"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Keterangan</label>
              <input
                type="text"
                value={openingReason}
                onChange={(e) => setOpeningReason(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOpeningBranch(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingOpening}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingOpening ? 'Menyimpan...' : 'Simpan Stok Awal Cabang'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

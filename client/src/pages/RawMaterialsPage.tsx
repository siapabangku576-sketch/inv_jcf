import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Coins,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  PackagePlus,
  Pencil,
  Plus,
  Scale,
  ShoppingCart,
  Trash2,
  TrendingDown,
  Wallet,
} from 'lucide-react';
import type {
  ProductRecipeSummary,
  RawMaterial,
  RawMaterialHealthStatus,
  RawMaterialReportGranularity,
  RawMaterialReportResponse,
  RawMaterialUnit,
} from '@shared/types.ts';
import { formatIdr, formatJakartaDate, getJakartaDateParts } from '@shared/utils.ts';
import { apiRequest, ApiError, downloadRawMaterialReport } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  EmptyState,
  Modal,
  PaginationBar,
  ProgressBar,
  SearchableSelect,
  SearchInput,
  SingleSelect,
  useToast,
} from '../components/UiPrimitives.tsx';

const UNITS: Array<{ value: RawMaterialUnit; label: string }> = [
  { value: 'gram', label: 'gram (g)' },
  { value: 'ml', label: 'mililiter (ml)' },
  { value: 'pcs', label: 'pcs' },
  { value: 'butir', label: 'butir' },
  { value: 'kg', label: 'kilogram (kg)' },
  { value: 'liter', label: 'liter (L)' },
];

function RawMaterialStatusBadge({ status }: { status: RawMaterialHealthStatus }) {
  const styles: Record<RawMaterialHealthStatus, string> = {
    AMAN: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    MENIPIS: 'border-amber-300 bg-amber-50 text-amber-800',
    HABIS: 'border-rose-200 bg-rose-50 text-rose-700',
    MINUS: 'border-rose-300 bg-rose-100 text-rose-800 font-extrabold',
  };
  return (
    <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${styles[status]}`}>
      {status}
    </span>
  );
}

export function RawMaterialsPage() {
  const { can, settings } = useAuth();
  const { pushToast } = useToast();
  const canManage = can('products:write') || can('inventory:adjust');
  const canEditRecipe = can('products:write') || can('production:write');
  const canRecordUsage = can('inventory:adjust') || can('production:write');

  const today = getJakartaDateParts().isoDate;
  const currentMonth = today.slice(0, 7);

  const [tab, setTab] = useState<'stock' | 'matrix' | 'opname' | 'recipes' | 'logs'>('stock');
  const [loading, setLoading] = useState(true);

  // Materials list & filters
  const [materials, setMaterials] = useState<RawMaterial[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [stockPage, setStockPage] = useState(1);
  const [stockPageSize, setStockPageSize] = useState(10);
  const [expandedMatId, setExpandedMatId] = useState<string | null>(null);

  // Recipes (BOM)
  const [recipes, setRecipes] = useState<ProductRecipeSummary[]>([]);
  const [recipeSearch, setRecipeSearch] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [recipeDraft, setRecipeDraft] = useState<Array<{ raw_material_id: string; qty_per_unit: string }>>([]);
  const [savingRecipe, setSavingRecipe] = useState(false);
  const initializedRecipeRef = useRef(false);

  // Report & Period Filters
  const [filterMode, setFilterMode] = useState<'month' | 'range'>('month');
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [dateFrom, setDateFrom] = useState(`${currentMonth}-01`);
  const [dateTo, setDateTo] = useState(today);
  const [granularity, setGranularity] = useState<RawMaterialReportGranularity>('daily');
  const [matrixOnlyActive, setMatrixOnlyActive] = useState(false);
  const [matrixSearch, setMatrixSearch] = useState('');
  const [report, setReport] = useState<RawMaterialReportResponse | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'pdf' | 'excel' | null>(null);

  const rangeDayCount = useMemo(() => {
    const parse = (iso: string) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      if (!m) return NaN;
      return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    };
    const s = parse(dateFrom);
    const e = parse(dateTo);
    if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
    return Math.floor((e - s) / 86_400_000) + 1;
  }, [dateFrom, dateTo]);

  const isRangeInvalid =
    filterMode === 'range' &&
    (rangeDayCount <= 0 || (granularity === 'daily' && rangeDayCount > 31));

  const applyQuickPreset = (preset: 'month' | '7d' | '14d' | '30d') => {
    if (preset === 'month') {
      setFilterMode('month');
      setSelectedMonth(currentMonth);
      setGranularity('daily');
      return;
    }
    const days = preset === '7d' ? 7 : preset === '14d' ? 14 : 30;
    const [y, m, d] = today.split('-').map(Number);
    const endMs = Date.UTC(y, m - 1, d);
    const startDt = new Date(endMs - (days - 1) * 86_400_000);
    const fromIso = `${startDt.getUTCFullYear()}-${String(startDt.getUTCMonth() + 1).padStart(2, '0')}-${String(startDt.getUTCDate()).padStart(2, '0')}`;
    setFilterMode('range');
    setDateFrom(fromIso);
    setDateTo(today);
    setGranularity('daily');
  };

  const clampRangeTo31Days = () => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateFrom);
    if (!m) return;
    const startMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const clampedDt = new Date(startMs + 30 * 86_400_000);
    const toIso = `${clampedDt.getUTCFullYear()}-${String(clampedDt.getUTCMonth() + 1).padStart(2, '0')}-${String(clampedDt.getUTCDate()).padStart(2, '0')}`;
    setDateTo(toIso);
  };

  // Stock Opname (SO) Bahan Baku State
  const [soDate, setSoDate] = useState(today);
  const [soNotes, setSoNotes] = useState('');
  const [soSearch, setSoSearch] = useState('');
  const [soPhysicalMap, setSoPhysicalMap] = useState<Record<string, string>>({});
  const [soSubmitting, setSoSubmitting] = useState(false);

  // Logs sub-tab & pagination
  const [logSubTab, setLogSubTab] = useState<'usage' | 'purchase'>('usage');
  const [logSearch, setLogSearch] = useState('');
  const [logPage, setLogPage] = useState(1);
  const [logPageSize, setLogPageSize] = useState(10);

  // Create / Edit Material Modal
  const [matModalOpen, setMatModalOpen] = useState(false);
  const [editMat, setEditMat] = useState<RawMaterial | null>(null);
  const [mCode, setMCode] = useState('');
  const [mName, setMName] = useState('');
  const [mCategory, setMCategory] = useState('');
  const [mUnit, setMUnit] = useState<RawMaterialUnit>('gram');
  const [mMinStock, setMMinStock] = useState('5000');
  const [mOpenStock, setMOpenStock] = useState('0');
  const [mOpenCost, setMOpenCost] = useState('0');
  const [mBusy, setMBusy] = useState(false);

  // Multi-Item Friendly Purchase Modal (Input Banyak Bahan Sekaligus + Smart kg/L converter!)
  interface BuyDraftRow {
    uid: string;
    raw_material_id: string;
    unit_mode: 'base' | 'pack1000';
    qty: string;
    total_cost_idr: string;
    item_note: string;
  }
  const makeBuyRow = (matId = ''): BuyDraftRow => ({
    uid: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    raw_material_id: matId,
    unit_mode: 'base',
    qty: '',
    total_cost_idr: '',
    item_note: '',
  });
  const [buyModalOpen, setBuyModalOpen] = useState(false);
  const [buyDate, setBuyDate] = useState(today);
  const [buySupplier, setBuySupplier] = useState('');
  const [buyNotes, setBuyNotes] = useState('');
  const [buyRows, setBuyRows] = useState<BuyDraftRow[]>(() => [makeBuyRow('')]);
  const [buyBusy, setBuyBusy] = useState(false);

  // Manual Usage / Waste / Adjustment Modal
  const [usageModalOpen, setUsageModalOpen] = useState(false);
  const [uMatId, setUMatId] = useState('');
  const [uDate, setUDate] = useState(today);
  const [uType, setUType] = useState<'manual_out' | 'waste' | 'adjustment_in'>('manual_out');
  const [uQty, setUQty] = useState('');
  const [uNotes, setUNotes] = useState('');
  const [uBusy, setUBusy] = useState(false);

  const loadAll = useCallback(async () => {
    if (isRangeInvalid) return;
    setLoading(true);
    try {
      const reportQs = new URLSearchParams({
        granularity,
        ...(filterMode === 'month' ? { month: selectedMonth } : { dateFrom, dateTo }),
      });
      const [matRes, recRes, repRes] = await Promise.all([
        apiRequest<{ data: RawMaterial[]; categories: string[] }>('/api/raw-materials'),
        apiRequest<{ data: ProductRecipeSummary[] }>('/api/recipes'),
        apiRequest<RawMaterialReportResponse>(`/api/raw-materials/report?${reportQs}`),
      ]);
      setMaterials(matRes.data);
      setCategories(matRes.categories);
      setRecipes(recRes.data);
      setReport(repRes);

      if (!initializedRecipeRef.current && recRes.data.length > 0) {
        initializedRecipeRef.current = true;
        const first = recRes.data[0];
        setSelectedProductId(first.product_id);
        setRecipeDraft(
          first.items.map((it) => ({
            raw_material_id: it.raw_material_id,
            qty_per_unit: String(it.qty_per_unit),
          }))
        );
      }
    } finally {
      setLoading(false);
    }
  }, [granularity, filterMode, selectedMonth, dateFrom, dateTo, isRangeInvalid]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRealtimeData(['raw_materials', 'production', 'products', 'settings'], () => {
    void loadAll();
  });

  const dropdownCategories = useMemo(() => {
    const base = settings?.raw_material_categories ?? [];
    return Array.from(new Set([...base, ...categories])).filter(Boolean);
  }, [settings?.raw_material_categories, categories]);

  // Live duplicate name detection for Create / Edit Raw Material modal!
  const duplicateNameMatch = useMemo(() => {
    const norm = mName.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!norm) return null;
    return (
      materials.find(
        (m) =>
          m.id !== editMat?.id &&
          m.name.trim().replace(/\s+/g, ' ').toLowerCase() === norm
      ) ?? null
    );
  }, [mName, materials, editMat?.id]);

  const handleSelectRecipeProduct = (prodId: string) => {
    setSelectedProductId(prodId);
    const found = recipes.find((r) => r.product_id === prodId);
    setRecipeDraft(
      (found?.items ?? []).map((it) => ({
        raw_material_id: it.raw_material_id,
        qty_per_unit: String(it.qty_per_unit),
      }))
    );
  };

  const filteredMaterials = useMemo(() => {
    const q = search.trim().toLowerCase();
    return materials.filter((m) => {
      if (catFilter && m.category !== catFilter) return false;
      if (statusFilter && m.status !== statusFilter) return false;
      if (q && !`${m.code} ${m.name} ${m.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [materials, search, catFilter, statusFilter]);

  const stockTotalPages = Math.max(Math.ceil(filteredMaterials.length / stockPageSize), 1);
  const pagedMaterials = filteredMaterials.slice(
    (stockPage - 1) * stockPageSize,
    stockPage * stockPageSize
  );

  // Recent unique supplier chips for 1-click friendly purchase input
  const recentSuppliers = useMemo(() => {
    const set = new Set<string>();
    for (const p of report?.purchases ?? []) {
      if (p.supplier_name && p.supplier_name !== 'Saldo Awal Bahan Baku') {
        set.add(p.supplier_name);
      }
    }
    return Array.from(set).slice(0, 5);
  }, [report?.purchases]);

  // Multi-Item Smart FIFO Purchase Calculations (supports kg->gram & L->ml per row!)
  const buyRowsComputed = useMemo(() => {
    return buyRows.map((row) => {
      const mat = materials.find((m) => m.id === row.raw_material_id) ?? null;
      const supportsPack1000 = mat?.unit === 'gram' || mat?.unit === 'ml';
      const rawQty = Number(row.qty) || 0;
      const qtyBase =
        rawQty > 0
          ? supportsPack1000 && row.unit_mode === 'pack1000'
            ? Math.round(rawQty * 1000 * 100) / 100
            : rawQty
          : 0;
      const totalCost = Number(row.total_cost_idr) || 0;
      const unitCost = qtyBase > 0 && totalCost > 0 ? Math.round((totalCost / qtyBase) * 100) / 100 : 0;
      const isValid = Boolean(mat) && qtyBase > 0 && totalCost > 0;
      return {
        row,
        mat,
        supportsPack1000,
        pack1000Short: mat?.unit === 'gram' ? 'kg' : 'liter',
        qtyBase,
        totalCost,
        unitCost,
        isValid,
      };
    });
  }, [buyRows, materials]);

  const validBuyRows = buyRowsComputed.filter((r) => r.isValid);
  const buyGrandTotalIdr = buyRowsComputed.reduce((s, r) => s + (r.isValid ? Math.round(r.totalCost) : 0), 0);
  const lowStockMaterials = useMemo(
    () => materials.filter((m) => m.status !== 'AMAN'),
    [materials]
  );

  // Stock Opname Live Preview Calculations
  const soRows = useMemo(() => {
    const q = soSearch.trim().toLowerCase();
    return materials
      .filter((m) => !q || `${m.code} ${m.name} ${m.category}`.toLowerCase().includes(q))
      .map((m) => {
        const rawInput = soPhysicalMap[m.id];
        const hasInput = rawInput !== undefined && rawInput.trim() !== '';
        const physQty = hasInput ? Math.max(0, Number(rawInput) || 0) : null;
        const diffQty = physQty !== null ? Math.round((physQty - m.current_stock) * 100) / 100 : null;
        const refCost = m.fifo_next_unit_cost ?? m.avg_unit_cost;
        const estVarianceIdr = diffQty !== null ? Math.round(diffQty * refCost) : null;
        return { material: m, hasInput, physQty, diffQty, refCost, estVarianceIdr };
      });
  }, [materials, soPhysicalMap, soSearch]);

  const soFilledCount = soRows.filter((r) => r.hasInput).length;
  const soDiffCount = soRows.filter((r) => r.diffQty !== null && Math.abs(r.diffQty) > 0.001).length;
  const soEstTotalVariance = soRows.reduce((s, r) => s + (r.estVarianceIdr ?? 0), 0);

  // Recipe Draft HPP Live Calculator
  const draftHppPerUnit = useMemo(() => {
    return recipeDraft.reduce((sum, row) => {
      const mat = materials.find((m) => m.id === row.raw_material_id);
      const q = Number(row.qty_per_unit) || 0;
      if (!mat || q <= 0) return sum;
      return sum + Math.round(q * (mat.fifo_next_unit_cost ?? mat.avg_unit_cost));
    }, 0);
  }, [recipeDraft, materials]);

  const openCreateMaterial = () => {
    setEditMat(null);
    setMCode('');
    setMName('');
    setMCategory(dropdownCategories[0] ?? '');
    setMUnit('gram');
    setMMinStock('5000');
    setMOpenStock('0');
    setMOpenCost('0');
    setMatModalOpen(true);
  };

  const openEditMaterial = (m: RawMaterial) => {
    setEditMat(m);
    setMCode(m.code);
    setMName(m.name);
    setMCategory(m.category);
    setMUnit(m.unit);
    setMMinStock(String(m.minimum_stock));
    setMatModalOpen(true);
  };

  const handleSaveMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mBusy) return;
    if (duplicateNameMatch) {
      pushToast({
        type: 'error',
        mode: 'popup',
        title: 'Nama Bahan Baku Duplikat!',
        description: `Bahan baku "${duplicateNameMatch.name}" (${duplicateNameMatch.code}) sudah terdaftar! Gunakan nama lain atau edit bahan yang sudah ada.`,
      });
      return;
    }
    setMBusy(true);
    try {
      if (editMat) {
        await apiRequest(`/api/raw-materials/${editMat.id}`, {
          method: 'PATCH',
          body: {
            name: mName.trim(),
            category: mCategory.trim(),
            unit: mUnit,
            minimum_stock: Number(mMinStock) || 0,
          },
        });
        pushToast({ type: 'success', title: `Bahan baku ${mName.trim()} diperbarui` });
      } else {
        await apiRequest('/api/raw-materials', {
          method: 'POST',
          body: {
            code: mCode.trim().toUpperCase(),
            name: mName.trim(),
            category: mCategory.trim(),
            unit: mUnit,
            minimum_stock: Number(mMinStock) || 0,
            opening_stock: Number(mOpenStock) || 0,
            opening_total_cost_idr: Number(mOpenCost) || 0,
          },
        });
        pushToast({
          type: 'success',
          action: 'create',
          title: `Bahan baku ${mName.trim()} ditambahkan`,
          description: 'Siap masuk Lot FIFO, Resep Produk (BOM), dan Stock Opname.',
        });
      }
      setMatModalOpen(false);
      void loadAll();
    } catch (err) {
      pushToast({
        type: 'error',
        mode: 'popup',
        title:
          err instanceof ApiError && err.code === 'DUPLICATE_RAW_MATERIAL_NAME'
            ? 'Nama Bahan Baku Duplikat!'
            : 'Gagal menyimpan bahan baku',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setMBusy(false);
    }
  };

  const openBuyModal = (matId?: string) => {
    const targetId = matId ?? materials[0]?.id ?? '';
    setBuyDate(today);
    setBuySupplier('');
    setBuyNotes('');
    setBuyRows([makeBuyRow(targetId)]);
    setBuyModalOpen(true);
  };

  const addBuyRow = () => {
    // Auto-pick first material not yet in the invoice for super fast input!
    const usedIds = new Set(buyRows.map((r) => r.raw_material_id));
    const nextMat = materials.find((m) => !usedIds.has(m.id));
    setBuyRows((prev) => [...prev, makeBuyRow(nextMat?.id ?? '')]);
  };

  const prefillLowStockBuyRows = () => {
    if (lowStockMaterials.length === 0) return;
    setBuyRows(lowStockMaterials.slice(0, 15).map((m) => makeBuyRow(m.id)));
  };

  const updateBuyRow = (uid: string, patch: Partial<BuyDraftRow>) => {
    setBuyRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
  };

  const removeBuyRow = (uid: string) => {
    setBuyRows((prev) => (prev.length > 1 ? prev.filter((r) => r.uid !== uid) : prev));
  };

  const handleRecordPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (buyBusy || validBuyRows.length === 0) return;
    setBuyBusy(true);
    try {
      const res = await apiRequest<{
        count: number;
        total_cost_idr: number;
        purchases: Array<{ purchase_no: string; raw_material_name: string; unit_cost_idr: number; unit: string }>;
      }>('/api/raw-materials/purchases/batch', {
        method: 'POST',
        body: {
          purchase_date: buyDate,
          supplier_name: buySupplier.trim() || null,
          notes: buyNotes.trim() || null,
          items: validBuyRows.map((entry) => ({
            raw_material_id: entry.row.raw_material_id,
            qty: entry.qtyBase,
            total_cost_idr: Math.round(entry.totalCost),
            notes: entry.row.item_note.trim() || null,
          })),
        },
      });
      pushToast({
        type: 'success',
        action: 'create',
        title:
          res.count === 1
            ? `Lot FIFO ${res.purchases[0]?.purchase_no} masuk`
            : `${res.count} Lot FIFO Pembelian berhasil dicatat`,
        description: `Total nilai nota ${formatIdr(res.total_cost_idr)} otomatis masuk antrean stok & valuasi FIFO.`,
      });
      setBuyModalOpen(false);
      void loadAll();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mencatat pembelian FIFO',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setBuyBusy(false);
    }
  };

  const handleRecordManualUsage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uBusy || !uMatId) return;
    setUBusy(true);
    try {
      const res = await apiRequest<{ material: RawMaterial }>('/api/raw-materials/usage', {
        method: 'POST',
        body: {
          raw_material_id: uMatId,
          usage_date: uDate,
          usage_type: uType,
          qty: Number(uQty),
          notes: uNotes.trim(),
        },
      });
      pushToast({
        type: 'success',
        title: `Mutasi FIFO ${res.material.name} tercatat`,
        description: `Sisa stok terkini: ${res.material.current_stock.toLocaleString('id-ID')} ${res.material.unit} (${formatIdr(res.material.stock_value_idr)}).`,
      });
      setUsageModalOpen(false);
      void loadAll();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mencatat mutasi bahan baku',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setUBusy(false);
    }
  };

  const handleSubmitStockOpname = async (e: React.FormEvent) => {
    e.preventDefault();
    if (soSubmitting) return;
    const filledItems = materials
      .filter((m) => soPhysicalMap[m.id] !== undefined && soPhysicalMap[m.id].trim() !== '')
      .map((m) => ({
        raw_material_id: m.id,
        physical_qty: Math.max(0, Number(soPhysicalMap[m.id]) || 0),
      }));

    if (filledItems.length === 0) {
      pushToast({
        type: 'error',
        title: 'Belum ada angka fisik yang diisi',
        description: 'Isi minimal 1 kolom Qty Fisik hasil timbang sebelum menyimpan Stock Opname.',
      });
      return;
    }

    setSoSubmitting(true);
    try {
      const res = await apiRequest<{
        adjusted_count: number;
        matched_count: number;
        total_variance_idr: number;
      }>('/api/raw-materials/stock-opname', {
        method: 'POST',
        body: {
          business_date: soDate,
          notes: soNotes.trim() || null,
          items: filledItems,
        },
      });
      const varLabel =
        res.total_variance_idr === 0
          ? 'Tidak ada selisih Rupiah (100% klop).'
          : `Nilai selisih FIFO: ${formatIdr(res.total_variance_idr)}.`;
      pushToast({
        type: 'success',
        title: `Stock Opname Bahan Baku Tersimpan`,
        description: `${res.adjusted_count} bahan disesuaikan, ${res.matched_count} bahan klop. ${varLabel}`,
      });
      setSoPhysicalMap({});
      setSoNotes('');
      void loadAll();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyimpan Stock Opname',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setSoSubmitting(false);
    }
  };

  const handleSaveRecipe = async () => {
    if (!selectedProductId || savingRecipe) return;
    const cleaned = recipeDraft
      .filter((r) => r.raw_material_id && Number(r.qty_per_unit) > 0)
      .map((r) => ({ raw_material_id: r.raw_material_id, qty_per_unit: Number(r.qty_per_unit) }));
    setSavingRecipe(true);
    try {
      const updated = await apiRequest<ProductRecipeSummary>(`/api/recipes/${selectedProductId}`, {
        method: 'PUT',
        body: { items: cleaned },
      });
      pushToast({
        type: 'success',
        title: `Resep ${updated.product_name} tersimpan`,
        description: `Estimasi HPP Bahan FIFO per 1 ${updated.base_unit}: ${formatIdr(updated.hpp_per_unit_idr)}. Otomatis ditarik saat Produksi.`,
      });
      void loadAll();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyimpan resep produk',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setSavingRecipe(false);
    }
  };

  const handleExportReport = async (format: 'pdf' | 'excel', forceDaily = false) => {
    if (exportingFormat) return;
    if (isRangeInvalid) {
      pushToast({
        type: 'error',
        title: 'Rentang tanggal tidak valid',
        description:
          rangeDayCount > 31
            ? 'Periode matriks harian maksimal 1 bulan (31 hari). Potong rentang tanggal terlebih dahulu.'
            : 'Tanggal mulai tidak boleh melebihi tanggal akhir.',
      });
      return;
    }
    setExportingFormat(format);
    const activeGran: RawMaterialReportGranularity = forceDaily ? 'daily' : granularity;
    try {
      await downloadRawMaterialReport({
        month: filterMode === 'month' ? selectedMonth : undefined,
        dateFrom: filterMode === 'range' ? dateFrom : undefined,
        dateTo: filterMode === 'range' ? dateTo : undefined,
        granularity: activeGran,
        format,
      });
      pushToast({
        type: 'success',
        title: `Matriks Bahan Baku 1–31 (${format.toUpperCase()}) diunduh`,
        description:
          format === 'excel'
            ? 'Berisi Sheet Matriks Harian (Qty & Rp), Sheet Rupiah Murni (siap SUM), Sheet Qty Murni, & Lot FIFO.'
            : 'PDF rapi menampilkan setiap tanggal (1–31) lengkap Qty & Value Rupiah FIFO per hari.',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengunduh laporan bahan baku',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const kpis = report?.kpis;
  const filteredRecipes = useMemo(() => {
    const q = recipeSearch.trim().toLowerCase();
    if (!q) return recipes;
    return recipes.filter((r) => `${r.product_name} ${r.sku ?? ''}`.toLowerCase().includes(q));
  }, [recipes, recipeSearch]);

  const activeLogList = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    if (logSubTab === 'usage') {
      const list = report?.usages ?? [];
      if (!q) return list;
      return list.filter((u) =>
        `${u.usage_date} ${u.batch_no ?? ''} ${u.raw_material_name} ${u.product_name ?? ''} ${u.fifo_breakdown ?? ''} ${u.notes ?? ''} ${u.created_by_name}`
          .toLowerCase()
          .includes(q)
      );
    }
    const list = report?.purchases ?? [];
    if (!q) return list;
    return list.filter((p) =>
      `${p.purchase_date} ${p.purchase_no} ${p.raw_material_name} ${p.supplier_name ?? ''} ${p.notes ?? ''} ${p.pic_name}`
        .toLowerCase()
        .includes(q)
    );
  }, [logSubTab, logSearch, report?.usages, report?.purchases]);

  const logTotalPages = Math.max(Math.ceil(activeLogList.length / logPageSize), 1);
  const pagedLogs = activeLogList.slice((logPage - 1) * logPageSize, logPage * logPageSize);
  const selectedRecipeObj = recipes.find((r) => r.product_id === selectedProductId) ?? null;

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[#2A211A] bg-[#1A1613] p-6 text-[#FAF7F2]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#E2C27A]">
              Sistem FIFO (First-In, First-Out) / Terhubung ke Produksi
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[#FAF7F2]">
              Bahan Baku, Lot FIFO &amp; Biaya HPP (Rupiah)
            </h1>
            <p className="max-w-2xl text-xs leading-relaxed text-[#C8BEB3]">
              Bahan yang dibeli lebih dulu otomatis terpakai lebih dulu (<strong className="text-[#FAF7F2]">FIFO</strong>).
              Setiap input Produksi &amp; Stock Opname langsung menghitung biaya Rupiah, loss reject, selisih SO, dan sisa valuasi gudang secara otomatis.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportingFormat !== null || isRangeInvalid}
              onClick={() => void handleExportReport('excel', true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/60 bg-emerald-950/60 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-900/70 disabled:opacity-50"
            >
              <FileSpreadsheet className="h-4 w-4" />
              {exportingFormat === 'excel' ? 'Menyusun Excel...' : 'Download Excel (Tgl 1-31)'}
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null || isRangeInvalid}
              onClick={() => void handleExportReport('pdf', true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-3.5 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
            >
              <FileText className="h-4 w-4" />
              {exportingFormat === 'pdf' ? 'Menyusun PDF...' : 'Download PDF (Tgl 1-31)'}
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {canManage && (
            <button
              type="button"
              onClick={() => openBuyModal()}
              className="group flex items-center justify-between gap-3 rounded-xl bg-[#C9921A] p-4 text-left text-[#1E1A16] transition-colors hover:bg-[#B38014]"
            >
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#1A1613]/15">
                  <ShoppingCart className="h-5 w-5 text-[#1E1A16]" />
                </div>
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide">Catat Pembelian (FIFO)</p>
                  <p className="text-[11px] font-medium text-[#1E1A16]/80">
                    Input banyak bahan sekaligus dalam 1 nota (kg/g + Rp)
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0" />
            </button>
          )}

          {canRecordUsage && (
            <button
              type="button"
              onClick={() => setTab('opname')}
              className="group flex items-center justify-between gap-3 rounded-xl border border-[#3D332B] bg-[#231D18] p-4 text-left text-[#FAF7F2] transition-colors hover:border-[#C9921A] hover:bg-[#2A211A]"
            >
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#2A211A] text-[#E2C27A] ring-1 ring-[#3D332B]">
                  <Scale className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-[#E2C27A]">
                    Stock Opname (SO) Fisik
                  </p>
                  <p className="text-[11px] text-[#C8BEB3]">
                    Input timbangan fisik lalu hitung selisih Rp
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-[#E2C27A]" />
            </button>
          )}

          {canManage && (
            <button
              type="button"
              onClick={openCreateMaterial}
              className="group flex items-center justify-between gap-3 rounded-xl border border-[#3D332B] bg-[#231D18] p-4 text-left text-[#FAF7F2] transition-colors hover:border-[#C9921A] hover:bg-[#2A211A]"
            >
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#2A211A] text-[#C8BEB3] ring-1 ring-[#3D332B]">
                  <PackagePlus className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-xs font-extrabold uppercase tracking-wide">Tambah Bahan Baru</p>
                  <p className="text-[11px] text-zinc-400">
                    Daftar bahan baru, satuan &amp; batas aman
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-zinc-300 transition group-hover:translate-x-0.5" />
            </button>
          )}
        </div>
      </div>

      {/* 5 Executive Financial KPI Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-[#E8E4DA] bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">Valuasi Sisa FIFO</span>
            <Wallet className="h-4 w-4 text-[#C48B11]" />
          </div>
          <p className="mt-1.5 font-mono text-lg font-extrabold text-[#141619] tabular-nums">
            {formatIdr(kpis?.total_stock_value_idr ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">
            {kpis?.total_materials ?? materials.length} bahan ·{' '}
            <span className={(kpis?.low_or_minus_count ?? 0) > 0 ? 'font-bold text-rose-600' : 'font-semibold text-emerald-600'}>
              {kpis?.low_or_minus_count ?? 0} warning
            </span>
          </p>
        </div>

        <div className="rounded-2xl border border-[#E8E4DA] bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">Pembelian Periode</span>
            <ShoppingCart className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-1.5 font-mono text-lg font-extrabold text-emerald-700 tabular-nums">
            {formatIdr(kpis?.period_purchase_idr ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">{report?.purchases.length ?? 0} lot pembelian masuk</p>
        </div>

        <div className="rounded-2xl border border-[#E8E4DA] bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">Pemakaian Produksi</span>
            <Layers className="h-4 w-4 text-[#141619]" />
          </div>
          <p className="mt-1.5 font-mono text-lg font-extrabold text-[#141619] tabular-nums">
            {formatIdr(kpis?.period_usage_idr ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">Biaya bahan terpakai (FIFO)</p>
        </div>

        <div className="rounded-2xl border border-[#E8E4DA] bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">Loss Reject QC</span>
            <AlertTriangle className="h-4 w-4 text-rose-600" />
          </div>
          <p className="mt-1.5 font-mono text-lg font-extrabold text-rose-600 tabular-nums">
            {formatIdr(kpis?.period_reject_cost_idr ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">Bahan terbuang di reject</p>
        </div>

        <div className="rounded-2xl border border-[#E8E4DA] bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-400">Selisih / Susut SO</span>
            <Scale className="h-4 w-4 text-[#C48B11]" />
          </div>
          <p
            className={`mt-1.5 font-mono text-lg font-extrabold tabular-nums ${
              (kpis?.period_so_variance_idr ?? 0) < 0
                ? 'text-rose-600'
                : (kpis?.period_so_variance_idr ?? 0) > 0
                  ? 'text-emerald-700'
                  : 'text-[#141619]'
            }`}
          >
            {formatIdr(kpis?.period_so_variance_idr ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-zinc-500">Minus = susut · Plus = surplus</p>
        </div>
      </div>

      {/* Navigation Tabs + Period Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap rounded-xl border border-[#E5E0D5] bg-white p-1 shadow-2xs">
          {[
            { id: 'stock' as const, label: 'Stok & Lot FIFO', icon: Layers },
            { id: 'matrix' as const, label: 'Tabel Matriks per Tanggal', icon: Calendar },
            { id: 'opname' as const, label: 'Stock Opname (SO)', icon: ClipboardCheck },
            { id: 'recipes' as const, label: 'Resep Kue (BOM)', icon: BookOpen },
            { id: 'logs' as const, label: 'Riwayat FIFO', icon: History },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                  tab === t.id
                    ? 'bg-[#141619] text-[#F4C954] shadow-2xs'
                    : 'text-zinc-600 hover:bg-[#FAF9F5]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" /> {t.label}
              </button>
            );
          })}
        </div>

        {/* Global Month / Date Range Selector */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E5E0D5] bg-white px-3 py-1.5 text-xs">
          <div className="inline-flex rounded-lg bg-[#F4F2EC] p-0.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setFilterMode('month')}
              className={`rounded-md px-2.5 py-1 ${
                filterMode === 'month' ? 'bg-[#141619] text-[#F4C954]' : 'text-zinc-600'
              }`}
            >
              Bulan
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('range')}
              className={`rounded-md px-2.5 py-1 ${
                filterMode === 'range' ? 'bg-[#141619] text-[#F4C954]' : 'text-zinc-600'
              }`}
            >
              Rentang
            </button>
          </div>
          {filterMode === 'month' ? (
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] px-2.5 py-1 font-mono text-xs font-bold text-[#141619] outline-none focus:border-[#D99B16]"
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] px-2 py-1 font-mono text-xs font-bold text-[#141619]"
              />
              <span className="text-zinc-400">s/d</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] px-2 py-1 font-mono text-xs font-bold text-[#141619]"
              />
              <span
                className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-extrabold ${
                  isRangeInvalid
                    ? 'bg-rose-100 text-rose-700'
                    : 'bg-[#FDF8E8] text-[#9A6B08]'
                }`}
              >
                {rangeDayCount > 0 ? `${rangeDayCount} hr` : 'Invalid'}
                {granularity === 'daily' ? ' / maks 31' : ''}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: STOK & LOT FIFO (WITH EXPANDABLE FIFO BATCH LAYERS)           */}
      {/* =================================================================== */}
      {tab === 'stock' && (
        <div className="overflow-hidden rounded-2xl border border-[#E8E4DA] bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFECE4] bg-[#FAF9F5] px-5 py-3.5">
            <SearchInput
              value={search}
              onChange={(v) => {
                setSearch(v);
                setStockPage(1);
              }}
              placeholder="Cari kode atau nama bahan baku..."
              className="w-full sm:w-80"
              resultCount={filteredMaterials.length}
            />
            <div className="flex flex-wrap items-center gap-2">
              <SingleSelect
                ariaLabel="Filter kategori bahan baku"
                value={catFilter}
                onChange={(v) => {
                  setCatFilter(v);
                  setStockPage(1);
                }}
                prefixLabel="Kategori"
                className="min-w-[185px]"
                options={[
                  { value: '', label: 'Semua Kategori' },
                  ...dropdownCategories.map((c) => ({ value: c, label: c, dotColor: 'gold' as const })),
                ]}
              />
              <SingleSelect
                ariaLabel="Filter status stok bahan"
                value={statusFilter}
                onChange={(v) => {
                  setStatusFilter(v);
                  setStockPage(1);
                }}
                prefixLabel="Status"
                className="min-w-[165px]"
                options={[
                  { value: '', label: 'Semua Status' },
                  { value: 'AMAN', label: 'AMAN', dotColor: 'emerald' },
                  { value: 'MENIPIS', label: 'MENIPIS', dotColor: 'amber' },
                  { value: 'HABIS', label: 'HABIS', dotColor: 'rose' },
                  { value: 'MINUS', label: 'MINUS', dotColor: 'rose' },
                ]}
              />
              {canRecordUsage && (
                <button
                  type="button"
                  onClick={() => {
                    setUMatId(materials[0]?.id ?? '');
                    setUDate(today);
                    setUType('manual_out');
                    setUQty('');
                    setUNotes('');
                    setUsageModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 text-xs font-bold text-[#141619] hover:bg-[#FDF8E8]"
                >
                  <TrendingDown className="h-3.5 w-3.5 text-[#C48B11]" /> Mutasi Manual
                </button>
              )}
            </div>
          </div>

          {loading && materials.length === 0 ? (
            <p className="p-8 text-center text-xs text-zinc-400">Memuat data bahan baku FIFO...</p>
          ) : pagedMaterials.length === 0 ? (
            <EmptyState
              title="Belum ada bahan baku yang cocok"
              description="Tambahkan bahan baku baru atau ubah filter pencarian Anda."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#EFECE4] bg-[#FAF9F5] text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                    <tr>
                      <th className="px-4 py-3">Kode &amp; Bahan Baku</th>
                      <th className="px-4 py-3">Kesehatan Stok</th>
                      <th className="px-4 py-3 text-right">Sisa Stok</th>
                      <th className="px-4 py-3 text-right">Harga FIFO Berikutnya</th>
                      <th className="px-4 py-3 text-right">Valuasi Sisa FIFO (Rp)</th>
                      <th className="px-4 py-3">Lot Aktif</th>
                      <th className="px-4 py-3">Status</th>
                      {canManage && <th className="px-4 py-3 text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1EEE7]">
                    {pagedMaterials.map((m) => {
                      const lots = m.fifo_lots ?? [];
                      const isExpanded = expandedMatId === m.id;
                      const barColor =
                        m.status === 'AMAN'
                          ? 'bg-emerald-500'
                          : m.status === 'MENIPIS'
                            ? 'bg-amber-500'
                            : 'bg-rose-500';
                      return (
                        <React.Fragment key={m.id}>
                          <tr>
                            <td className="px-4 py-3">
                              <p className="font-bold text-[#141619]">{m.name}</p>
                              <p className="font-mono text-[10px] text-zinc-400">
                                {m.code} · {m.category}
                              </p>
                            </td>
                            <td className="w-40 px-4 py-3">
                              <ProgressBar
                                value={Math.max(0, m.current_stock)}
                                max={Math.max(m.minimum_stock * 2, m.current_stock, 1)}
                                colorClass={barColor}
                              />
                              <p className="mt-1 font-mono text-[10px] text-zinc-400">
                                Min: {m.minimum_stock.toLocaleString('id-ID')} {m.unit}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-extrabold tabular-nums">
                              <span className={m.current_stock < 0 ? 'text-rose-600' : 'text-[#141619]'}>
                                {m.current_stock.toLocaleString('id-ID')}
                              </span>{' '}
                              <span className="text-[10px] font-normal text-zinc-400">{m.unit}</span>
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-semibold text-[#A6740A] tabular-nums">
                              {formatIdr(m.fifo_next_unit_cost ?? m.avg_unit_cost)}
                              <span className="text-[10px] text-zinc-400">/{m.unit}</span>
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-extrabold text-[#141619] tabular-nums">
                              {formatIdr(m.stock_value_idr)}
                            </td>
                            <td className="px-4 py-3">
                              <button
                                type="button"
                                onClick={() => setExpandedMatId(isExpanded ? null : m.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] px-2.5 py-1 text-[11px] font-bold text-[#141619] hover:border-[#E8B229] hover:bg-[#FDF8E8]"
                              >
                                {lots.length} Lot
                                {isExpanded ? (
                                  <ChevronUp className="h-3 w-3 text-[#C48B11]" />
                                ) : (
                                  <ChevronDown className="h-3 w-3 text-zinc-400" />
                                )}
                              </button>
                            </td>
                            <td className="px-4 py-3">
                              <RawMaterialStatusBadge status={m.status} />
                            </td>
                            {canManage && (
                              <td className="px-4 py-3 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openBuyModal(m.id)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[#EDD388] bg-[#FDF8E8] px-2.5 py-1 text-[11px] font-bold text-[#9A6B08] hover:bg-[#F9ECC3]"
                                  >
                                    <ShoppingCart className="h-3 w-3" /> Beli
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openEditMaterial(m)}
                                    className="rounded-lg border border-[#E5E0D5] p-1.5 text-zinc-600 hover:bg-[#FAF9F5]"
                                    title="Edit bahan baku"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                          {isExpanded && (
                            <tr className="bg-[#FAF9F5]">
                              <td colSpan={canManage ? 8 : 7} className="px-6 py-3.5">
                                <div className="rounded-xl border border-[#E8E4DA] bg-white p-3.5">
                                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                                    Antrean Lot FIFO Aktif: {m.name} (Urutan teratas dipakai lebih dulu)
                                  </p>
                                  {lots.length === 0 ? (
                                    <p className="mt-2 text-xs italic text-zinc-400">
                                      Tidak ada lot FIFO tersisa (stok 0 atau minus). Catat pembelian baru untuk membuka lot FIFO baru.
                                    </p>
                                  ) : (
                                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                      {lots.map((lot, lIdx) => (
                                        <div
                                          key={lot.purchase_id}
                                          className={`rounded-xl border p-3 text-xs ${
                                            lIdx === 0
                                              ? 'border-[#EDD388] bg-[#FDF8E8]/80'
                                              : 'border-[#E8E4DA] bg-[#FAF9F5]'
                                          }`}
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-[11px] font-extrabold text-[#141619]">
                                              #{lIdx + 1} · {lot.purchase_no}
                                            </span>
                                            {lIdx === 0 && (
                                              <span className="rounded-full bg-[#141619] px-2 py-0.2 text-[9px] font-bold text-[#F4C954]">
                                                DIPAKAI DULU
                                              </span>
                                            )}
                                          </div>
                                          <p className="mt-1 text-[10px] text-zinc-500">
                                            Tgl: {formatJakartaDate(lot.purchase_date)} · {lot.supplier_name || 'Supplier'}
                                          </p>
                                          <div className="mt-2 flex items-baseline justify-between font-mono">
                                            <span className="font-extrabold text-[#141619]">
                                              {lot.remaining_qty.toLocaleString('id-ID')} / {lot.initial_qty.toLocaleString('id-ID')} {m.unit}
                                            </span>
                                            <span className="font-bold text-[#A6740A]">
                                              @ {formatIdr(lot.unit_cost_idr)}
                                            </span>
                                          </div>
                                          <p className="mt-1 font-mono text-[11px] font-extrabold text-emerald-700">
                                            Nilai Sisa: {formatIdr(lot.remaining_value_idr)}
                                          </p>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={stockPage}
                totalPages={stockTotalPages}
                total={filteredMaterials.length}
                pageSize={stockPageSize}
                onPageChange={setStockPage}
                onPageSizeChange={setStockPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* Inline Range Guard Alert (Max 31 Days for Daily Matrix) */}
      {isRangeInvalid && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>
              {rangeDayCount > 31 ? (
                <>
                  Rentang tanggal yang dipilih <strong>{rangeDayCount} hari</strong>. Matriks harian maksimal{' '}
                  <strong>1 bulan (31 hari)</strong> agar tabel tanggal 1–31 tetap presisi &amp; mudah dibaca.
                </>
              ) : (
                <>Tanggal mulai tidak boleh lebih besar dari tanggal akhir.</>
              )}
            </span>
          </div>
          {rangeDayCount > 31 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={clampRangeTo31Days}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-rose-700"
              >
                Potong Maks 31 Hari
              </button>
              <button
                type="button"
                onClick={() => setGranularity('weekly')}
                className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-100"
              >
                Ubah ke Per Minggu
              </button>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: TABEL MATRIKS PEMAKAIAN PER TANGGAL (KALENDER 1–31 + RP)     */}
      {/* =================================================================== */}
      {tab === 'matrix' && report && (() => {
        const visibleColumns = matrixOnlyActive
          ? report.matrix.columns.filter((c) => c.has_activity)
          : report.matrix.columns;
        const displayCols = visibleColumns.length > 0 ? visibleColumns : report.matrix.columns;
        const isSameMonthDaily =
          granularity === 'daily' && report.date_from.slice(0, 7) === report.date_to.slice(0, 7);
        const mQuery = matrixSearch.trim().toLowerCase();
        const filteredMatrixRows = mQuery
          ? report.matrix.rows.filter((r) => `${r.code} ${r.name} ${r.unit}`.toLowerCase().includes(mQuery))
          : report.matrix.rows;

        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E8E4DA] bg-white p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-bold text-zinc-500">Kolom:</span>
              <div className="inline-flex rounded-xl border border-[#E5E0D5] bg-[#FAF9F5] p-1">
                {[
                  { id: 'daily' as const, label: 'Per Tanggal (1–31)' },
                  { id: 'weekly' as const, label: 'Per Minggu' },
                  { id: 'monthly' as const, label: 'Per Bulan' },
                ].map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGranularity(g.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                      granularity === g.id
                        ? 'bg-[#141619] text-[#F4C954]'
                        : 'text-zinc-600 hover:bg-white'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>

              {/* Quick Period Presets (Max 1 Month / 31 Days) */}
              <div className="flex flex-wrap items-center gap-1">
                {[
                  { id: 'month' as const, label: '1 Bulan Penuh' },
                  { id: '7d' as const, label: '7 Hari' },
                  { id: '14d' as const, label: '14 Hari' },
                  { id: '30d' as const, label: '30 Hari' },
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyQuickPreset(p.id)}
                    className="rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] px-2.5 py-1 text-[11px] font-bold text-zinc-700 transition hover:border-[#E6AE24] hover:bg-[#FDF8E8] hover:text-[#141619]"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {granularity === 'daily' && (
                <div className="inline-flex rounded-xl border border-[#E5E0D5] bg-[#FAF9F5] p-0.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setMatrixOnlyActive(false)}
                    className={`rounded-lg px-2.5 py-1.5 transition ${
                      !matrixOnlyActive ? 'bg-[#141619] text-[#F4C954]' : 'text-zinc-600 hover:bg-white'
                    }`}
                  >
                    Semua Tgl ({report.matrix.columns.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMatrixOnlyActive(true)}
                    className={`rounded-lg px-2.5 py-1.5 transition ${
                      matrixOnlyActive ? 'bg-[#141619] text-[#F4C954]' : 'text-zinc-600 hover:bg-white'
                    }`}
                  >
                    Tgl Aktif ({report.active_column_count})
                  </button>
                </div>
              )}
              <button
                type="button"
                disabled={exportingFormat !== null || isRangeInvalid}
                onClick={() => void handleExportReport('pdf')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-4 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
              >
                <FileText className="h-4 w-4" />
                {exportingFormat === 'pdf' ? 'Menyusun PDF...' : 'Download PDF Matriks'}
              </button>
              <button
                type="button"
                disabled={exportingFormat !== null || isRangeInvalid}
                onClick={() => void handleExportReport('excel')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
              >
                <FileSpreadsheet className="h-4 w-4" />
                {exportingFormat === 'excel' ? 'Menyusun Excel...' : 'Download Excel (.xls)'}
              </button>
            </div>
          </div>

          {/* Spreadsheet-style Full Calendar Cross-Tab Matrix Table (1..30/31) */}
          <div className="overflow-hidden rounded-2xl border border-[#E8E4DA] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFECE4] bg-[#FAF9F5] px-5 py-3.5">
              <div>
                <h2 className="text-sm font-extrabold text-[#141619]">
                  Matriks Pemakaian Bahan Baku{' '}
                  {granularity === 'daily'
                    ? `Kalender (${report.date_from} s/d ${report.date_to} · ${report.day_count} Hari)`
                    : granularity === 'weekly'
                      ? 'Per Minggu'
                      : 'Per Bulan'}{' '}
                  (FIFO)
                </h2>
                <p className="text-[11px] text-zinc-500">
                  Urutan tanggal {isSameMonthDaily ? '1 s/d ' + report.day_count : 'kalender penuh'} di baris atas menampilkan langsung <strong>Qty dipakai</strong> &amp; <strong>Value Rupiah (Rp) FIFO</strong> per hari. Excel berisi tab Qty+Rp, Rupiah Murni (siap SUM), &amp; Qty Murni.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SearchInput
                  value={matrixSearch}
                  onChange={setMatrixSearch}
                  placeholder="Cari kode atau nama bahan..."
                  className="w-full sm:w-64"
                  resultCount={filteredMatrixRows.length}
                />
                <span className="rounded-full border border-[#EDD388] bg-[#FDF8E8] px-3 py-1 font-mono text-[10px] font-extrabold text-[#9A6B08]">
                  {displayCols.length} Kolom · {report.active_column_count} Tgl Ada Produksi
                </span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b-2 border-[#E6AE24] bg-[#1B1D22] text-[10px] font-bold uppercase tracking-wider text-white">
                    <th className="sticky left-0 z-10 min-w-[200px] bg-[#1B1D22] px-4 py-3 text-[#F4C954]">
                      Bahan Baku
                    </th>
                    {displayCols.map((col) => (
                      <th
                        key={col.key}
                        className={`whitespace-nowrap border-l border-white/10 px-2.5 py-2.5 text-right ${
                          granularity === 'daily' ? 'min-w-[88px]' : 'min-w-[115px]'
                        } ${col.has_activity ? 'bg-[#252219]' : ''}`}
                        title={col.label}
                      >
                        <div className="flex flex-col items-end">
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-extrabold">
                            {col.has_activity && (
                              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#F4C954]" />
                            )}
                            {isSameMonthDaily && col.day_num ? `Tgl ${col.day_num}` : col.short_label}
                          </span>
                          {col.weekday_short && (
                            <span className="text-[9px] font-medium normal-case text-zinc-400">
                              {col.weekday_short}
                            </span>
                          )}
                        </div>
                      </th>
                    ))}
                    <th className="min-w-[130px] whitespace-nowrap border-l border-white/15 bg-[#141619] px-3 py-3 text-right text-[#F4C954]">
                      Total Pakai
                    </th>
                    <th className="min-w-[115px] whitespace-nowrap border-l border-white/10 px-3 py-3 text-right">
                      Selisih SO
                    </th>
                    <th className="min-w-[135px] whitespace-nowrap border-l border-white/15 bg-[#141619] px-3 py-3 text-right text-[#F4C954]">
                      Sisa Akhir (FIFO)
                    </th>
                    <th className="px-3 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFECE4]">
                  {filteredMatrixRows.map((row, idx) => (
                    <tr key={row.raw_material_id} className={idx % 2 === 1 ? 'bg-[#FAF9F5]/80' : 'bg-white'}>
                      <td
                        className={`sticky left-0 z-10 border-r border-[#EFECE4] px-4 py-3 ${
                          idx % 2 === 1 ? 'bg-[#FAF9F5]' : 'bg-white'
                        }`}
                      >
                        <p className="font-bold text-[#141619]">{row.name}</p>
                        <p className="font-mono text-[10px] text-zinc-400">
                          {row.code} · {row.unit}
                        </p>
                      </td>
                      {displayCols.map((col) => {
                        const cell = row.cells[col.key];
                        return (
                          <td
                            key={col.key}
                            className={`border-l border-[#F1EEE7] px-2.5 py-2.5 text-right font-mono tabular-nums ${
                              cell ? 'bg-[#FDF8E8]/35' : ''
                            }`}
                          >
                            {cell ? (
                              <div>
                                <p className="text-[11px] font-extrabold text-[#141619]">
                                  {cell.qty.toLocaleString('id-ID')}
                                </p>
                                <p className="text-[10px] font-bold text-[#A6740A]">
                                  {formatIdr(cell.cost_idr)}
                                </p>
                              </div>
                            ) : (
                              <span className="text-zinc-300">-</span>
                            )}
                          </td>
                        );
                      })}
                      <td className="border-l border-[#E8E4DA] bg-[#FDF8E8]/50 px-3 py-2.5 text-right font-mono tabular-nums">
                        <p className="font-extrabold text-[#141619]">{formatIdr(row.total_cost_idr)}</p>
                        <p className="text-[10px] text-zinc-500">
                          {row.total_qty.toLocaleString('id-ID')} {row.unit}
                        </p>
                      </td>
                      <td className="border-l border-[#F1EEE7] px-3 py-2.5 text-right font-mono font-bold tabular-nums">
                        {row.so_variance_idr !== 0 ? (
                          <span className={row.so_variance_idr < 0 ? 'text-rose-600' : 'text-emerald-700'}>
                            {row.so_variance_idr > 0 ? `+${formatIdr(row.so_variance_idr)}` : formatIdr(row.so_variance_idr)}
                          </span>
                        ) : (
                          <span className="text-zinc-300">-</span>
                        )}
                      </td>
                      <td className="border-l border-[#E8E4DA] px-3 py-2.5 text-right font-mono tabular-nums">
                        <p className="font-extrabold text-[#141619]">{formatIdr(row.remaining_value_idr)}</p>
                        <p
                          className={`text-[10px] font-semibold ${
                            row.remaining_stock < 0 ? 'text-rose-600' : 'text-zinc-500'
                          }`}
                        >
                          {row.remaining_stock.toLocaleString('id-ID')} {row.unit}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <RawMaterialStatusBadge status={row.status} />
                      </td>
                    </tr>
                  ))}

                  {/* Bottom TOTAL BIAYA / TANGGAL Row */}
                  <tr className="border-t-2 border-[#E6AE24] bg-[#FDF8E8] font-extrabold text-[#111214]">
                    <td className="sticky left-0 z-10 border-r border-[#EDD388] bg-[#FDF8E8] px-4 py-3 text-[11px] uppercase tracking-wider">
                      TOTAL BIAYA (RP)
                    </td>
                    {displayCols.map((col) => {
                      const colVal = report.matrix.col_totals[col.key] ?? 0;
                      return (
                        <td
                          key={col.key}
                          className="border-l border-[#EDD388]/60 px-2.5 py-3 text-right font-mono text-[11px] tabular-nums"
                        >
                          {colVal > 0 ? (
                            <span className="text-[#111214]">{formatIdr(colVal)}</span>
                          ) : (
                            <span className="font-normal text-zinc-400">-</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="border-l border-[#EDD388] px-3 py-3 text-right font-mono text-xs tabular-nums">
                      {formatIdr(report.kpis.period_usage_idr)}
                    </td>
                    <td className="border-l border-[#EDD388]/60 px-3 py-3 text-right font-mono text-xs tabular-nums">
                      <span
                        className={
                          report.kpis.period_so_variance_idr < 0
                            ? 'text-rose-700'
                            : report.kpis.period_so_variance_idr > 0
                              ? 'text-emerald-800'
                              : ''
                        }
                      >
                        {formatIdr(report.kpis.period_so_variance_idr)}
                      </span>
                    </td>
                    <td className="border-l border-[#EDD388] px-3 py-3 text-right font-mono text-xs text-emerald-800 tabular-nums">
                      {formatIdr(report.kpis.total_stock_value_idr)}
                    </td>
                    <td className="px-3 py-3 text-center text-[10px] text-[#A6740A]">FIFO</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
        );
      })()}

      {/* =================================================================== */}
      {/* TAB 3: STOCK OPNAME (SO) BAHAN BAKU DENGAN NILAI SELISIH RUPIAH FIFO */}
      {/* =================================================================== */}
      {tab === 'opname' && (
        <form onSubmit={handleSubmitStockOpname} className="space-y-4">
          <div className="rounded-2xl border border-[#E8E4DA] bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#EDD388] bg-[#FDF8E8] px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-[#9A6B08]">
                  <Scale className="h-3 w-3" /> STOCK OPNAME (SO) BAHAN BAKU · VALUASI FIFO OTOMATIS
                </span>
                <h2 className="mt-1.5 text-base font-extrabold text-[#141619]">
                  Input Hasil Timbangan Fisik Gudang Bahan Baku
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Isi angka fisik hasil cek gudang. Jika kurang dari sistem (susut), sistem memotong lot FIFO tertua &amp; mencatat nilai selisih Rupiah terpisah di laporan.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="rounded-xl border border-[#E8E4DA] bg-[#FAF9F5] px-3.5 py-2 text-right">
                  <p className="text-[10px] font-bold uppercase text-zinc-400">Est. Selisih SO (Rp)</p>
                  <p
                    className={`font-mono text-sm font-extrabold tabular-nums ${
                      soEstTotalVariance < 0
                        ? 'text-rose-600'
                        : soEstTotalVariance > 0
                          ? 'text-emerald-700'
                          : 'text-[#141619]'
                    }`}
                  >
                    {soEstTotalVariance > 0 ? `+${formatIdr(soEstTotalVariance)}` : formatIdr(soEstTotalVariance)}
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={soSubmitting || soFilledCount === 0 || !canRecordUsage}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-5 py-2.5 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {soSubmitting
                    ? 'Menyimpan SO...'
                    : `Simpan SO (${soFilledCount} bahan · ${soDiffCount} selisih)`}
                </button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[#EFECE4] pt-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-bold text-zinc-700">Tanggal Stock Opname *</label>
                <input
                  type="date"
                  required
                  value={soDate}
                  onChange={(e) => setSoDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-[#FAF9F5] px-3 py-2 font-mono text-xs font-bold text-[#141619]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-zinc-700">Catatan SO (Opsional)</label>
                <input
                  type="text"
                  value={soNotes}
                  onChange={(e) => setSoNotes(e.target.value)}
                  placeholder="Contoh: SO Mingguan Chiller & Gudang Kering"
                  className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 text-xs text-[#141619]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-zinc-700">Cari Bahan Baku</label>
                <SearchInput
                  value={soSearch}
                  onChange={setSoSearch}
                  placeholder="Cari kode atau nama bahan baku..."
                  className="mt-1"
                  resultCount={soRows.length}
                />
              </div>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#E8E4DA] bg-white">
            <div className="flex items-center justify-between border-b border-[#EFECE4] bg-[#FAF9F5] px-5 py-3">
              <p className="text-xs font-bold text-zinc-600">
                Daftar Bahan Baku ({soRows.length}): kosongkan kolom fisik jika bahan belum dicek hari ini.
              </p>
              <button
                type="button"
                onClick={() => {
                  const next: Record<string, string> = {};
                  for (const m of materials) {
                    next[m.id] = String(Math.max(0, m.current_stock));
                  }
                  setSoPhysicalMap(next);
                }}
                className="rounded-lg border border-[#DDD7C9] bg-white px-3 py-1.5 text-[11px] font-bold text-[#141619] hover:bg-[#FDF8E8]"
              >
                Isi Semua Sesuai Sistem
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#EFECE4] bg-[#FAF9F5] text-[10px] font-bold uppercase text-zinc-500">
                  <tr>
                    <th className="px-4 py-3">Bahan Baku</th>
                    <th className="px-4 py-3 text-right">Stok Sistem</th>
                    <th className="px-4 py-3 text-right">Harga FIFO</th>
                    <th className="w-52 px-4 py-3 text-center">Qty Fisik (Hasil Timbang)</th>
                    <th className="px-4 py-3 text-right">Selisih Qty</th>
                    <th className="px-4 py-3 text-right">Nilai Selisih (Rp)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1EEE7]">
                  {soRows.map(({ material: m, hasInput, diffQty, refCost, estVarianceIdr }) => (
                    <tr key={m.id} className={hasInput ? 'bg-[#FDF8E8]/35' : ''}>
                      <td className="px-4 py-3">
                        <p className="font-bold text-[#141619]">{m.name}</p>
                        <p className="font-mono text-[10px] text-zinc-400">
                          {m.code} · {m.category}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-[#141619] tabular-nums">
                        {m.current_stock.toLocaleString('id-ID')}{' '}
                        <span className="text-[10px] font-normal text-zinc-400">{m.unit}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-zinc-500 tabular-nums">
                        {formatIdr(refCost)}/{m.unit}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            disabled={!canRecordUsage}
                            value={soPhysicalMap[m.id] ?? ''}
                            onChange={(e) =>
                              setSoPhysicalMap((prev) => ({ ...prev, [m.id]: e.target.value }))
                            }
                            placeholder={`Fisik (${m.unit})`}
                            className="w-28 rounded-xl border border-[#DDD7C9] bg-white px-3 py-1.5 text-right font-mono text-xs font-extrabold text-[#141619] outline-none focus:border-[#D99B16] focus:ring-2 focus:ring-[#E8B229]/20"
                          />
                          <button
                            type="button"
                            disabled={!canRecordUsage}
                            onClick={() =>
                              setSoPhysicalMap((prev) => ({
                                ...prev,
                                [m.id]: String(Math.max(0, m.current_stock)),
                              }))
                            }
                            className="rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] px-2 py-1.5 text-[10px] font-bold text-zinc-600 hover:border-[#E8B229] hover:text-[#9A6B08]"
                            title="Samakan dengan stok sistem"
                          >
                            Klop
                          </button>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-extrabold tabular-nums">
                        {diffQty === null ? (
                          <span className="text-zinc-300">-</span>
                        ) : diffQty === 0 ? (
                          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                            Sesuai (0)
                          </span>
                        ) : (
                          <span className={diffQty < 0 ? 'text-rose-600' : 'text-emerald-700'}>
                            {diffQty > 0 ? `+${diffQty.toLocaleString('id-ID')}` : diffQty.toLocaleString('id-ID')}{' '}
                            {m.unit}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-extrabold tabular-nums">
                        {estVarianceIdr === null ? (
                          <span className="text-zinc-300">-</span>
                        ) : estVarianceIdr === 0 ? (
                          <span className="text-zinc-400">Rp 0</span>
                        ) : (
                          <span className={estVarianceIdr < 0 ? 'text-rose-600' : 'text-emerald-700'}>
                            {estVarianceIdr > 0 ? `+${formatIdr(estVarianceIdr)}` : formatIdr(estVarianceIdr)}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </form>
      )}

      {/* =================================================================== */}
      {/* TAB 4: RESEP / BOM PER PRODUK KUE                                   */}
      {/* =================================================================== */}
      {tab === 'recipes' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="overflow-hidden rounded-2xl border border-[#E8E4DA] bg-white lg:col-span-5">
            <div className="space-y-2.5 border-b border-[#EFECE4] bg-[#FAF9F5] px-4 py-3.5">
              <div>
                <h2 className="text-sm font-extrabold text-[#141619]">Pilih Produk Kue ({recipes.length})</h2>
                <p className="text-[11px] text-zinc-500">
                  Takaran per 1 pcs otomatis memotong lot FIFO bahan baku saat input Produksi.
                </p>
              </div>
              <SearchInput
                value={recipeSearch}
                onChange={setRecipeSearch}
                placeholder="Cari nama kue atau SKU..."
                resultCount={filteredRecipes.length}
              />
            </div>
            <div className="divide-y divide-[#F1EEE7]">
              {filteredRecipes.map((r) => {
                const active = r.product_id === selectedProductId;
                return (
                  <button
                    key={r.product_id}
                    type="button"
                    onClick={() => handleSelectRecipeProduct(r.product_id)}
                    className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition ${
                      active ? 'bg-[#FDF8E8] ring-1 ring-inset ring-[#E8B229]/50' : 'hover:bg-[#FAF9F5]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {r.image_url && (
                        <img
                          src={r.image_url}
                          alt={r.product_name}
                          className="h-10 w-10 shrink-0 rounded-xl border border-[#E8E4DA] object-cover"
                        />
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-xs font-extrabold text-[#141619]">{r.product_name}</p>
                        <p className="font-mono text-[10px] text-zinc-500">
                          {r.sku ?? '-'} · {r.items.length} bahan baku
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono text-xs font-extrabold text-[#A6740A] tabular-nums">
                        {formatIdr(r.hpp_per_unit_idr)}
                      </p>
                      <p className="text-[10px] text-zinc-400">HPP / {r.base_unit}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#E8E4DA] bg-white lg:col-span-7">
            {selectedRecipeObj ? (
              <div className="flex h-full flex-col">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFECE4] bg-[#FAF9F5] px-5 py-4">
                  <div className="flex items-center gap-3">
                    {selectedRecipeObj.image_url && (
                      <img
                        src={selectedRecipeObj.image_url}
                        alt={selectedRecipeObj.product_name}
                        className="h-12 w-12 rounded-xl border border-[#E8E4DA] object-cover"
                      />
                    )}
                    <div>
                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                        RESEP / BOM PER 1 {selectedRecipeObj.base_unit.toUpperCase()}
                      </p>
                      <h2 className="text-base font-extrabold text-[#141619]">
                        {selectedRecipeObj.product_name}
                      </h2>
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#EDD388] bg-[#FDF8E8] px-3.5 py-2 text-right">
                    <p className="text-[10px] font-bold uppercase text-[#A6740A]">Est. HPP Bahan (FIFO)</p>
                    <p className="font-mono text-base font-extrabold text-[#141619] tabular-nums">
                      {formatIdr(draftHppPerUnit)}
                      <span className="text-[11px] font-normal text-zinc-500"> / {selectedRecipeObj.base_unit}</span>
                    </p>
                  </div>
                </div>

                <div className="flex-1 space-y-2.5 p-5">
                  {recipeDraft.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-[#DDD7C9] p-6 text-center text-xs text-zinc-400">
                      Produk ini belum memiliki takaran bahan baku. Klik &ldquo;+ Tambah Bahan ke Resep&rdquo; di bawah.
                    </p>
                  ) : (
                    recipeDraft.map((row, idx) => {
                      const mat = materials.find((m) => m.id === row.raw_material_id);
                      const subCost = mat
                        ? Math.round((Number(row.qty_per_unit) || 0) * (mat.fifo_next_unit_cost ?? mat.avg_unit_cost))
                        : 0;
                      return (
                        <div
                          key={idx}
                          className="grid grid-cols-1 gap-2 rounded-xl border border-[#E8E4DA] bg-[#FAF9F5] p-3 sm:grid-cols-12 sm:items-center"
                        >
                          <div className="sm:col-span-6">
                            <SearchableSelect
                              disabled={!canEditRecipe}
                              value={row.raw_material_id}
                              onChange={(val) =>
                                setRecipeDraft((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, raw_material_id: val } : x))
                                )
                              }
                              placeholder="Pilih bahan baku..."
                              options={materials.map((m) => ({
                                value: m.id,
                                label: m.name,
                                badge: m.code,
                                sublabel: `Sisa: ${m.current_stock.toLocaleString('id-ID')} ${m.unit} · FIFO ${formatIdr(m.fifo_next_unit_cost ?? m.avg_unit_cost)}/${m.unit}`,
                              }))}
                            />
                          </div>
                          <div className="flex items-center gap-1.5 sm:col-span-3">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              disabled={!canEditRecipe}
                              value={row.qty_per_unit}
                              onChange={(e) =>
                                setRecipeDraft((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, qty_per_unit: e.target.value } : x))
                                )
                              }
                              className="w-full rounded-lg border border-[#DDD7C9] bg-white px-2.5 py-1.5 text-right font-mono text-xs font-bold"
                            />
                            <span className="shrink-0 text-[11px] font-semibold text-zinc-500">
                              {mat?.unit ?? 'unit'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 sm:col-span-3 sm:justify-end">
                            <span className="font-mono text-xs font-extrabold text-[#141619] tabular-nums">
                              {formatIdr(subCost)}
                            </span>
                            {canEditRecipe && (
                              <button
                                type="button"
                                onClick={() => setRecipeDraft((prev) => prev.filter((_, i) => i !== idx))}
                                className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50"
                                title="Hapus bahan dari resep"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}

                  {canEditRecipe && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EFECE4] pt-4">
                      <button
                        type="button"
                        onClick={() =>
                          setRecipeDraft((prev) => [...prev, { raw_material_id: '', qty_per_unit: '10' }])
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD7C9] bg-white px-3.5 py-2 text-xs font-bold text-[#141619] hover:bg-[#FAF9F5]"
                      >
                        <Plus className="h-3.5 w-3.5 text-[#C48B11]" /> Tambah Bahan ke Resep
                      </button>
                      <button
                        type="button"
                        disabled={savingRecipe}
                        onClick={() => void handleSaveRecipe()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-5 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
                      >
                        {savingRecipe ? 'Menyimpan...' : 'Simpan Resep (BOM)'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <EmptyState
                title="Pilih produk kue di sebelah kiri"
                description="Atur takaran bahan baku per 1 pcs agar pemakaian & biaya FIFO otomatis ditarik saat produksi."
              />
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 5: RIWAYAT FIFO (LOG PEMAKAIAN/SO + LOT PEMBELIAN)              */}
      {/* =================================================================== */}
      {tab === 'logs' && report && (
        <div className="overflow-hidden rounded-2xl border border-[#E8E4DA] bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFECE4] bg-[#FAF9F5] px-5 py-3.5">
            <div className="inline-flex rounded-xl border border-[#E5E0D5] bg-white p-1">
              <button
                type="button"
                onClick={() => {
                  setLogSubTab('usage');
                  setLogPage(1);
                }}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold ${
                  logSubTab === 'usage' ? 'bg-[#141619] text-[#F4C954]' : 'text-zinc-600'
                }`}
              >
                Log Pemakaian &amp; SO FIFO ({report.usages.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setLogSubTab('purchase');
                  setLogPage(1);
                }}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold ${
                  logSubTab === 'purchase' ? 'bg-[#141619] text-[#F4C954]' : 'text-zinc-600'
                }`}
              >
                Lot Pembelian FIFO ({report.purchases.length})
              </button>
            </div>
            <SearchInput
              value={logSearch}
              onChange={(v) => {
                setLogSearch(v);
                setLogPage(1);
              }}
              placeholder={
                logSubTab === 'usage'
                  ? 'Cari bahan, no batch, rincian FIFO, PIC...'
                  : 'Cari bahan, no lot beli, supplier, PIC...'
              }
              className="w-full sm:w-80"
              resultCount={activeLogList.length}
            />
          </div>

          {pagedLogs.length === 0 ? (
            <EmptyState
              title="Belum ada riwayat pada periode ini"
              description="Riwayat pembelian FIFO, tarikan produksi, dan hasil Stock Opname akan tampil di sini."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                {logSubTab === 'usage' ? (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#EFECE4] bg-[#FAF9F5] text-[10px] font-bold uppercase text-zinc-500">
                      <tr>
                        <th className="px-4 py-3">Tanggal &amp; Ref</th>
                        <th className="px-4 py-3">Bahan Baku</th>
                        <th className="px-4 py-3">Rincian Lot FIFO Terpotong</th>
                        <th className="px-4 py-3 text-right">Qty</th>
                        <th className="px-4 py-3 text-right">Nilai (Rp)</th>
                        <th className="px-4 py-3">PIC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1EEE7]">
                      {(pagedLogs as RawMaterialReportResponse['usages']).map((u) => {
                        const isSo = u.usage_type === 'so_loss' || u.usage_type === 'so_surplus';
                        return (
                          <tr key={u.id}>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <p className="font-mono font-bold text-[#141619]">{formatJakartaDate(u.usage_date)}</p>
                              <p className="font-mono text-[10px] text-[#A6740A]">{u.batch_no ?? u.usage_type}</p>
                            </td>
                            <td className="px-4 py-3">
                              <p className="font-bold text-[#141619]">{u.raw_material_name}</p>
                              {u.product_name && (
                                <p className="text-[10px] text-zinc-500">{u.product_name}</p>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <p className="font-mono text-[11px] font-semibold text-[#141619]">
                                {u.fifo_breakdown || `@ ${formatIdr(u.unit_cost_idr)}`}
                              </p>
                              {u.notes && <p className="text-[10px] text-zinc-500">{u.notes}</p>}
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-bold tabular-nums">
                              {u.qty_used < 0 ? `+${Math.abs(u.qty_used).toLocaleString('id-ID')}` : u.qty_used.toLocaleString('id-ID')}{' '}
                              {u.unit}
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-extrabold tabular-nums">
                              {isSo ? (
                                <span
                                  className={(u.so_variance_idr ?? 0) < 0 ? 'text-rose-600' : 'text-emerald-700'}
                                >
                                  {(u.so_variance_idr ?? 0) > 0
                                    ? `+${formatIdr(u.so_variance_idr ?? 0)}`
                                    : formatIdr(u.so_variance_idr ?? 0)}
                                  <span className="block text-[9px] font-bold uppercase">Selisih SO</span>
                                </span>
                              ) : (
                                <>
                                  <span className="text-[#141619]">{formatIdr(u.total_cost_idr)}</span>
                                  {u.reject_cost_idr > 0 && (
                                    <span className="block text-[10px] font-bold text-rose-600">
                                      Reject: {formatIdr(u.reject_cost_idr)}
                                    </span>
                                  )}
                                </>
                              )}
                            </td>
                            <td className="px-4 py-3 text-zinc-600">{u.created_by_name}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#EFECE4] bg-[#FAF9F5] text-[10px] font-bold uppercase text-zinc-500">
                      <tr>
                        <th className="px-4 py-3">Tanggal &amp; No Lot</th>
                        <th className="px-4 py-3">Bahan Baku</th>
                        <th className="px-4 py-3">Supplier</th>
                        <th className="px-4 py-3 text-right">Qty Beli</th>
                        <th className="w-36 px-4 py-3">Sisa Lot FIFO</th>
                        <th className="px-4 py-3 text-right">Total Bayar (Rp)</th>
                        <th className="px-4 py-3 text-right">Harga / Unit</th>
                        <th className="px-4 py-3">PIC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1EEE7]">
                      {(pagedLogs as RawMaterialReportResponse['purchases']).map((p) => {
                        const rem = p.remaining_qty ?? 0;
                        return (
                          <tr key={p.id}>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <p className="font-mono font-bold text-[#141619]">{formatJakartaDate(p.purchase_date)}</p>
                              <p className="font-mono text-[10px] text-[#A6740A]">{p.purchase_no}</p>
                            </td>
                            <td className="px-4 py-3 font-bold text-[#141619]">{p.raw_material_name}</td>
                            <td className="px-4 py-3 text-zinc-600">{p.supplier_name || '-'}</td>
                            <td className="px-4 py-3 text-right font-mono font-bold tabular-nums">
                              +{p.qty.toLocaleString('id-ID')} {p.unit}
                            </td>
                            <td className="px-4 py-3">
                              <ProgressBar
                                value={rem}
                                max={Math.max(p.qty, 1)}
                                colorClass={rem > 0 ? 'bg-[#E6AE24]' : 'bg-zinc-300'}
                              />
                              <p className="mt-1 font-mono text-[10px] text-zinc-500">
                                {rem > 0 ? `Sisa ${rem.toLocaleString('id-ID')} ${p.unit}` : 'Habis terpakai'}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-extrabold text-emerald-700 tabular-nums">
                              {formatIdr(p.total_cost_idr)}
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-semibold text-[#141619] tabular-nums">
                              {formatIdr(p.unit_cost_idr)}/{p.unit}
                            </td>
                            <td className="px-4 py-3 text-zinc-600">{p.pic_name}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
              <PaginationBar
                page={logPage}
                totalPages={logTotalPages}
                total={activeLogList.length}
                pageSize={logPageSize}
                onPageChange={setLogPage}
                onPageSizeChange={setLogPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* FRIENDLY MODAL 1: CREATE / EDIT RAW MATERIAL                         */}
      {/* =================================================================== */}
      <Modal
        open={matModalOpen}
        onClose={() => setMatModalOpen(false)}
        title={editMat ? `Edit Bahan Baku: ${editMat.code}` : 'Tambah Master Bahan Baku Baru'}
        subtitle="Pilih kategori cepat, satuan pakai di resep (gram/ml/pcs/butir), dan batas aman stok."
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSaveMaterial} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-bold text-zinc-700">Kode Bahan *</label>
              <input
                type="text"
                required
                disabled={Boolean(editMat)}
                value={mCode}
                onChange={(e) => setMCode(e.target.value)}
                placeholder="Contoh: BB-BT-01"
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2.5 font-mono text-sm uppercase outline-none focus:border-[#D99B16] disabled:bg-zinc-100"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">Nama Bahan Baku *</label>
              <input
                type="text"
                required
                value={mName}
                onChange={(e) => setMName(e.target.value)}
                placeholder="Contoh: Unsalted Butter Anchor"
                className={`mt-1 w-full rounded-xl border px-3 py-2.5 text-sm outline-none ${
                  duplicateNameMatch
                    ? 'border-rose-500 bg-rose-50/40 text-rose-900 focus:border-rose-600'
                    : 'border-[#DDD7C9] focus:border-[#D99B16]'
                }`}
              />
            </div>
          </div>

          {duplicateNameMatch && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>
                <strong>Nama Bahan Baku Duplikat!</strong> &ldquo;{duplicateNameMatch.name}&rdquo; ({duplicateNameMatch.code}) sudah terdaftar. Tidak diperbolehkan memasukkan nama bahan yang sama.
              </span>
            </div>
          )}

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-zinc-700">Kategori Bahan *</label>
              <span className="text-[10px] text-zinc-400">Diatur di Pengaturan → Daftar Dropdown</span>
            </div>
            <SingleSelect
              ariaLabel="Pilih kategori bahan baku"
              value={mCategory}
              onChange={setMCategory}
              placeholder="Pilih kategori bahan baku..."
              className="w-full"
              options={dropdownCategories.map((c) => ({
                value: c,
                label: c,
                dotColor: 'gold' as const,
              }))}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-zinc-700">Satuan Pakai di Resep *</label>
              <SingleSelect
                ariaLabel="Pilih satuan bahan baku"
                value={mUnit}
                onChange={(v) => setMUnit(v as RawMaterialUnit)}
                className="w-full"
                options={UNITS.map((u) => ({
                  value: u.value,
                  label: u.label,
                  badge: u.value,
                }))}
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">Batas Aman (Safety Stock)</label>
              <input
                type="number"
                min="0"
                step="any"
                value={mMinStock}
                onChange={(e) => setMMinStock(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2.5 font-mono text-sm font-bold outline-none focus:border-[#D99B16]"
              />
            </div>
          </div>

          {!editMat && (
            <div className="rounded-2xl border border-[#EDD388] bg-[#FDF8E8]/60 p-4">
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                Saldo Awal Lot FIFO #1 (Opsional)
              </p>
              <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold text-zinc-700">Stok Awal ({mUnit})</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={mOpenStock}
                    onChange={(e) => setMOpenStock(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 font-mono text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-700">Total Nilai Beli Awal (Rp)</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={mOpenCost}
                    onChange={(e) => setMOpenCost(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 font-mono text-sm font-bold"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#EFECE4] pt-4">
            <button
              type="button"
              onClick={() => setMatModalOpen(false)}
              className="rounded-xl border border-[#DDD7C9] px-4 py-2 text-xs font-bold text-zinc-600"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={mBusy}
              className="rounded-lg bg-[#C9921A] px-5 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
            >
              {mBusy ? 'Menyimpan...' : editMat ? 'Simpan Perubahan' : 'Tambah Bahan Baku'}
            </button>
          </div>
        </form>
      </Modal>

      {/* =================================================================== */}
      {/* FRIENDLY MODAL 2: MULTI-ITEM FIFO PURCHASE INVOICE (BANYAK BAHAN!)  */}
      {/* =================================================================== */}
      <Modal
        open={buyModalOpen}
        onClose={() => setBuyModalOpen(false)}
        title="Catat Pembelian Bahan Baku (Banyak Bahan Sekaligus)"
        subtitle="Isi tanggal & supplier sekali, lalu masukkan semua bahan baku dari nota pembelian sekaligus. Setiap baris otomatis membuat Lot FIFO baru."
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handleRecordPurchase} className="space-y-4">
          {/* Header Nota: Tanggal, Supplier + Quick Chips, No Nota */}
          <div className="grid grid-cols-1 gap-3 rounded-2xl border border-[#E8E4DA] bg-[#FAF9F5] p-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-bold text-zinc-700">Tanggal Pembelian *</label>
              <input
                type="date"
                required
                value={buyDate}
                onChange={(e) => setBuyDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 font-mono text-xs font-bold text-[#141619] outline-none focus:border-[#D99B16]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">Supplier / Toko</label>
              <input
                type="text"
                value={buySupplier}
                onChange={(e) => setBuySupplier(e.target.value)}
                placeholder="Contoh: PT Fonterra Dairy"
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 text-xs font-semibold text-[#141619] outline-none focus:border-[#D99B16]"
              />
              {recentSuppliers.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {recentSuppliers.slice(0, 3).map((sup) => (
                    <button
                      key={sup}
                      type="button"
                      onClick={() => setBuySupplier(sup)}
                      className="rounded-full border border-[#E5E0D5] bg-white px-2 py-0.5 text-[10px] font-semibold text-zinc-600 hover:border-[#E8B229] hover:bg-[#FDF8E8]"
                    >
                      {sup}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">No. Nota / Catatan Umum</label>
              <input
                type="text"
                value={buyNotes}
                onChange={(e) => setBuyNotes(e.target.value)}
                placeholder="Opsional (mis. Nota #INV-088)"
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 text-xs text-[#141619] outline-none focus:border-[#D99B16]"
              />
            </div>
          </div>

          {/* Daftar Baris Bahan Baku dalam 1 Nota */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-extrabold text-[#141619]">
                  Daftar Bahan Baku Dibeli ({buyRows.length} baris · {validBuyRows.length} siap simpan)
                </p>
                <p className="text-[11px] text-zinc-500">
                  Klik <strong>+ Tambah Bahan</strong> untuk menambah baris bahan baku lain dalam 1 nota yang sama.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {lowStockMaterials.length > 0 && (
                  <button
                    type="button"
                    onClick={prefillLowStockBuyRows}
                    className="inline-flex items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-bold text-amber-800 hover:bg-amber-100"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" /> Isi {lowStockMaterials.length} Bahan Menipis
                  </button>
                )}
                <button
                  type="button"
                  onClick={addBuyRow}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#E6AE24] bg-[#FDF8E8] px-3 py-1.5 text-[11px] font-extrabold text-[#9A6B08] hover:bg-[#FCEFC7]"
                >
                  <Plus className="h-3.5 w-3.5" /> Tambah Bahan
                </button>
              </div>
            </div>

            <div className="max-h-[42vh] space-y-2.5 overflow-y-auto pr-1">
              {buyRowsComputed.map(({ row, mat, supportsPack1000, pack1000Short, qtyBase, totalCost, unitCost, isValid }, idx) => (
                <div
                  key={row.uid}
                  className={`rounded-2xl border p-3.5 transition ${
                    isValid
                      ? 'border-[#EDD388] bg-[#FDF8E8]/35'
                      : 'border-[#E8E4DA] bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-[#141619] font-mono text-[10px] font-extrabold text-[#F4C954]">
                        {idx + 1}
                      </span>
                      <span className="text-[11px] font-bold text-zinc-600">
                        {mat ? `${mat.name} (${mat.code})` : 'Pilih bahan baku...'}
                      </span>
                      {isValid && mat && (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-extrabold text-emerald-700">
                          FIFO: {formatIdr(unitCost)}/{mat.unit}
                        </span>
                      )}
                    </div>
                    {buyRows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeBuyRow(row.uid)}
                        className="rounded-lg p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600"
                        title="Hapus baris bahan ini"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                    <div className="sm:col-span-5">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                        Bahan Baku *
                      </label>
                      <SearchableSelect
                        value={row.raw_material_id}
                        onChange={(val) =>
                          updateBuyRow(row.uid, { raw_material_id: val, unit_mode: 'base' })
                        }
                        placeholder="Cari kode / nama bahan..."
                        options={materials.map((m) => ({
                          value: m.id,
                          label: m.name,
                          badge: m.code,
                          sublabel: `Sisa: ${m.current_stock.toLocaleString('id-ID')} ${m.unit} · FIFO ${formatIdr(m.fifo_next_unit_cost ?? m.avg_unit_cost)}/${m.unit}`,
                        }))}
                      />
                    </div>

                    <div className="sm:col-span-3">
                      <div className="mb-1 flex items-center justify-between gap-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                          Qty (
                          {supportsPack1000 && row.unit_mode === 'pack1000'
                            ? pack1000Short
                            : mat?.unit ?? 'unit'}
                          ) *
                        </label>
                        {supportsPack1000 && (
                          <button
                            type="button"
                            onClick={() =>
                              updateBuyRow(row.uid, {
                                unit_mode: row.unit_mode === 'base' ? 'pack1000' : 'base',
                              })
                            }
                            className="rounded bg-[#141619] px-1.5 py-0.5 text-[9px] font-extrabold text-[#F4C954] hover:brightness-110"
                            title="Klik untuk ganti satuan input"
                          >
                            {row.unit_mode === 'base' ? `→ ${pack1000Short}` : `→ ${mat?.unit}`}
                          </button>
                        )}
                      </div>
                      <input
                        type="number"
                        required
                        min="0.001"
                        step="any"
                        value={row.qty}
                        onChange={(e) => updateBuyRow(row.uid, { qty: e.target.value })}
                        placeholder={supportsPack1000 && row.unit_mode === 'pack1000' ? 'Mis. 5' : 'Mis. 5000'}
                        className="w-full rounded-xl border border-[#DDD7C9] bg-white px-2.5 py-2 font-mono text-xs font-extrabold text-[#141619] outline-none focus:border-[#D99B16]"
                      />
                      {supportsPack1000 && row.unit_mode === 'pack1000' && qtyBase > 0 && mat && (
                        <p className="mt-0.5 font-mono text-[9px] font-bold text-[#A6740A]">
                          = {qtyBase.toLocaleString('id-ID')} {mat.unit}
                        </p>
                      )}
                    </div>

                    <div className="sm:col-span-4">
                      <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                        Total Harga Baris (Rp) *
                      </label>
                      <input
                        type="number"
                        required
                        min="1"
                        step="any"
                        value={row.total_cost_idr}
                        onChange={(e) => updateBuyRow(row.uid, { total_cost_idr: e.target.value })}
                        placeholder="Mis. 725000"
                        className="w-full rounded-xl border border-[#DDD7C9] bg-white px-2.5 py-2 font-mono text-xs font-extrabold text-emerald-700 outline-none focus:border-[#D99B16]"
                      />
                      {totalCost > 0 && (
                        <p className="mt-0.5 font-mono text-[9px] font-bold text-emerald-700">
                          {formatIdr(totalCost)}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={addBuyRow}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#D8B45A] bg-[#FDF8E8]/40 py-2 text-xs font-extrabold text-[#9A6B08] transition hover:bg-[#FDF8E8]"
            >
              <Plus className="h-4 w-4" /> Tambah Baris Bahan Baku Lainnya
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#2A211A] bg-[#1A1613] px-5 py-4 text-[#FAF7F2]">
            <div>
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#E2C27A]">
                <Coins className="h-3.5 w-3.5" /> Ringkasan Nota Pembelian FIFO
              </p>
              <p className="mt-0.5 text-xs text-[#C8BEB3]">
                <strong className="text-[#FAF7F2]">{validBuyRows.length}</strong> dari {buyRows.length} bahan baku valid siap masuk antrean Lot FIFO.
              </p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[#A69B8F]">Grand Total Nota</p>
              <p className="font-mono text-xl font-bold text-[#E2C27A] tabular-nums">
                {formatIdr(buyGrandTotalIdr)}
              </p>
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-[#DDD4C7] pt-4">
            <button
              type="button"
              onClick={() => setBuyModalOpen(false)}
              className="rounded-lg border border-[#DDD4C7] px-4 py-2 text-xs font-semibold text-[#5E564C] hover:bg-[#FAF7F2]"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={buyBusy || validBuyRows.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-6 py-2.5 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
            >
              <ShoppingCart className="h-4 w-4" />{' '}
              {buyBusy
                ? 'Menyimpan...'
                : validBuyRows.length > 1
                  ? `Simpan ${validBuyRows.length} Bahan & Buat Lot FIFO`
                  : 'Simpan Pembelian & Buat Lot FIFO'}
            </button>
          </div>
        </form>
      </Modal>

      {/* =================================================================== */}
      {/* MODAL 3: MANUAL USAGE / WASTE / ADJUSTMENT                           */}
      {/* =================================================================== */}
      <Modal
        open={usageModalOpen}
        onClose={() => setUsageModalOpen(false)}
        title="Catat Pemakaian Manual / Susut Bahan Baku (FIFO)"
        subtitle="Untuk pemakaian di luar batch produksi, bahan rusak/expired, atau koreksi tambah stok."
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleRecordManualUsage} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs font-bold text-zinc-700">Bahan Baku *</label>
            <SearchableSelect
              value={uMatId}
              onChange={setUMatId}
              options={materials.map((m) => ({
                value: m.id,
                label: m.name,
                badge: m.code,
                sublabel: `Sisa: ${m.current_stock.toLocaleString('id-ID')} ${m.unit} · FIFO ${formatIdr(m.fifo_next_unit_cost ?? m.avg_unit_cost)}/${m.unit}`,
              }))}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-bold text-zinc-700">Tanggal *</label>
              <input
                type="date"
                required
                value={uDate}
                onChange={(e) => setUDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-zinc-700">Jenis Mutasi *</label>
              <SingleSelect
                ariaLabel="Jenis mutasi bahan baku"
                value={uType}
                onChange={(v) => setUType(v as 'manual_out' | 'waste' | 'adjustment_in')}
                className="w-full"
                options={[
                  { value: 'manual_out', label: 'Pemakaian Manual (-)', dotColor: 'amber' },
                  { value: 'waste', label: 'Rusak / Expired (-)', dotColor: 'rose' },
                  { value: 'adjustment_in', label: 'Koreksi Tambah (+)', dotColor: 'emerald' },
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">Qty *</label>
              <input
                type="number"
                required
                min="0.01"
                step="any"
                value={uQty}
                onChange={(e) => setUQty(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2 font-mono text-sm font-bold"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-zinc-700">Keterangan / Alasan *</label>
            <input
              type="text"
              required
              minLength={3}
              value={uNotes}
              onChange={(e) => setUNotes(e.target.value)}
              placeholder="Contoh: Uji coba resep varian baru / tumpah saat mixing"
              className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-[#EFECE4] pt-4">
            <button
              type="button"
              onClick={() => setUsageModalOpen(false)}
              className="rounded-xl border border-[#DDD7C9] px-4 py-2 text-xs font-bold text-zinc-600"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={uBusy || !uMatId}
              className="rounded-xl bg-[#141619] px-5 py-2 text-xs font-bold text-[#F4C954] hover:bg-[#23262C] disabled:opacity-50"
            >
              {uBusy ? 'Menyimpan...' : 'Simpan Mutasi FIFO'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ChefHat, Clock, Coins, Pencil, Plus, Trash2 } from 'lucide-react';
import type {
  OrderWithProgress,
  PaginatedResponse,
  Product,
  ProductRecipeSummary,
  ProductionBatch,
  UserDirectoryItem,
} from '@shared/types.ts';
import { formatIdr, formatJakartaDate, getJakartaDateParts } from '@shared/utils.ts';
import { apiRequest, ApiError, generateIdempotencyKey } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  PaginationBar,
  SearchInput,
  SingleSelect,
  useToast,
} from '../components/UiPrimitives.tsx';

interface BatchLineDraft {
  product_id: string;
  good_qty: string;
  reject_qty: string;
  reject_reason: string;
}

export function ProductionPage() {
  const { user, can, settings } = useAuth();
  const { pushToast, confirmAction } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawFilterParam = searchParams.get('filter');
  const qcFilter: 'all' | 'good' | 'reject' =
    rawFilterParam === 'good' || rawFilterParam === 'reject' ? rawFilterParam : 'all';
  const setQcFilter = (next: 'all' | 'good' | 'reject') => {
    setPage(1);
    if (next === 'all') {
      searchParams.delete('filter');
    } else {
      searchParams.set('filter', next);
    }
    setSearchParams(searchParams, { replace: true });
  };
  const canEditBatch = can('production:write') || can('master:edit_any_data');
  const canViewCost = Boolean(
    user?.roles.includes('master') || user?.roles.includes('supervisor')
  );

  const [batches, setBatches] = useState<PaginatedResponse<ProductionBatch> | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [recipes, setRecipes] = useState<ProductRecipeSummary[]>([]);
  const [openOrders, setOpenOrders] = useState<OrderWithProgress[]>([]);
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);
  const [materialOverrideMap, setMaterialOverrideMap] = useState<Record<string, string>>({});

  const [search, setSearch] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const [queuePage, setQueuePage] = useState(1);
  const QUEUE_PAGE_SIZE = 6;
  const [loading, setLoading] = useState(true);

  // Create Modal state
  const currentWibClock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
  const [modalOpen, setModalOpen] = useState(false);
  const [prodDate, setProdDate] = useState(getJakartaDateParts().isoDate);
  const [prodTime, setProdTime] = useState(currentWibClock);
  const [picName, setPicName] = useState(user?.full_name ?? '');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<BatchLineDraft[]>([
    { product_id: '', good_qty: '20', reject_qty: '0', reject_reason: '' },
  ]);
  const [allocMap, setAllocMap] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Master Edit Batch Modal state
  const [editBatch, setEditBatch] = useState<ProductionBatch | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('07:00');
  const [editPic, setEditPic] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editItems, setEditItems] = useState<
    Array<{ item_id: string; product_name: string; good_qty: string; reject_qty: string; reject_reason: string; min_good: number }>
  >([]);
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        qcFilter,
        ...(search ? { search } : {}),
        ...(createdByFilter ? { createdBy: createdByFilter } : {}),
      });
      const [bRes, pRes, oRes] = await Promise.all([
        apiRequest<PaginatedResponse<ProductionBatch>>(`/api/production-batches?${qs}`),
        apiRequest<PaginatedResponse<Product>>('/api/products?activeOnly=true&pageSize=100'),
        apiRequest<PaginatedResponse<OrderWithProgress>>('/api/orders?pageSize=100'),
      ]);
      setBatches(bRes);
      setProducts(pRes.data);
      setOpenOrders(
        oRes.data.filter(
          (o) =>
            o.status !== 'Dibatalkan' &&
            o.status !== 'Terkirim' &&
            o.total_remaining_production > 0
        )
      );
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, search, createdByFilter, qcFilter]);

  useEffect(() => {
    apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory')
      .then((r) => setUsersDir(r.data))
      .catch(() => { });
    apiRequest<{ data: ProductRecipeSummary[] }>('/api/recipes')
      .then((r) => setRecipes(r.data))
      .catch(() => { });
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeData(['production', 'orders', 'inventory', 'raw_materials'], () => {
    void loadData();
    apiRequest<{ data: ProductRecipeSummary[] }>('/api/recipes')
      .then((r) => setRecipes(r.data))
      .catch(() => { });
  });

  // Live BOM raw material calculation based on selected products & good+reject qty
  const estimatedMaterials = useMemo(() => {
    const map = new Map<
      string,
      {
        raw_material_id: string;
        code: string;
        name: string;
        unit: string;
        expected_qty: number;
        avg_unit_cost: number;
        current_stock: number;
      }
    >();
    for (const l of lines) {
      const totalOut = (Number(l.good_qty) || 0) + (Number(l.reject_qty) || 0);
      if (!l.product_id || totalOut <= 0) continue;
      const rec = recipes.find((r) => r.product_id === l.product_id);
      if (!rec) continue;
      for (const item of rec.items) {
        const cur = map.get(item.raw_material_id) ?? {
          raw_material_id: item.raw_material_id,
          code: item.raw_material_code ?? '-',
          name: item.raw_material_name ?? 'Bahan',
          unit: item.unit ?? 'gram',
          expected_qty: 0,
          avg_unit_cost: item.avg_unit_cost ?? 0,
          current_stock: item.current_stock ?? 0,
        };
        cur.expected_qty = Math.round((cur.expected_qty + totalOut * item.qty_per_unit) * 100) / 100;
        map.set(item.raw_material_id, cur);
      }
    }
    return Array.from(map.values()).map((m) => {
      const overrideVal = materialOverrideMap[m.raw_material_id];
      const actualQty =
        overrideVal !== undefined && overrideVal.trim() !== ''
          ? Math.max(0, Number(overrideVal) || 0)
          : m.expected_qty;
      const estCostIdr = Math.round(actualQty * m.avg_unit_cost);
      const stockAfter = Math.round((m.current_stock - actualQty) * 100) / 100;
      return { ...m, actual_qty: actualQty, est_cost_idr: estCostIdr, stock_after: stockAfter };
    });
  }, [lines, recipes, materialOverrideMap]);

  const totalEstimatedMaterialCost = useMemo(
    () => estimatedMaterials.reduce((s, m) => s + m.est_cost_idr, 0),
    [estimatedMaterials]
  );

  const selectedProductIds = new Set(lines.map((l) => l.product_id).filter(Boolean));
  const candidateOrderItems = openOrders.flatMap((o) =>
    o.items
      .filter((i) => i.remaining_production > 0 && selectedProductIds.has(i.product_id))
      .map((i) => ({
        order_id: o.id,
        order_no: o.order_no,
        outlet_code: o.outlet_code,
        order_item_id: i.id,
        product_id: i.product_id,
        product_name: i.product_name,
        remaining_production: i.remaining_production,
        unit: i.unit_snapshot,
      }))
  );

  const handlePostBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);

    const parsedItems = lines.map((l) => ({
      product_id: l.product_id,
      good_qty: Number(l.good_qty) || 0,
      reject_qty: Number(l.reject_qty) || 0,
      reject_reason: l.reject_reason.trim() || null,
    }));

    for (const item of parsedItems) {
      if (!item.product_id) {
        setFormError('Pilih produk pada setiap baris batch.');
        return;
      }
      if (item.reject_qty > 0 && (!item.reject_reason || item.reject_reason.length < 3)) {
        setFormError('Alasan reject wajib diisi minimal 3 karakter bila jumlah reject > 0.');
        return;
      }
    }

    const allocations = candidateOrderItems
      .map((c) => ({
        product_id: c.product_id,
        order_id: c.order_id,
        order_item_id: c.order_item_id,
        qty: Number(allocMap[c.order_item_id]) || 0,
      }))
      .filter((a) => a.qty > 0);

    const material_overrides = estimatedMaterials
      .filter((m) => {
        const raw = materialOverrideMap[m.raw_material_id];
        return raw !== undefined && raw.trim() !== '' && Math.abs(m.actual_qty - m.expected_qty) > 0.001;
      })
      .map((m) => ({
        raw_material_id: m.raw_material_id,
        qty_used: m.actual_qty,
      }));

    setSubmitting(true);
    try {
      const created = await apiRequest<ProductionBatch>('/api/production-batches', {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey('prod-batch'),
        body: {
          production_date: prodDate,
          production_time: prodTime,
          pic_name_snapshot: picName,
          notes: notes || null,
          items: parsedItems,
          allocations,
          ...(material_overrides.length > 0 ? { material_overrides } : {}),
        },
      });
      const warnSuffix =
        created.material_warnings && created.material_warnings.length > 0
          ? ` Peringatan stok bahan: ${created.material_warnings[0]}`
          : '';
      const costInfo =
        canViewCost && created.material_usage_cost_idr && created.material_usage_cost_idr > 0
          ? ` Biaya bahan baku ditarik otomatis: ${formatIdr(created.material_usage_cost_idr)}.`
          : '';
      pushToast({
        type: 'success',
        action: 'create',
        title: `Batch ${created.batch_no} diposting`,
        description: `Hasil bagus masuk ledger stok.${costInfo}${warnSuffix}`,
      });
      setModalOpen(false);
      setNotes('');
      setLines([{ product_id: '', good_qty: '20', reject_qty: '0', reject_reason: '' }]);
      setAllocMap({});
      setMaterialOverrideMap({});
      void loadData();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Gagal memposting batch produksi');
    } finally {
      setSubmitting(false);
    }
  };

  const openMasterEditBatch = (b: ProductionBatch) => {
    setEditBatch(b);
    setEditDate(b.production_date);
    setEditTime(b.production_time || '07:00');
    setEditPic(b.pic_name_snapshot);
    setEditNotes(b.notes ?? '');
    setEditReason('');
    setEditError(null);
    setEditItems(
      b.items.map((item) => ({
        item_id: item.id,
        product_name: item.product_name ?? 'Produk',
        good_qty: String(item.good_qty),
        reject_qty: String(item.reject_qty),
        reject_reason: item.reject_reason ?? '',
        min_good: item.allocated_qty ?? 0,
      }))
    );
  };

  const handleSaveMasterEditBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editBatch || editBusy) return;
    setEditError(null);
    setEditBusy(true);
    try {
      await apiRequest(`/api/production-batches/${editBatch.id}`, {
        method: 'PATCH',
        body: {
          production_date: editDate,
          production_time: editTime,
          pic_name_snapshot: editPic.trim(),
          notes: editNotes.trim() || null,
          reason: editReason.trim() || 'Pembaruan batch produksi',
          items: editItems.map((i) => ({
            item_id: i.item_id,
            good_qty: Number(i.good_qty) || 0,
            reject_qty: Number(i.reject_qty) || 0,
            reject_reason: i.reject_reason.trim() || null,
          })),
        },
      });
      pushToast({
        type: 'success',
        title: `Batch ${editBatch.batch_no} diperbarui`,
        description: 'Selisih hasil bagus otomatis disesuaikan ke ledger stok + tercatat di riwayat editor.',
      });
      setEditBatch(null);
      void loadData();
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : 'Gagal memperbarui batch');
    } finally {
      setEditBusy(false);
    }
  };

  const handleDeleteBatch = async (b: ProductionBatch) => {
    const ok = await confirmAction({
      title: `Hapus Batch ${b.batch_no}?`,
      description:
        'Batch produksi akan dihapus dan saldo stok Gudang Pusat dari batch ini akan disesuaikan kembali secara otomatis.',
      confirmLabel: 'Ya, Hapus Batch',
      cancelLabel: 'Batal',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      await apiRequest(`/api/production-batches/${b.id}`, { method: 'DELETE' });
      pushToast({
        type: 'info',
        action: 'delete',
        title: `Batch ${b.batch_no} berhasil dihapus`,
        description: 'Ledger stok Gudang Pusat otomatis disesuaikan.',
      });
      void loadData();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menghapus batch',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    }
  };

  const queueTotalPages = Math.max(Math.ceil(openOrders.length / QUEUE_PAGE_SIZE), 1);
  const pagedQueue = openOrders.slice(
    (queuePage - 1) * QUEUE_PAGE_SIZE,
    queuePage * QUEUE_PAGE_SIZE
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
            Produksi & Reject
          </h1>
          <p className="mt-1 text-sm text-stone-500">
            Hasil bagus menambah stok ledger 1× · Setiap batch tercatat atas akun penginput & sinkron realtime.
          </p>
        </div>
        {can('production:write') && (
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setPicName(user?.full_name ?? '');
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C9921A] px-4 py-2.5 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
          >
            <Plus className="h-4 w-4" /> Input Batch Produksi
          </button>
        )}
      </div>

      {/* Production Queue (Paginated!) */}
      <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
        <div className="flex items-center gap-2 border-b border-[#EFEAE0] px-5 py-3.5">
          <ChefHat className="h-4 w-4 text-amber-700" />
          <h2 className="text-sm font-bold text-stone-900">
            Antrean Produksi (PO Belum Terpenuhi: {openOrders.length})
          </h2>
        </div>
        {openOrders.length === 0 ? (
          <p className="px-5 py-4 text-xs text-stone-500">Semua PO aktif sudah terpenuhi produksinya.</p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
              {pagedQueue.map((o) => (
                <div key={o.id} className="rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-stone-900">{o.order_no}</span>
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-900">
                      {o.outlet_code}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1">
                    {o.items
                      .filter((i) => i.remaining_production > 0)
                      .map((i) => (
                        <div key={i.id} className="flex items-center justify-between text-xs">
                          <span className="truncate text-stone-700">{i.product_name}</span>
                          <span className="font-mono font-bold text-sky-800 tabular-nums">
                            sisa {i.remaining_production} {i.unit_snapshot}
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              ))}
            </div>
            {openOrders.length > QUEUE_PAGE_SIZE && (
              <PaginationBar
                page={queuePage}
                totalPages={queueTotalPages}
                total={openOrders.length}
                pageSize={QUEUE_PAGE_SIZE}
                onPageChange={setQueuePage}
              />
            )}
          </>
        )}
      </div>

      {/* Filters for Batch History (with Dedicated Good vs Reject QC Split!) */}
      <div className="space-y-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-[#E5E0D5] bg-[#FAF9F5] p-1 text-xs font-bold">
            {[
              { id: 'all' as const, label: 'Semua Produksi' },
              { id: 'good' as const, label: 'Produksi Bagus Saja' },
              { id: 'reject' as const, label: 'Reject QC Saja' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setQcFilter(f.id)}
                className={`rounded-lg px-3.5 py-1.5 transition ${qcFilter === f.id
                  ? f.id === 'reject'
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : f.id === 'good'
                      ? 'bg-emerald-600 text-white shadow-2xs'
                      : 'bg-[#141619] text-[#F4C954] shadow-2xs'
                  : 'text-zinc-600 hover:bg-white'
                  }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {qcFilter !== 'all' && (
            <span
              className={`rounded-full px-3 py-1 text-[11px] font-extrabold ${qcFilter === 'reject'
                ? 'border border-rose-200 bg-rose-50 text-rose-700'
                : 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                }`}
            >
              {qcFilter === 'reject'
                ? 'Menampilkan Khusus List Reject QC (Tidak digabung dengan bagus)'
                : 'Menampilkan Khusus List Produksi Bagus (Tidak digabung dengan reject)'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <SearchInput
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            placeholder="Cari no batch, PIC, produk, atau nama penginput..."
            resultCount={batches?.total}
            className="min-w-[240px] flex-1"
          />
          <SingleSelect
            ariaLabel="Filter penginput batch"
            value={createdByFilter}
            onChange={(v) => {
              setCreatedByFilter(v);
              setPage(1);
            }}
            prefixLabel="Penginput"
            className="min-w-[210px]"
            options={[
              { value: '', label: 'Semua Penginput' },
              ...usersDir.map((u) => ({ value: u.user_id, label: u.full_name })),
            ]}
          />
        </div>
      </div>

      {/* Batch History */}
      <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
        {loading && !batches ? (
          <div className="p-10 text-center text-sm text-stone-500">Memuat histori produksi...</div>
        ) : !batches || batches.data.length === 0 ? (
          <EmptyState
            title="Belum ada batch produksi"
            description="Catat hasil produksi bagus dan reject untuk menambah stok ledger dan mengalokasikan ke pesanan cabang."
          />
        ) : (
          <>
            <div className="divide-y divide-[#EFEAE0]">
              {batches.data.map((b) => (
                <div key={b.id} className="p-5 hover:bg-amber-50/15">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-stone-900">{b.batch_no}</span>
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 border border-emerald-200">
                          {b.status.toUpperCase()}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-bold text-blue-800 border border-blue-200">
                          <Clock className="h-3 w-3" /> {b.production_time || '07:00'} WIB
                        </span>
                        <span className="text-xs text-stone-500">
                          {formatJakartaDate(b.production_date)} · PIC: <strong className="text-stone-800">{b.pic_name_snapshot}</strong>
                        </span>
                      </div>
                      {b.notes && <p className="mt-1 text-xs text-stone-500">Catatan: {b.notes}</p>}
                      {canViewCost && (b.material_usage_cost_idr ?? 0) > 0 && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="inline-flex items-center gap-1 rounded-full border border-[#EDD388] bg-[#FDF8E8] px-2.5 py-0.5 font-mono font-bold text-[#9A6B08]">
                            <Coins className="h-3 w-3" /> Bahan Baku: {formatIdr(b.material_usage_cost_idr ?? 0)}
                          </span>
                          {(b.material_reject_cost_idr ?? 0) > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-mono font-bold text-rose-700">
                              Loss Reject: {formatIdr(b.material_reject_cost_idr ?? 0)}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5">
                      <AuthorBadge
                        name={b.created_by_name}
                        role={b.created_by_role}
                        updatedByName={b.updated_by_name}
                        entityTable="production_batches"
                        entityId={b.id}
                        entityLabel={b.batch_no}
                      />
                      {canEditBatch && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openMasterEditBatch(b)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-200"
                            title="Edit batch produksi"
                          >
                            <Pencil className="h-3 w-3" /> Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteBatch(b)}
                            className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-700 hover:bg-rose-100"
                            title="Hapus / batalkan batch produksi"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 overflow-x-auto rounded-xl border border-[#F0EAE0]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-stone-500">
                        <tr>
                          <th className="py-2 px-3">Produk</th>
                          {qcFilter !== 'reject' && (
                            <th className="py-2 px-3 text-right">Hasil Bagus</th>
                          )}
                          {qcFilter !== 'good' && (
                            <>
                              <th className="py-2 px-3 text-right">Reject (Non-Stok)</th>
                              <th className="py-2 px-3">Alasan Reject</th>
                            </>
                          )}
                          {qcFilter !== 'reject' && (
                            <>
                              <th className="py-2 px-3 text-right">Dialokasikan PO</th>
                              <th className="py-2 px-3 text-right">Stok Bebas</th>
                            </>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F6F2EA] bg-white">
                        {b.items
                          .filter((item) =>
                            qcFilter === 'good'
                              ? item.good_qty > 0
                              : qcFilter === 'reject'
                                ? item.reject_qty > 0
                                : true
                          )
                          .map((item) => (
                            <tr key={item.id}>
                              <td className="py-2 px-3 font-semibold text-stone-900">{item.product_name}</td>
                              {qcFilter !== 'reject' && (
                                <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                                  +{item.good_qty} {item.unit_snapshot}
                                </td>
                              )}
                              {qcFilter !== 'good' && (
                                <>
                                  <td className="py-2 px-3 text-right font-mono font-bold text-rose-700 tabular-nums">
                                    {item.reject_qty > 0 ? `${item.reject_qty} ${item.unit_snapshot}` : '0'}
                                  </td>
                                  <td className="py-2 px-3 text-stone-500">{item.reject_reason || '-'}</td>
                                </>
                              )}
                              {qcFilter !== 'reject' && (
                                <>
                                  <td className="py-2 px-3 text-right font-mono text-sky-800 tabular-nums">
                                    {item.allocated_qty ?? 0}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono text-stone-700 tabular-nums">
                                    {item.unallocated_free_qty ?? 0}
                                  </td>
                                </>
                              )}
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>

                  {b.allocations.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {b.allocations.map((a) => (
                        <span
                          key={a.id}
                          className="rounded-lg border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-[11px] text-sky-900"
                        >
                          → {a.order_no}: {a.qty} ({a.product_name})
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <PaginationBar
              page={batches.page}
              totalPages={batches.totalPages}
              total={batches.total}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              pageSizeOptions={[5, 10, 15, 25]}
            />
          </>
        )}
      </div>

      {/* Post Production Batch Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Catat & Posting Batch Produksi"
        subtitle="Hasil bagus masuk ke stok ledger; reject dicatat sebagai metrik QC dengan alasan wajib."
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handlePostBatch} className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div>
              <label className="block text-xs font-bold text-stone-700">Tanggal Produksi *</label>
              <input
                type="date"
                required
                value={prodDate}
                onChange={(e) => setProdDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Jam Produksi (WIB) *</label>
              <input
                type="time"
                required
                value={prodTime}
                onChange={(e) => setProdTime(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">PIC Produksi *</label>
              <input
                type="text"
                required
                value={picName}
                onChange={(e) => setPicName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Catatan Batch</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Shift / oven / keterangan"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-stone-600">
                Hasil Produksi per Produk
              </span>
              <button
                type="button"
                onClick={() =>
                  setLines((prev) => [
                    ...prev,
                    { product_id: '', good_qty: '10', reject_qty: '0', reject_reason: '' },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-800 hover:bg-amber-100"
              >
                <Plus className="h-3.5 w-3.5" /> Tambah Produk
              </button>
            </div>

            {lines.map((line, idx) => (
              <div
                key={idx}
                className="grid grid-cols-12 items-end gap-2 rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] p-3"
              >
                <div className="col-span-12 sm:col-span-4">
                  <label className="mb-1 block text-[11px] font-semibold text-stone-600">Produk *</label>
                  <SingleSelect
                    ariaLabel="Pilih produk produksi"
                    size="sm"
                    value={line.product_id}
                    onChange={(v) => {
                      const next = [...lines];
                      next[idx].product_id = v;
                      setLines(next);
                    }}
                    placeholder="Pilih Produk Kue..."
                    className="w-full"
                    options={products.map((p) => ({
                      value: p.id,
                      label: p.name,
                      badge: p.sku ?? undefined,
                    }))}
                  />
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-emerald-800">Bagus</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={line.good_qty}
                    onChange={(e) => {
                      const next = [...lines];
                      next[idx].good_qty = e.target.value;
                      setLines(next);
                    }}
                    className="mt-1 w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1.5 text-right font-mono text-xs"
                  />
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-rose-700">Reject</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={line.reject_qty}
                    onChange={(e) => {
                      const next = [...lines];
                      next[idx].reject_qty = e.target.value;
                      setLines(next);
                    }}
                    className="mt-1 w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1.5 text-right font-mono text-xs"
                  />
                </div>
                <div className="col-span-3 sm:col-span-3">
                  <label className="block text-[11px] font-semibold text-stone-600">
                    Alasan Reject {Number(line.reject_qty) > 0 ? '*' : ''}
                  </label>
                  {Number(line.reject_qty) > 0 && (settings?.reject_reasons?.length ?? 0) > 0 ? (
                    <div className="mt-1 space-y-1">
                      <SingleSelect
                        ariaLabel="Pilih alasan reject"
                        size="sm"
                        value={
                          settings?.reject_reasons?.includes(line.reject_reason)
                            ? line.reject_reason
                            : ''
                        }
                        onChange={(v) => {
                          if (!v) return;
                          const next = [...lines];
                          next[idx].reject_reason = v;
                          setLines(next);
                        }}
                        placeholder="Pilih alasan standar..."
                        className="w-full"
                        options={(settings?.reject_reasons ?? []).map((r) => ({
                          value: r,
                          label: r,
                          dotColor: 'rose' as const,
                        }))}
                      />
                      <input
                        type="text"
                        required
                        value={line.reject_reason}
                        onChange={(e) => {
                          const next = [...lines];
                          next[idx].reject_reason = e.target.value;
                          setLines(next);
                        }}
                        placeholder="Atau ketik alasan khusus..."
                        className="w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1 text-[11px]"
                      />
                    </div>
                  ) : (
                    <input
                      type="text"
                      required={Number(line.reject_qty) > 0}
                      value={line.reject_reason}
                      onChange={(e) => {
                        const next = [...lines];
                        next[idx].reject_reason = e.target.value;
                        setLines(next);
                      }}
                      placeholder="Wajib jika reject > 0"
                      className="mt-1 w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1.5 text-xs"
                    />
                  )}
                </div>
                <div className="col-span-1 flex justify-end">
                  <button
                    type="button"
                    disabled={lines.length === 1}
                    onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                    className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Automatic BOM Raw Material Consumption Preview + Optional Kitchen Override */}
          {estimatedMaterials.length > 0 && (
            <div className="space-y-2.5 rounded-xl border border-[#EDD388] bg-[#FDF8E8]/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="flex items-center gap-1.5 text-xs font-extrabold text-[#141619]">
                    <Coins className="h-4 w-4 text-[#C48B11]" /> Pemakaian Bahan Baku Otomatis (Tarik dari Resep)
                  </p>
                  <p className="text-[11px] text-zinc-600">
                    Dihitung dari Total Adonan (Bagus + Reject). Bisa ubah angka realisasi bila pemakaian dapur berbeda.
                  </p>
                </div>
                {canViewCost && (
                  <div className="rounded-lg bg-[#141619] px-3 py-1.5 text-right">
                    <p className="text-[9px] font-bold uppercase text-[#F4C954]">Est. Biaya Bahan</p>
                    <p className="font-mono text-xs font-extrabold text-white">
                      {formatIdr(totalEstimatedMaterialCost)}
                    </p>
                  </div>
                )}
              </div>

              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                {estimatedMaterials.map((m) => (
                  <div
                    key={m.raw_material_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E8E4DA] bg-white px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-[#141619]">{m.name}</p>
                      <p className="font-mono text-[10px] text-zinc-500">
                        Resep: {m.expected_qty} {m.unit} · Sisa setelah pakai:{' '}
                        <strong className={m.stock_after < 0 ? 'text-rose-600' : 'text-emerald-700'}>
                          {m.stock_after} {m.unit}
                        </strong>
                        {m.stock_after < 0 && (
                          <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-rose-100 px-1 py-0.2 font-bold text-rose-700">
                            <AlertTriangle className="h-2.5 w-2.5" /> Stok minus (tetap bisa lanjut)
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={materialOverrideMap[m.raw_material_id] ?? String(m.expected_qty)}
                        onChange={(e) =>
                          setMaterialOverrideMap((prev) => ({
                            ...prev,
                            [m.raw_material_id]: e.target.value,
                          }))
                        }
                        title="Sesuaikan pemakaian aktual di dapur"
                        className="w-24 rounded-lg border border-[#DDD7C9] bg-[#FAF9F5] px-2 py-1 text-right font-mono text-xs font-bold text-[#141619]"
                      />
                      <span className="w-10 text-[11px] text-zinc-500">{m.unit}</span>
                      {canViewCost && (
                        <span className="w-24 text-right font-mono font-extrabold text-[#A6740A] tabular-nums">
                          {formatIdr(m.est_cost_idr)}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {can('production:allocate') && candidateOrderItems.length > 0 && (
            <div className="space-y-2 rounded-xl border border-sky-200/80 bg-sky-50/40 p-4">
              <p className="text-xs font-bold text-sky-950">
                Alokasi Hasil Bagus ke PO Terbuka (Opsional: sisa menjadi stok bebas)
              </p>
              <div className="space-y-2">
                {candidateOrderItems.map((c) => (
                  <div
                    key={c.order_item_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-100 bg-white px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-mono font-bold text-stone-900">{c.order_no}</span>
                      <span className="ml-1.5 rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] font-bold">
                        {c.outlet_code}
                      </span>
                      <p className="text-stone-600">
                        {c.product_name} · Sisa butuh:{' '}
                        <strong className="font-mono text-sky-800">
                          {c.remaining_production} {c.unit}
                        </strong>
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="text-[11px] text-stone-500">Alokasi:</label>
                      <input
                        type="number"
                        min="0"
                        max={c.remaining_production}
                        step="1"
                        value={allocMap[c.order_item_id] ?? ''}
                        onChange={(e) =>
                          setAllocMap((prev) => ({ ...prev, [c.order_item_id]: e.target.value }))
                        }
                        placeholder="0"
                        className="w-20 rounded-lg border border-[#DDD4C4] px-2 py-1 text-right font-mono text-xs"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {formError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#EFEAE0] pt-4">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-sm font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-stone-900 px-5 py-2 text-sm font-bold text-amber-50 hover:bg-stone-800 disabled:opacity-50"
            >
              {submitting ? 'Memposting Batch...' : 'Posting Batch & Ledger'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Master Direct Edit Batch Modal */}
      <Modal
        open={Boolean(editBatch)}
        onClose={() => setEditBatch(null)}
        title={`Edit Master: ${editBatch?.batch_no ?? ''}`}
        subtitle={`Input asli oleh ${editBatch?.created_by_name ?? 'Staf'}. Selisih hasil bagus otomatis membuat movement koreksi di ledger.`}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSaveMasterEditBatch} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-bold text-stone-700">Tanggal Produksi</label>
              <input
                type="date"
                required
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Jam Produksi (WIB)</label>
              <input
                type="time"
                required
                value={editTime}
                onChange={(e) => setEditTime(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">PIC Produksi</label>
              <input
                type="text"
                required
                value={editPic}
                onChange={(e) => setEditPic(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Catatan</label>
              <input
                type="text"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            {editItems.map((it, idx) => (
              <div
                key={it.item_id}
                className="grid grid-cols-12 items-end gap-2 rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] p-3 text-xs"
              >
                <div className="col-span-12 sm:col-span-4">
                  <p className="font-bold text-stone-900">{it.product_name}</p>
                  {it.min_good > 0 && (
                    <p className="text-[10px] text-amber-800">Min bagus (alokasi): {it.min_good}</p>
                  )}
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <label className="block text-[10px] font-bold text-emerald-800">Bagus</label>
                  <input
                    type="number"
                    min={it.min_good}
                    value={it.good_qty}
                    onChange={(e) => {
                      const next = [...editItems];
                      next[idx].good_qty = e.target.value;
                      setEditItems(next);
                    }}
                    className="mt-0.5 w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1 text-right font-mono"
                  />
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <label className="block text-[10px] font-bold text-rose-700">Reject</label>
                  <input
                    type="number"
                    min="0"
                    value={it.reject_qty}
                    onChange={(e) => {
                      const next = [...editItems];
                      next[idx].reject_qty = e.target.value;
                      setEditItems(next);
                    }}
                    className="mt-0.5 w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1 text-right font-mono"
                  />
                </div>
                <div className="col-span-4 sm:col-span-4">
                  <label className="block text-[10px] font-bold text-stone-600">Alasan Reject</label>
                  <input
                    type="text"
                    required={Number(it.reject_qty) > 0}
                    value={it.reject_reason}
                    onChange={(e) => {
                      const next = [...editItems];
                      next[idx].reject_reason = e.target.value;
                      setEditItems(next);
                    }}
                    className="mt-0.5 w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1"
                  />
                </div>
              </div>
            ))}
          </div>

          {editError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800">
              {editError}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#EFEAE0] pt-4">
            <button
              type="button"
              onClick={() => setEditBatch(null)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={editBusy}
              className="rounded-xl bg-slate-900 px-5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {editBusy ? 'Menyimpan...' : 'Simpan Perubahan Batch'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

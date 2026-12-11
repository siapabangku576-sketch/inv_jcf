import React, { useCallback, useEffect, useState } from 'react';
import { ChefHat, Clock, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type {
  OrderWithProgress,
  PaginatedResponse,
  Product,
  ProductionBatch,
  UserDirectoryItem,
} from '@shared/types.ts';
import { formatJakartaDate, getJakartaDateParts } from '@shared/utils.ts';
import { apiRequest, ApiError, generateIdempotencyKey } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  PaginationBar,
  useToast,
} from '../components/UiPrimitives.tsx';

interface BatchLineDraft {
  product_id: string;
  good_qty: string;
  reject_qty: string;
  reject_reason: string;
}

export function ProductionPage() {
  const { user, can } = useAuth();
  const { pushToast } = useToast();
  const isMaster = can('master:edit_any_data');

  const [batches, setBatches] = useState<PaginatedResponse<ProductionBatch> | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [openOrders, setOpenOrders] = useState<OrderWithProgress[]>([]);
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);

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
  }, [page, pageSize, search, createdByFilter]);

  useEffect(() => {
    apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory')
      .then((r) => setUsersDir(r.data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useRealtimeData(['production', 'orders', 'inventory'], () => {
    void loadData();
  });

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
        },
      });
      pushToast({
        type: 'success',
        title: `Batch ${created.batch_no} diposting`,
        description: 'Hasil bagus ditambahkan ke ledger stok & tersinkron otomatis ke seluruh tim.',
      });
      setModalOpen(false);
      setNotes('');
      setLines([{ product_id: '', good_qty: '20', reject_qty: '0', reject_reason: '' }]);
      setAllocMap({});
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
          reason: editReason.trim(),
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
        title: `Batch ${editBatch.batch_no} diperbarui oleh Master`,
        description: 'Selisih hasil bagus otomatis disesuaikan ke ledger stok + tercatat di audit log.',
      });
      setEditBatch(null);
      void loadData();
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : 'Gagal memperbarui batch');
    } finally {
      setEditBusy(false);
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
            className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-bold text-amber-50 shadow-sm hover:bg-stone-800"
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

      {/* Filters for Batch History */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Cari no batch, PIC, produk, atau nama penginput..."
            className="w-full rounded-xl border border-[#E2DACB] bg-[#FAF8F4] py-2 pl-9 pr-3 text-sm outline-none focus:border-amber-500 focus:bg-white"
          />
        </div>
        <select
          aria-label="Filter penginput batch"
          value={createdByFilter}
          onChange={(e) => {
            setCreatedByFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-xs font-medium text-stone-700"
        >
          <option value="">Semua Penginput</option>
          {usersDir.map((u) => (
            <option key={u.user_id} value={u.user_id}>
              {u.full_name}
            </option>
          ))}
        </select>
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
                    </div>

                    <div className="flex items-center gap-3">
                      <AuthorBadge
                        name={b.created_by_name}
                        role={b.created_by_role}
                        updatedByName={b.updated_by_name}
                      />
                      {isMaster && (
                        <button
                          type="button"
                          onClick={() => openMasterEditBatch(b)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-200"
                          title="Edit batch langsung oleh Master"
                        >
                          <Pencil className="h-3 w-3" /> Edit Master
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 overflow-x-auto rounded-xl border border-[#F0EAE0]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-stone-500">
                        <tr>
                          <th className="py-2 px-3">Produk</th>
                          <th className="py-2 px-3 text-right">Hasil Bagus</th>
                          <th className="py-2 px-3 text-right">Reject (Non-Stok)</th>
                          <th className="py-2 px-3">Alasan Reject</th>
                          <th className="py-2 px-3 text-right">Dialokasikan PO</th>
                          <th className="py-2 px-3 text-right">Stok Bebas</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F6F2EA] bg-white">
                        {b.items.map((item) => (
                          <tr key={item.id}>
                            <td className="py-2 px-3 font-semibold text-stone-900">{item.product_name}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                              +{item.good_qty} {item.unit_snapshot}
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-rose-700 tabular-nums">
                              {item.reject_qty > 0 ? `${item.reject_qty} ${item.unit_snapshot}` : '0'}
                            </td>
                            <td className="py-2 px-3 text-stone-500">{item.reject_reason || '—'}</td>
                            <td className="py-2 px-3 text-right font-mono text-sky-800 tabular-nums">
                              {item.allocated_qty ?? 0}
                            </td>
                            <td className="py-2 px-3 text-right font-mono text-stone-700 tabular-nums">
                              {item.unallocated_free_qty ?? 0}
                            </td>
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
                  <label className="block text-[11px] font-semibold text-stone-600">Produk *</label>
                  <select
                    required
                    value={line.product_id}
                    onChange={(e) => {
                      const next = [...lines];
                      next[idx].product_id = e.target.value;
                      setLines(next);
                    }}
                    className="mt-1 w-full rounded-lg border border-[#DDD4C4] bg-white px-2 py-1.5 text-xs"
                  >
                    <option value="">— Pilih Produk —</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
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

          {can('production:allocate') && candidateOrderItems.length > 0 && (
            <div className="space-y-2 rounded-xl border border-sky-200/80 bg-sky-50/40 p-4">
              <p className="text-xs font-bold text-sky-950">
                Alokasi Hasil Bagus ke PO Terbuka (Opsional — sisa menjadi stok bebas)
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
        title={`Edit Master — ${editBatch?.batch_no ?? ''}`}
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

          <div>
            <label className="block text-xs font-bold text-stone-700">
              Alasan Perubahan Master * (min 5 karakter)
            </label>
            <textarea
              required
              minLength={5}
              rows={2}
              value={editReason}
              onChange={(e) => setEditReason(e.target.value)}
              placeholder="Contoh: Koreksi hasil hitung QC akhir shift oleh Master"
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] p-2.5 text-sm"
            />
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
              disabled={editBusy || editReason.trim().length < 5}
              className="rounded-xl bg-stone-900 px-5 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800 disabled:opacity-50"
            >
              {editBusy ? 'Menyimpan...' : 'Simpan Koreksi Master'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

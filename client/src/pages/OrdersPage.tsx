import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Boxes,
  Check,
  CheckCircle2,
  ChefHat,
  ClipboardList,
  Clock,
  MapPin,
  Package,
  PackageCheck,
  Pencil,
  Plus,
  Trash2,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  OrderOperationalStatus,
  OrderTimelineEvent,
  OrderWithProgress,
  Outlet,
  PaginatedResponse,
  Product,
  UserDirectoryItem,
} from '@shared/types.ts';
import { formatJakartaDate, formatJakartaDateTime, getJakartaDateParts } from '@shared/utils.ts';
import { apiRequest, ApiError, generateIdempotencyKey } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  OrderStatusBadge,
  PaginationBar,
  ProgressBar,
  SearchInput,
  SingleSelect,
  useToast,
} from '../components/UiPrimitives.tsx';

function formatShortWibTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
  }).format(d);
  const timePart = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
  return `${datePart} · ${timePart}`;
}

function formatWibClockOnly(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return (
    new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d) + ' WIB'
  );
}

function formatWibDateOnly(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

function getOrderStageIndex(o: OrderWithProgress): number {
  if (o.cancelled_at) return -1;
  const tl = o.timeline ?? [];
  const hasDelivered = tl.some((e) => e.type === 'shipment_delivered') || o.status === 'Terkirim';
  if (hasDelivered && o.status === 'Terkirim') return 4;
  const hasDispatched = tl.some((e) => e.type === 'shipment_dispatched') || o.total_shipped_qty > 0;
  if (hasDispatched) return 3;
  const hasSj = tl.some((e) => e.type === 'shipment_created');
  if (hasSj) return 2;
  if (o.total_allocated_qty > 0) return 1;
  return 0;
}

function MiniShopeeStepper({ order }: { order: OrderWithProgress }) {
  const stage = getOrderStageIndex(order);
  const latest = order.timeline?.[0];

  if (order.cancelled_at) {
    return (
      <div className="space-y-1">
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-600">
          <XCircle className="h-3.5 w-3.5" /> Dibatalkan
        </span>
        {latest && (
          <p className="font-mono text-[10px] text-slate-400">
            {formatShortWibTime(latest.timestamp)} WIB
          </p>
        )}
      </div>
    );
  }

  const labels = ['PO', 'Siap', 'SJ', 'Kirim', 'Tiba'];
  return (
    <div className="min-w-[190px] space-y-1.5">
      <div className="flex items-center">
        {labels.map((lbl, idx) => {
          const done = idx <= stage;
          const isCurrent = idx === stage;
          return (
            <React.Fragment key={lbl}>
              <div className="flex flex-col items-center">
                <div
                  className={`flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold transition ${isCurrent
                    ? 'bg-emerald-600 text-white ring-3 ring-emerald-100'
                    : done
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-200 text-slate-400'
                    }`}
                  title={lbl}
                >
                  {done ? <Check className="h-2.5 w-2.5" /> : idx + 1}
                </div>
              </div>
              {idx < labels.length - 1 && (
                <div
                  className={`h-0.5 flex-1 ${idx < stage ? 'bg-blue-600' : 'bg-slate-200'
                    }`}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>
      {latest && (
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="truncate font-semibold text-slate-700" title={latest.title}>
            {latest.title}
          </span>
          <span className="shrink-0 font-mono font-semibold text-blue-700">
            {formatShortWibTime(latest.timestamp)}
          </span>
        </div>
      )}
    </div>
  );
}

function ShopeeOrderTracker({ order }: { order: OrderWithProgress }) {
  const tl = order.timeline ?? [];
  const stage = getOrderStageIndex(order);

  // Earliest timestamp for each milestone (chronological)
  const oldestFirst = [...tl].reverse();
  const findTs = (types: OrderTimelineEvent['type'][]) =>
    oldestFirst.find((e) => types.includes(e.type))?.timestamp ?? null;

  const steps = [
    {
      label: 'Pesanan Dibuat',
      icon: ClipboardList,
      ts: findTs(['order_created']) ?? order.created_at,
      done: stage >= 0,
    },
    {
      label: 'Alokasi Stok / Produksi',
      icon: Boxes,
      ts: findTs(['stock_allocated', 'production_allocated']),
      done: stage >= 1,
    },
    {
      label: 'Surat Jalan / Packing',
      icon: PackageCheck,
      ts: findTs(['shipment_created']),
      done: stage >= 2,
    },
    {
      label: 'Dalam Pengiriman',
      icon: Truck,
      ts: findTs(['shipment_dispatched']),
      done: stage >= 3,
    },
    {
      label: 'Diterima Cabang',
      icon: CheckCircle2,
      ts: findTs(['shipment_delivered']),
      done: stage >= 4,
    },
  ];

  const eventIcon = (type: OrderTimelineEvent['type']) => {
    switch (type) {
      case 'order_created':
        return ClipboardList;
      case 'order_updated':
        return Pencil;
      case 'stock_allocated':
        return Boxes;
      case 'production_allocated':
        return ChefHat;
      case 'shipment_created':
        return Package;
      case 'shipment_dispatched':
        return Truck;
      case 'shipment_delivered':
        return CheckCircle2;
      case 'order_cancelled':
      case 'shipment_cancelled':
        return XCircle;
      default:
        return Clock;
    }
  };

  return (
    <div className="space-y-5">
      {/* Shopee-Style 5-Step Horizontal Progress Stepper */}
      {!order.cancelled_at ? (
        <div className="rounded-xl border border-[#DDD4C7] bg-[#FAF7F2] p-5">
          <div className="flex items-start justify-between gap-1 overflow-x-auto pb-1">
            {steps.map((s, idx) => {
              const Icon = s.icon;
              const isCurrent = idx === stage;
              return (
                <React.Fragment key={s.label}>
                  <div className="flex min-w-[92px] flex-1 flex-col items-center text-center">
                    <div
                      className={`flex h-11 w-11 items-center justify-center rounded-full border-2 transition ${isCurrent
                        ? 'border-emerald-500 bg-emerald-600 text-white shadow-md shadow-emerald-600/25 ring-4 ring-emerald-100'
                        : s.done
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : 'border-slate-200 bg-white text-slate-400'
                        }`}
                    >
                      <Icon className="h-5 w-5" />
                    </div>
                    <p
                      className={`mt-2 text-[11px] font-bold leading-tight ${isCurrent
                        ? 'text-emerald-700'
                        : s.done
                          ? 'text-slate-900'
                          : 'text-slate-400'
                        }`}
                    >
                      {s.label}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                      {s.ts ? `${formatShortWibTime(s.ts)} WIB` : 'Menunggu'}
                    </p>
                  </div>
                  {idx < steps.length - 1 && (
                    <div className="mt-5 hidden h-0.5 w-8 shrink-0 sm:block lg:w-12">
                      <div
                        className={`h-full rounded-full ${idx < stage ? 'bg-blue-600' : 'bg-slate-200'
                          }`}
                      />
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
          <p className="font-bold">
            PO Dibatalkan pada {formatJakartaDateTime(order.cancelled_at)}
          </p>
          <p className="mt-0.5">Alasan: {order.cancellation_reason}</p>
        </div>
      )}

      {/* Shopee-Style Vertical Chronological Tracking Log (Newest on Top) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-emerald-600" />
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
              Riwayat Pelacakan Progres ({tl.length} Aktivitas Tercatat)
            </h3>
          </div>
          <span className="font-mono text-[11px] text-slate-400">Zona Waktu: WIB</span>
        </div>

        <div className="space-y-0">
          {tl.map((evt, idx) => {
            const isLatest = idx === 0;
            const isDanger =
              evt.type === 'order_cancelled' || evt.type === 'shipment_cancelled';
            const Icon = eventIcon(evt.type);

            return (
              <div key={evt.id} className="relative flex gap-4 pb-5 last:pb-0">
                {/* Left Timestamp Column (Shopee-style date & hour) */}
                <div className="w-24 shrink-0 pt-0.5 text-right sm:w-28">
                  <p
                    className={`font-mono text-xs font-extrabold tabular-nums ${isLatest
                      ? isDanger
                        ? 'text-rose-600'
                        : 'text-emerald-700'
                      : 'text-slate-700'
                      }`}
                  >
                    {formatWibClockOnly(evt.timestamp)}
                  </p>
                  <p className="font-mono text-[10px] text-slate-400">
                    {formatWibDateOnly(evt.timestamp)}
                  </p>
                </div>

                {/* Vertical Track + Dot */}
                <div className="relative flex flex-col items-center">
                  <div
                    className={`z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 ${isLatest
                      ? isDanger
                        ? 'border-rose-500 bg-rose-600 text-white ring-4 ring-rose-100'
                        : 'border-emerald-500 bg-emerald-600 text-white ring-4 ring-emerald-100'
                      : 'border-slate-200 bg-slate-50 text-slate-500'
                      }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </div>
                  {idx < tl.length - 1 && (
                    <div className="mt-1 w-0.5 flex-1 bg-slate-200" />
                  )}
                </div>

                {/* Event Content Card */}
                <div
                  className={`min-w-0 flex-1 rounded-xl border px-3.5 py-2.5 ${isLatest
                    ? isDanger
                      ? 'border-rose-200 bg-rose-50/50'
                      : 'border-emerald-200 bg-emerald-50/40'
                    : 'border-slate-100 bg-slate-50/50'
                    }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p
                      className={`text-xs font-extrabold ${isLatest
                        ? isDanger
                          ? 'text-rose-800'
                          : 'text-emerald-900'
                        : 'text-slate-800'
                        }`}
                    >
                      {evt.title}
                    </p>
                    {evt.ref_no && (
                      <span className="rounded bg-white px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700 ring-1 ring-slate-200">
                        {evt.ref_no}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    {evt.description}
                  </p>
                  <p className="mt-1.5 text-[10px] font-semibold text-slate-500">
                    Diinput oleh: <span className="text-slate-800">{evt.actor_name}</span>
                    {evt.actor_role ? ` (${evt.actor_role})` : ''}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function OrdersPage() {
  const { can } = useAuth();
  const { pushToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [orders, setOrders] = useState<PaginatedResponse<OrderWithProgress> | null>(null);
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [outletFilter, setOutletFilter] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderOperationalStatus | ''>(
    (searchParams.get('status') as OrderOperationalStatus) || ''
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [createOpen, setCreateOpen] = useState(false);
  const [detailOrder, setDetailOrder] = useState<OrderWithProgress | null>(null);
  const [detailTab, setDetailTab] = useState<'tracking' | 'items'>('tracking');
  const [editTarget, setEditTarget] = useState<OrderWithProgress | null>(null);
  const [editItems, setEditItems] = useState<Array<{ product_id: string; product_name: string; ordered_qty: string; min_floor: number }>>([]);
  const [editNotes, setEditNotes] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<OrderWithProgress | null>(null);

  // Fulfill directly from Gudang / Free Stock modal state
  const [fulfillTarget, setFulfillTarget] = useState<OrderWithProgress | null>(null);
  const [fulfillQtyMap, setFulfillQtyMap] = useState<Record<string, string>>({});
  const [fulfillNotes, setFulfillNotes] = useState('');
  const [fulfillError, setFulfillError] = useState<string | null>(null);
  const [fulfillSubmitting, setFulfillSubmitting] = useState(false);

  // Create form state
  const today = getJakartaDateParts().isoDate;
  const [outletId, setOutletId] = useState('');
  const [orderDate, setOrderDate] = useState(today);
  const [reqDeliveryDate, setReqDeliveryDate] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<Array<{ product_id: string; ordered_qty: string; notes: string }>>([
    { product_id: '', ordered_qty: '10', notes: '' },
  ]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Cancel state
  const [orderView, setOrderView] = useState<'active' | 'archived' | 'cancelled'>('active');
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        view: statusFilter ? 'all' : orderView,
        ...(search ? { search } : {}),
        ...(outletFilter ? { outletId: outletFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(createdByFilter ? { createdBy: createdByFilter } : {}),
      });
      const res = await apiRequest<PaginatedResponse<OrderWithProgress>>(`/api/orders?${qs}`);
      setOrders(res);
      // Keep open detail modal live-synced too!
      setDetailOrder((prev) => (prev ? res.data.find((x) => x.id === prev.id) ?? prev : null));
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, orderView, search, outletFilter, statusFilter, createdByFilter]);

  useEffect(() => {
    void Promise.all([
      apiRequest<PaginatedResponse<Outlet>>('/api/outlets?pageSize=100').then((r) => setOutlets(r.data)),
      apiRequest<PaginatedResponse<Product>>('/api/products?activeOnly=true&pageSize=100').then((r) =>
        setProducts(r.data)
      ),
      apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory').then((r) => setUsersDir(r.data)),
    ]);
  }, []);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  useRealtimeData(['orders', 'production', 'shipments', 'inventory'], () => {
    void loadOrders();
  });

  const activeOutlets = outlets.filter((o) => o.is_active);

  const openDetailModal = (o: OrderWithProgress, tab: 'tracking' | 'items' = 'tracking') => {
    setDetailOrder(o);
    setDetailTab(tab);
  };

  const handleAddLine = () => {
    setItems((prev) => [...prev, { product_id: '', ordered_qty: '10', notes: '' }]);
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);

    const chosenIds = items.map((i) => i.product_id).filter(Boolean);
    if (chosenIds.length !== items.length) {
      setFormError('Pilih produk untuk setiap baris pesanan');
      return;
    }
    if (new Set(chosenIds).size !== chosenIds.length) {
      setFormError('Produk yang sama tidak boleh muncul dua kali dalam satu PO');
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiRequest<OrderWithProgress>('/api/orders', {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey('create-order'),
        body: {
          outlet_id: outletId,
          order_date: orderDate,
          requested_delivery_date: reqDeliveryDate || null,
          notes: notes || null,
          items: items.map((i) => ({
            product_id: i.product_id,
            ordered_qty: Number(i.ordered_qty),
            notes: i.notes || null,
          })),
        },
      });
      pushToast({
        type: 'success',
        title: `PO ${created.order_no} berhasil dibuat`,
        description: `Tercatat atas akun Anda · Status awal: ${created.status}`,
      });
      setCreateOpen(false);
      setOutletId('');
      setNotes('');
      setReqDeliveryDate('');
      setItems([{ product_id: '', ordered_qty: '10', notes: '' }]);
      void loadOrders();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Gagal membuat PO');
    } finally {
      setSubmitting(false);
    }
  };

  const openEditOrder = (o: OrderWithProgress) => {
    setEditTarget(o);
    setEditNotes(o.notes ?? '');
    setEditReason('');
    setEditError(null);
    setEditItems(
      o.items.map((i) => ({
        product_id: i.product_id,
        product_name: i.product_name,
        ordered_qty: String(i.ordered_qty),
        min_floor: Math.max(i.allocated_good_qty, i.shipped_qty),
      }))
    );
  };

  const handleSaveEditOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || editSubmitting) return;
    setEditError(null);
    setEditSubmitting(true);
    try {
      const updated = await apiRequest<OrderWithProgress>(`/api/orders/${editTarget.id}`, {
        method: 'PATCH',
        body: {
          requested_delivery_date: editTarget.requested_delivery_date,
          notes: editNotes || null,
          reason: editReason.trim() || 'Pembaruan pesanan cabang',
          items: editItems.map((i) => ({
            product_id: i.product_id,
            ordered_qty: Number(i.ordered_qty),
          })),
        },
      });
      pushToast({
        type: 'success',
        title: `PO ${updated.order_no} berhasil diperbarui`,
        description: 'Riwayat perubahan otomatis tercatat di audit log.',
      });
      setEditTarget(null);
      if (detailOrder?.id === updated.id) setDetailOrder(updated);
      void loadOrders();
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : 'Gagal memperbarui PO');
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleCancelOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget || cancelling) return;
    setCancelling(true);
    try {
      const res = await apiRequest<OrderWithProgress>(`/api/orders/${cancelTarget.id}/cancel`, {
        method: 'POST',
        body: { reason: cancelReason.trim() },
      });
      pushToast({ type: 'info', title: `PO ${res.order_no} dibatalkan`, description: 'Histori dan audit tetap tersimpan.' });
      setCancelTarget(null);
      setCancelReason('');
      if (detailOrder?.id === res.id) setDetailOrder(res);
      void loadOrders();
    } catch (err) {
      pushToast({ type: 'error', title: 'Gagal membatalkan PO', description: err instanceof Error ? err.message : '' });
    } finally {
      setCancelling(false);
    }
  };

  const openFulfillFromStock = (o: OrderWithProgress) => {
    setFulfillTarget(o);
    setFulfillNotes('');
    setFulfillError(null);
    const initial: Record<string, string> = {};
    for (const item of o.items) {
      if (item.remaining_production > 0) {
        const autoQty = Math.min(item.remaining_production, item.available_free_stock ?? 0);
        initial[item.id] = autoQty > 0 ? String(autoQty) : '';
      }
    }
    setFulfillQtyMap(initial);
  };

  const handleFulfillFromStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fulfillTarget || fulfillSubmitting) return;
    setFulfillError(null);

    const reqItems = fulfillTarget.items
      .filter((i) => i.remaining_production > 0)
      .map((i) => ({
        order_item_id: i.id,
        qty: Number(fulfillQtyMap[i.id]) || 0,
      }))
      .filter((x) => x.qty > 0);

    if (reqItems.length === 0) {
      setFulfillError('Masukkan minimal 1 jumlah produk (> 0) yang akan diambil dari stok bebas gudang.');
      return;
    }

    setFulfillSubmitting(true);
    try {
      const updated = await apiRequest<OrderWithProgress>(
        `/api/orders/${fulfillTarget.id}/fulfill-from-stock`,
        {
          method: 'POST',
          idempotencyKey: generateIdempotencyKey(`fulfill-stock-${fulfillTarget.id.slice(0, 8)}`),
          body: {
            notes: fulfillNotes.trim() || null,
            items: reqItems,
          },
        }
      );
      pushToast({
        type: 'success',
        title: `PO ${updated.order_no} dipenuhi dari stok gudang`,
        description: `Status pesanan kini: ${updated.status} · Tercatat di riwayat pelacakan jam WIB.`,
      });
      setFulfillTarget(null);
      if (detailOrder?.id === updated.id) setDetailOrder(updated);
      void loadOrders();
    } catch (err) {
      setFulfillError(err instanceof ApiError ? err.message : 'Gagal memenuhi PO dari stok gudang');
    } finally {
      setFulfillSubmitting(false);
    }
  };

  const pageData = orders?.data ?? [];
  const waitingCount = pageData.filter((o) => o.status === 'Menunggu produksi' || o.status === 'Produksi').length;
  const readyCount = pageData.filter((o) => o.status === 'Siap dikirim' || o.status === 'Parsial').length;
  const doneCount = pageData.filter((o) => o.status === 'Terkirim').length;

  return (
    <div className="space-y-5">
      {/* WMS Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            Pesanan Cabang &amp; Pelacakan (PO)
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Pantau progres setiap pesanan cabang lengkap dengan riwayat jam WIB ala pelacakan ekspedisi &amp; penuhi langsung dari stok gudang atau produksi.
          </p>
        </div>
        {can('orders:write') && (
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setCreateOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C9921A] px-4 py-2.5 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
          >
            <Plus className="h-4 w-4" /> Buat PO Baru
          </button>
        )}
      </div>

      {/* WMS Compact Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total PO (Filter)</p>
          <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {orders?.total ?? 0}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Menunggu / Proses</p>
          <p className="mt-1 font-mono text-2xl font-extrabold text-sky-700 tabular-nums">{waitingCount}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Siap / Parsial Kirim</p>
          <p className="mt-1 font-mono text-2xl font-extrabold text-amber-600 tabular-nums">{readyCount}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Terkirim Penuh</p>
          <p className="mt-1 font-mono text-2xl font-extrabold text-emerald-600 tabular-nums">{doneCount}</p>
        </div>
      </div>

      {/* Active vs Archive Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
          {[
            { id: 'active' as const, label: 'Pesanan Aktif' },
            { id: 'archived' as const, label: 'Arsip Terkirim' },
            { id: 'cancelled' as const, label: 'Dibatalkan' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setOrderView(t.id);
                setStatusFilter('');
                setSearchParams({});
                setPage(1);
              }}
              className={`rounded-lg px-4 py-2 text-xs font-bold transition ${orderView === t.id && !statusFilter
                ? 'bg-[#141619] text-[#F4C954] shadow-2xs'
                : 'text-slate-600 hover:bg-slate-100'
                }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-slate-500">
          {orderView === 'active'
            ? 'PO berstatus Terkirim otomatis pindah ke tab Arsip Terkirim.'
            : orderView === 'archived'
              ? 'Menampilkan arsip seluruh PO yang telah terkirim penuh.'
              : 'PO dibatalkan otomatis mengembalikan stok terpesan ke Gudang Pusat.'}
        </span>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
        <SearchInput
          value={search}
          onChange={(v) => {
            setSearch(v);
            setPage(1);
          }}
          placeholder="Cari no PO, outlet, produk, atau nama penginput..."
          resultCount={orders?.total}
          className="min-w-[240px] flex-1"
        />
        <SingleSelect
          ariaLabel="Filter outlet"
          prefixLabel="Outlet"
          className="min-w-[195px]"
          value={outletFilter}
          onChange={(v) => {
            setOutletFilter(v);
            setPage(1);
          }}
          options={[
            { value: '', label: 'Semua Outlet' },
            ...outlets.map((o) => ({ value: o.id, label: o.name, badge: o.code })),
          ]}
        />
        <SingleSelect
          ariaLabel="Filter penginput PO"
          prefixLabel="Penginput"
          className="min-w-[195px]"
          value={createdByFilter}
          onChange={(v) => {
            setCreatedByFilter(v);
            setPage(1);
          }}
          options={[
            { value: '', label: 'Semua Penginput' },
            ...usersDir.map((u) => ({ value: u.user_id, label: u.full_name })),
          ]}
        />
        <SingleSelect
          ariaLabel="Filter status"
          prefixLabel="Status"
          className="min-w-[195px]"
          value={statusFilter}
          onChange={(val) => {
            const v = val as OrderOperationalStatus | '';
            setStatusFilter(v);
            setPage(1);
            if (v) setSearchParams({ status: v });
            else setSearchParams({});
          }}
          options={[
            { value: '', label: 'Semua Status' },
            { value: 'Menunggu produksi', label: 'Menunggu produksi', dotColor: 'slate' },
            { value: 'Produksi', label: 'Produksi', dotColor: 'sky' },
            { value: 'Siap dikirim', label: 'Siap dikirim', dotColor: 'amber' },
            { value: 'Parsial', label: 'Parsial', dotColor: 'gold' },
            { value: 'Terkirim', label: 'Terkirim', dotColor: 'emerald' },
            { value: 'Dibatalkan', label: 'Dibatalkan', dotColor: 'rose' },
          ]}
        />
      </div>

      {/* WMS Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
        {loading && !orders ? (
          <div className="p-10 text-center text-sm text-slate-500">Memuat data pesanan...</div>
        ) : !orders || orders.data.length === 0 ? (
          <EmptyState
            title="Belum ada pesanan yang sesuai filter"
            description="Ubah kriteria pencarian atau buat Pesanan Cabang (PO) baru untuk mulai memproses pemenuhan stok dan pengiriman."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Nomor PO &amp; Outlet</th>
                    <th className="px-4 py-3">Progres Pelacakan</th>
                    <th className="px-4 py-3">Diinput Oleh</th>
                    <th className="px-4 py-3 text-right">Qty (Pesan/Siap/Kirim)</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.data.map((o) => (
                    <tr key={o.id} className="transition hover:bg-blue-50/30">
                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openDetailModal(o, 'tracking')}
                            className="font-mono text-xs font-extrabold text-slate-900 hover:text-blue-700 hover:underline"
                          >
                            {o.order_no}
                          </button>
                          <span
                            className={`rounded px-1.5 py-0.2 text-[9px] font-bold ${o.order_source === 'branch'
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-slate-100 text-slate-600'
                              }`}
                          >
                            {o.order_source === 'branch' ? 'Req Cabang' : 'Manual Pusat'}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-blue-800 ring-1 ring-blue-200/70">
                            {o.outlet_code}
                          </span>
                          <span className="text-xs font-semibold text-slate-700">{o.outlet_name}</span>
                        </div>
                        <p className="mt-0.5 text-[10px] text-slate-400">
                          {formatJakartaDate(o.order_date)} · {o.items.length} SKU
                          {o.requested_delivery_date ? ` · Target: ${formatJakartaDate(o.requested_delivery_date)}` : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        <button
                          type="button"
                          onClick={() => openDetailModal(o, 'tracking')}
                          className="w-full rounded-xl border border-transparent p-1.5 text-left transition hover:border-blue-200 hover:bg-white"
                          title="Klik untuk buka pelacakan lengkap ala Shopee"
                        >
                          <MiniShopeeStepper order={o} />
                        </button>
                      </td>
                      <td className="px-4 py-3.5">
                        <AuthorBadge
                          name={o.created_by_name}
                          role={o.created_by_role}
                          updatedByName={o.updated_by_name}
                          entityTable="orders"
                          entityId={o.id}
                          entityLabel={o.order_no}
                        />
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                        <div>
                          <strong className="text-slate-900">{o.total_ordered_qty}</strong>{' '}
                          <span className="text-slate-300">/</span>{' '}
                          <strong className="text-blue-700">{o.total_allocated_qty}</strong>{' '}
                          <span className="text-slate-300">/</span>{' '}
                          <strong className="text-emerald-700">{o.total_shipped_qty}</strong>
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-400">
                          {o.total_remaining_production > 0
                            ? `sisa butuh ${o.total_remaining_production}`
                            : o.total_remaining_ship > 0
                              ? `siap kirim ${o.total_remaining_ship}`
                              : 'selesai'}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <OrderStatusBadge status={o.status} />
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openDetailModal(o, 'tracking')}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-100"
                            title="Lacak progres pesanan per jam"
                          >
                            <MapPin className="h-3.5 w-3.5" /> Lacak
                          </button>
                          {can('orders:fulfill_stock') &&
                            !o.cancelled_at &&
                            o.total_remaining_production > 0 && (
                              <button
                                type="button"
                                onClick={() => openFulfillFromStock(o)}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white shadow-2xs hover:bg-emerald-700"
                                title="Penuhi pesanan langsung dari stok bebas gudang"
                              >
                                <Boxes className="h-3.5 w-3.5" /> Penuhi Stok
                              </button>
                            )}
                          {can('orders:write') &&
                            !o.cancelled_at &&
                            o.status !== 'Terkirim' && (
                              <button
                                type="button"
                                onClick={() => openEditOrder(o)}
                                className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                title="Edit PO"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                          {can('orders:cancel') &&
                            !o.cancelled_at &&
                            o.total_shipped_qty === 0 && (
                              <button
                                type="button"
                                onClick={() => setCancelTarget(o)}
                                className="rounded-lg border border-rose-200 px-2 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                                title="Batalkan PO"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={orders.page}
              totalPages={orders.totalPages}
              total={orders.total}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </>
        )}
      </div>

      {/* Create PO Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Buat Pesanan Cabang (PO)"
        subtitle="Nomor PO otomatis mengikuti pola aktif dengan counter terkunci di server."
      >
        <form onSubmit={handleCreateOrder} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-bold text-slate-700">Outlet Pemesan *</label>
              <select
                required
                value={outletId}
                onChange={(e) => setOutletId(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              >
                <option value="">Pilih Outlet Aktif</option>
                {activeOutlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code} - {o.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700">Tanggal Pesan *</label>
              <input
                type="date"
                required
                value={orderDate}
                onChange={(e) => setOrderDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700">
                Tanggal Kirim Diminta (Opsional)
              </label>
              <input
                type="date"
                min={orderDate}
                value={reqDeliveryDate}
                onChange={(e) => setReqDeliveryDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700">Catatan PO</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Catatan operasional pengiriman/produksi"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="space-y-2.5 pt-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Daftar Produk Pesanan
              </span>
              <button
                type="button"
                onClick={handleAddLine}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-800 hover:bg-blue-100"
              >
                <Plus className="h-3.5 w-3.5" /> Tambah Baris
              </button>
            </div>

            {items.map((line, idx) => (
              <div
                key={idx}
                className="grid grid-cols-12 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5"
              >
                <div className="col-span-7">
                  <select
                    required
                    value={line.product_id}
                    onChange={(e) => {
                      const next = [...items];
                      next[idx].product_id = e.target.value;
                      setItems(next);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
                  >
                    <option value="">Pilih Produk Kue</option>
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
                    min="1"
                    step="1"
                    required
                    value={line.ordered_qty}
                    onChange={(e) => {
                      const next = [...items];
                      next[idx].ordered_qty = e.target.value;
                      setItems(next);
                    }}
                    placeholder="Qty"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs outline-none focus:border-blue-500"
                  />
                </div>
                <div className="col-span-2 flex justify-end">
                  <button
                    type="button"
                    disabled={items.length === 1}
                    onClick={() => setItems(items.filter((_, i) => i !== idx))}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                    aria-label="Hapus baris"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {formError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#C9921A] px-5 py-2 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
            >
              {submitting ? 'Menyimpan PO...' : 'Simpan Pesanan (PO)'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Shopee-Style Tracking & Order Detail Modal */}
      <Modal
        open={Boolean(detailOrder)}
        onClose={() => setDetailOrder(null)}
        title={`Lacak Pesanan: ${detailOrder?.order_no ?? ''}`}
        subtitle={
          detailOrder
            ? `[${detailOrder.outlet_code}] ${detailOrder.outlet_name} · Dibuat ${formatJakartaDateTime(detailOrder.created_at)} oleh ${detailOrder.created_by_name}`
            : ''
        }
        maxWidth="max-w-3xl"
      >
        {detailOrder && (
          <div className="space-y-4">
            {/* Top Action & Tabs Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setDetailTab('tracking')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${detailTab === 'tracking'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                    }`}
                >
                  <MapPin className="h-3.5 w-3.5" /> Lacak Progres ({detailOrder.timeline?.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('items')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${detailTab === 'items'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                    }`}
                >
                  <Package className="h-3.5 w-3.5" /> Rincian SKU ({detailOrder.items.length})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <OrderStatusBadge status={detailOrder.status} />
                {can('orders:fulfill_stock') &&
                  !detailOrder.cancelled_at &&
                  detailOrder.total_remaining_production > 0 && (
                    <button
                      type="button"
                      onClick={() => openFulfillFromStock(detailOrder)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      <Boxes className="h-3.5 w-3.5" /> Penuhi dari Stok Gudang
                    </button>
                  )}
              </div>
            </div>

            {detailTab === 'tracking' ? (
              <ShopeeOrderTracker order={detailOrder} />
            ) : (
              <div className="space-y-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
                  <p>
                    Tanggal Pesan: <strong className="text-slate-900">{formatJakartaDate(detailOrder.order_date)}</strong>
                    {detailOrder.requested_delivery_date
                      ? ` · Target Kirim: ${formatJakartaDate(detailOrder.requested_delivery_date)}`
                      : ''}
                  </p>
                  {detailOrder.notes && <p className="mt-1">Catatan: {detailOrder.notes}</p>}
                </div>

                {detailOrder.items.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-white p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{item.product_name}</p>
                        <p className="font-mono text-xs text-slate-400">
                          {item.product_sku || '-'}
                          {(item.allocated_from_production_qty ?? 0) > 0 || (item.allocated_from_stock_qty ?? 0) > 0 ? (
                            <span className="ml-2 font-sans text-[11px] text-slate-500">
                              (Produksi: <strong>{item.allocated_from_production_qty ?? 0}</strong> · Stok Gudang: <strong className="text-emerald-700">{item.allocated_from_stock_qty ?? 0}</strong>)
                            </span>
                          ) : null}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-3 font-mono text-xs tabular-nums">
                        <span>
                          Pesan: <strong>{item.ordered_qty}</strong> {item.unit_snapshot}
                        </span>
                        <span className="text-blue-700">
                          Alokasi: <strong>{item.allocated_good_qty}</strong>
                        </span>
                        <span className="text-emerald-700">
                          Kirim: <strong>{item.shipped_qty}</strong>
                        </span>
                        <span className="text-slate-500">
                          Sisa Butuh: <strong>{item.remaining_production}</strong>
                        </span>
                        <span className="text-amber-700">
                          Siap Kirim: <strong>{item.remaining_ship}</strong>
                        </span>
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      <div>
                        <p className="mb-1 text-[11px] font-medium text-slate-500">
                          Pemenuhan Stok / Produksi ({item.allocated_good_qty}/{item.ordered_qty})
                        </p>
                        <ProgressBar
                          value={item.allocated_good_qty}
                          max={item.ordered_qty}
                          colorClass="bg-blue-600"
                        />
                      </div>
                      <div>
                        <p className="mb-1 text-[11px] font-medium text-slate-500">
                          Pengiriman ke Cabang ({item.shipped_qty}/{item.ordered_qty})
                        </p>
                        <ProgressBar
                          value={item.shipped_qty}
                          max={item.ordered_qty}
                          colorClass="bg-emerald-500"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Edit PO Modal */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit ${editTarget?.order_no ?? ''}`}
        subtitle="Perubahan kuantitas tidak boleh kurang dari qty yang sudah dialokasikan/dikirim dan wajib menyertakan alasan."
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveEditOrder} className="space-y-4">
          <div className="space-y-2">
            {editItems.map((item, idx) => (
              <div
                key={item.product_id}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"
              >
                <div>
                  <p className="font-semibold text-slate-900">{item.product_name}</p>
                  {item.min_floor > 0 && (
                    <p className="text-[11px] text-amber-800">
                      Batas minimal (sudah dialokasikan/dikirim): <strong className="font-mono">{item.min_floor}</strong>
                    </p>
                  )}
                </div>
                <input
                  type="number"
                  min={Math.max(item.min_floor, 1)}
                  step="1"
                  required
                  value={item.ordered_qty}
                  onChange={(e) => {
                    const next = [...editItems];
                    next[idx].ordered_qty = e.target.value;
                    setEditItems(next);
                  }}
                  className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs"
                />
              </div>
            ))}
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700">Catatan PO</label>
            <input
              type="text"
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {editError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800">
              {editError}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setEditTarget(null)}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={editSubmitting}
              className="rounded-lg bg-[#C9921A] px-5 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
            >
              {editSubmitting ? 'Menyimpan...' : 'Simpan Perubahan PO'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Fulfill Order Directly from Warehouse Free Stock Modal */}
      <Modal
        open={Boolean(fulfillTarget)}
        onClose={() => setFulfillTarget(null)}
        title={`Penuhi Pesanan dari Stok Gudang: ${fulfillTarget?.order_no ?? ''}`}
        subtitle="Ambil langsung dari stok bebas gudang yang sudah ready tanpa harus menunggu batch produksi baru."
        maxWidth="max-w-2xl"
      >
        {fulfillTarget && (
          <form onSubmit={handleFulfillFromStock} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950">
              <div>
                <p className="font-bold">
                  {fulfillTarget.outlet_code} - {fulfillTarget.outlet_name}
                </p>
                <p className="text-emerald-800">
                  Sisa kebutuhan pesanan: <strong className="font-mono">{fulfillTarget.total_remaining_production}</strong> unit
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const auto: Record<string, string> = {};
                  for (const it of fulfillTarget.items) {
                    if (it.remaining_production > 0) {
                      const m = Math.min(it.remaining_production, it.available_free_stock ?? 0);
                      auto[it.id] = m > 0 ? String(m) : '';
                    }
                  }
                  setFulfillQtyMap(auto);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Isi Otomatis dari Stok Bebas
              </button>
            </div>

            <div className="space-y-2.5">
              {fulfillTarget.items
                .filter((i) => i.remaining_production > 0)
                .map((item) => {
                  const freeStock = item.available_free_stock ?? 0;
                  const maxAllowed = Math.min(item.remaining_production, freeStock);
                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-slate-900">{item.product_name}</p>
                        <div className="mt-1 flex flex-wrap gap-3 text-[11px]">
                          <span className="text-slate-600">
                            Sisa Butuh PO:{' '}
                            <strong className="font-mono text-slate-900">
                              {item.remaining_production} {item.unit_snapshot}
                            </strong>
                          </span>
                          <span
                            className={
                              freeStock > 0
                                ? 'font-bold text-emerald-700'
                                : 'font-bold text-rose-700'
                            }
                          >
                            Stok Bebas Gudang: <span className="font-mono">{freeStock}</span>{' '}
                            {item.unit_snapshot}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {maxAllowed > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setFulfillQtyMap((prev) => ({
                                ...prev,
                                [item.id]: String(maxAllowed),
                              }))
                            }
                            className="rounded-lg bg-blue-100 px-2 py-1 text-[10px] font-bold text-blue-900 hover:bg-blue-200"
                          >
                            Maks ({maxAllowed})
                          </button>
                        )}
                        <input
                          type="number"
                          min="0"
                          max={maxAllowed}
                          step="1"
                          disabled={maxAllowed <= 0}
                          value={fulfillQtyMap[item.id] ?? ''}
                          onChange={(e) =>
                            setFulfillQtyMap((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          placeholder={maxAllowed > 0 ? '0' : 'Kosong'}
                          className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs disabled:bg-slate-100 disabled:text-slate-400"
                        />
                      </div>
                    </div>
                  );
                })}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700">
                Catatan Pemenuhan Stok (Opsional)
              </label>
              <input
                type="text"
                value={fulfillNotes}
                onChange={(e) => setFulfillNotes(e.target.value)}
                placeholder="Contoh: Diambil dari stok ready chiller pagi"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            {fulfillError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800">
                {fulfillError}
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={() => setFulfillTarget(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={fulfillSubmitting}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Boxes className="h-3.5 w-3.5" />
                {fulfillSubmitting ? 'Mengalokasikan Stok...' : 'Alokasikan dari Stok Gudang'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Cancel Confirmation Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Batalkan ${cancelTarget?.order_no ?? ''}`}
        subtitle="Qty yang sudah dialokasikan ke PO ini otomatis dikembalikan menjadi Stok Bebas di Gudang Pusat."
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCancelOrder} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700">
              Alasan Pembatalan * (minimal 5 karakter)
            </label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Contoh: Outlet mengubah jadwal pengiriman ke minggu depan"
              className="mt-1.5 w-full rounded-xl border border-slate-300 p-3 text-sm outline-none focus:border-rose-500"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCancelTarget(null)}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
            >
              Tutup
            </button>
            <button
              type="submit"
              disabled={cancelling || cancelReason.trim().length < 5}
              className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {cancelling ? 'Membatalkan...' : 'Konfirmasi Batalkan PO'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

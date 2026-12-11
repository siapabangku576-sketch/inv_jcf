import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  Boxes,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  MapPin,
  Package,
  PackageCheck,
  Plus,
  Search,
  ShoppingBag,
  Store,
  Trash2,
  Truck,
  XCircle,
} from 'lucide-react';
import {
  OUTLET_MOVEMENT_LABELS,
  type OrderOperationalStatus,
  type OrderWithProgress,
  type OutletInventoryBalance,
  type OutletInventoryMovement,
  type OutletMovementType,
  type PaginatedResponse,
  type Product,
  type Shipment,
  type ShipmentStatus,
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
  ShipmentStatusBadge,
  StockStatusBadge,
  useToast,
} from '../components/UiPrimitives.tsx';

interface OutletPortalOverview {
  outlet: {
    id: string;
    code: string;
    name: string;
    area: string | null;
    address: string | null;
    contact_name: string | null;
    phone: string | null;
  };
  date_from: string;
  date_to: string;
  kpis: {
    total_on_hand: number;
    in_transit_qty: number;
    low_stock_count: number;
    out_of_stock_count: number;
    pending_incoming_shipments: number;
    active_orders_count: number;
    period_daily_sales_qty: number;
    period_non_sale_out_qty: number;
    period_received_qty: number;
  };
}

type PortalSection = 'overview' | 'receive' | 'request' | 'stock' | 'opname';

type UsageMovementType =
  | 'opening_store'
  | 'daily_sale'
  | 'waste_damage'
  | 'internal_use'
  | 'stock_loss'
  | 'other_out'
  | 'adjustment_in';

const USAGE_OPTIONS: Array<{
  value: UsageMovementType;
  label: string;
  hint: string;
  isOutbound: boolean;
}> = [
  {
    value: 'opening_store',
    label: 'Tambah Stok Awal Cabang (+)',
    hint: 'Menambahkan saldo stok awal / cutover produk yang sudah tersedia di etalase atau chiller toko cabang.',
    isOutbound: false,
  },
  {
    value: 'daily_sale',
    label: 'Penjualan Harian',
    hint: 'Mengurangi stok toko berdasarkan hasil penjualan kasir harian.',
    isOutbound: true,
  },
  {
    value: 'waste_damage',
    label: 'Rusak / Basi / Expired',
    hint: 'Produk rusak kemasan, jatuh, basi, atau melewati batas simpan.',
    isOutbound: true,
  },
  {
    value: 'internal_use',
    label: 'Display / Tester / Internal',
    hint: 'Pemakaian sample pelanggan, tester etalase, atau konsumsi promo internal.',
    isOutbound: true,
  },
  {
    value: 'stock_loss',
    label: 'Selisih / Hilang Opname',
    hint: 'Pengurangan stok akibat selisih hasil stock opname fisik toko.',
    isOutbound: true,
  },
  {
    value: 'other_out',
    label: 'Pengurangan Lainnya',
    hint: 'Pengeluaran stok di luar penjualan harian dengan keterangan wajib.',
    isOutbound: true,
  },
  {
    value: 'adjustment_in',
    label: 'Koreksi Masuk Opname (+)',
    hint: 'Penambahan stok toko jika hasil opname fisik lebih banyak dari catatan.',
    isOutbound: false,
  },
];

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

function formatShortWib(iso?: string | null): string {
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

function formatWibClock(iso?: string | null): string {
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

function getOrderStage(o: OrderWithProgress): number {
  if (o.cancelled_at) return -1;
  const tl = o.timeline ?? [];
  if (o.status === 'Terkirim' || tl.some((e) => e.type === 'shipment_delivered')) return 4;
  if (o.total_shipped_qty > 0 || tl.some((e) => e.type === 'shipment_dispatched')) return 3;
  if (tl.some((e) => e.type === 'shipment_created')) return 2;
  if (o.total_allocated_qty > 0) return 1;
  return 0;
}

function MiniProgressStepper({ order }: { order: OrderWithProgress }) {
  const stage = getOrderStage(order);
  const latest = order.timeline?.[0];

  if (order.cancelled_at) {
    return (
      <div className="space-y-0.5">
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-600">
          <XCircle className="h-3.5 w-3.5" /> Dibatalkan
        </span>
        {latest && <p className="font-mono text-[10px] text-slate-400">{formatShortWib(latest.timestamp)}</p>}
      </div>
    );
  }

  const steps = ['PO', 'Siap', 'SJ', 'Kirim', 'Tiba'];
  return (
    <div className="min-w-[180px] space-y-1.5">
      <div className="flex items-center">
        {steps.map((lbl, idx) => {
          const done = idx <= stage;
          const current = idx === stage;
          return (
            <React.Fragment key={lbl}>
              <div
                className={`flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold ${
                  current
                    ? 'bg-emerald-600 text-white ring-3 ring-emerald-100'
                    : done
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-200 text-slate-400'
                }`}
                title={lbl}
              >
                {done ? <Check className="h-2.5 w-2.5" /> : idx + 1}
              </div>
              {idx < steps.length - 1 && (
                <div className={`h-0.5 flex-1 ${idx < stage ? 'bg-blue-600' : 'bg-slate-200'}`} />
              )}
            </React.Fragment>
          );
        })}
      </div>
      {latest && (
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="truncate font-semibold text-slate-700">{latest.title}</span>
          <span className="shrink-0 font-mono font-semibold text-blue-700">
            {formatShortWib(latest.timestamp)}
          </span>
        </div>
      )}
    </div>
  );
}

export function OutletPortalPage({ section = 'overview' }: { section?: PortalSection }) {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const today = getJakartaDateParts().isoDate;
  const firstOfMonth = `${today.slice(0, 7)}-01`;

  const [dateFrom, setDateFrom] = useState(firstOfMonth);
  const [dateTo, setDateTo] = useState(today);
  const [overview, setOverview] = useState<OutletPortalOverview | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [allBalances, setAllBalances] = useState<OutletInventoryBalance[]>([]);

  // Tab 1: Incoming Shipments
  const [shipmentsRes, setShipmentsRes] = useState<PaginatedResponse<Shipment> | null>(null);
  const [shipStatus, setShipStatus] = useState<ShipmentStatus | ''>('');
  const [shipPage, setShipPage] = useState(1);
  const [shipPageSize, setShipPageSize] = useState(10);

  // Tab 2: Branch Orders (PO)
  const [ordersRes, setOrdersRes] = useState<PaginatedResponse<OrderWithProgress> | null>(null);
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStatus, setOrderStatus] = useState<OrderOperationalStatus | ''>('');
  const [orderPage, setOrderPage] = useState(1);
  const [orderPageSize, setOrderPageSize] = useState(10);

  // Tab 3: Store Inventory & Movements
  const [invRes, setInvRes] = useState<PaginatedResponse<OutletInventoryBalance> | null>(null);
  const [invSearch, setInvSearch] = useState('');
  const [invStatus, setInvStatus] = useState('');
  const [invPage, setInvPage] = useState(1);
  const [invPageSize, setInvPageSize] = useState(10);

  const [movRes, setMovRes] = useState<PaginatedResponse<OutletInventoryMovement> | null>(null);
  const [movSearch, setMovSearch] = useState('');
  const [movType, setMovType] = useState<OutletMovementType | ''>('');
  const [movPage, setMovPage] = useState(1);
  const [movPageSize, setMovPageSize] = useState(10);

  const [loading, setLoading] = useState(true);

  // Receive shipment modal (receiver name is automatic from branch identity!)
  const [receiveTarget, setReceiveTarget] = useState<Shipment | null>(null);
  const [receiveNotes, setReceiveNotes] = useState('');
  const [submittingReceive, setSubmittingReceive] = useState(false);

  // Branch Stock Opname (SO) state
  const [soDate, setSoDate] = useState(today);
  const [soNotes, setSoNotes] = useState('');
  const [soPhysicalMap, setSoPhysicalMap] = useState<Record<string, string>>({});
  const [submittingSo, setSubmittingSo] = useState(false);

  // Track PO modal
  const [trackOrder, setTrackOrder] = useState<OrderWithProgress | null>(null);

  // Create PO Request modal
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poDate, setPoDate] = useState(today);
  const [poDeliveryDate, setPoDeliveryDate] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [poItems, setPoItems] = useState<Array<{ product_id: string; ordered_qty: number; notes: string }>>([
    { product_id: '', ordered_qty: 10, notes: '' },
  ]);
  const [submittingPo, setSubmittingPo] = useState(false);

  // Record Daily Sale / Stock Usage modal
  const [usageModalOpen, setUsageModalOpen] = useState(false);
  const [usageType, setUsageType] = useState<UsageMovementType>('daily_sale');
  const [usageDate, setUsageDate] = useState(today);
  const [usageReason, setUsageReason] = useState('');
  const [usageItems, setUsageItems] = useState<Array<{ product_id: string; qty: number; item_note: string }>>([
    { product_id: '', qty: 1, item_note: '' },
  ]);
  const [submittingUsage, setSubmittingUsage] = useState(false);

  const loadReferenceData = useCallback(async () => {
    try {
      const [prods, fullBal] = await Promise.all([
        apiRequest<PaginatedResponse<Product>>('/api/products?activeOnly=true&pageSize=100'),
        apiRequest<PaginatedResponse<OutletInventoryBalance>>(
          `/api/outlet/inventory?dateFrom=${dateFrom}&dateTo=${dateTo}&page=1&pageSize=100`
        ),
      ]);
      setProducts(prods.data);
      setAllBalances(fullBal.data);
    } catch {
      // handled in main load
    }
  }, [dateFrom, dateTo]);

  const loadAll = useCallback(async () => {
    try {
      const shipQs = new URLSearchParams({
        page: String(shipPage),
        pageSize: String(shipPageSize),
        ...(shipStatus ? { status: shipStatus } : {}),
      });
      const orderQs = new URLSearchParams({
        page: String(orderPage),
        pageSize: String(orderPageSize),
        ...(orderSearch ? { search: orderSearch } : {}),
        ...(orderStatus ? { status: orderStatus } : {}),
      });
      const invQs = new URLSearchParams({
        dateFrom,
        dateTo,
        page: String(invPage),
        pageSize: String(invPageSize),
        ...(invSearch ? { search: invSearch } : {}),
        ...(invStatus ? { status: invStatus } : {}),
      });
      const movQs = new URLSearchParams({
        dateFrom,
        dateTo,
        page: String(movPage),
        pageSize: String(movPageSize),
        ...(movSearch ? { search: movSearch } : {}),
        ...(movType ? { movementType: movType } : {}),
      });

      const [ov, sh, ord, inv, mov] = await Promise.all([
        apiRequest<OutletPortalOverview>(`/api/outlet/overview?dateFrom=${dateFrom}&dateTo=${dateTo}`),
        apiRequest<PaginatedResponse<Shipment>>(`/api/outlet/shipments?${shipQs.toString()}`),
        apiRequest<PaginatedResponse<OrderWithProgress>>(`/api/outlet/orders?${orderQs.toString()}`),
        apiRequest<PaginatedResponse<OutletInventoryBalance>>(`/api/outlet/inventory?${invQs.toString()}`),
        apiRequest<PaginatedResponse<OutletInventoryMovement>>(`/api/outlet/movements?${movQs.toString()}`),
      ]);

      setOverview(ov);
      setShipmentsRes(sh);
      setOrdersRes(ord);
      setInvRes(inv);
      setMovRes(mov);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal memuat Portal Cabang',
        description: err instanceof ApiError ? err.message : 'Kesalahan jaringan',
      });
    } finally {
      setLoading(false);
    }
  }, [
    dateFrom,
    dateTo,
    shipPage,
    shipPageSize,
    shipStatus,
    orderPage,
    orderPageSize,
    orderSearch,
    orderStatus,
    invPage,
    invPageSize,
    invSearch,
    invStatus,
    movPage,
    movPageSize,
    movSearch,
    movType,
    pushToast,
  ]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  useRealtimeData(['orders', 'shipments', 'outlet_inventory'], () => {
    void loadAll();
    void loadReferenceData();
  });

  const stockMap = new Map<string, OutletInventoryBalance>();
  for (const b of allBalances) {
    stockMap.set(b.product_id, b);
  }

  const autoReceiverName = overview?.outlet.name
    ? `${overview.outlet.name} (${user?.full_name ?? 'PIC Cabang'})`
    : user?.full_name ?? 'PIC Cabang';

  const openReceiveModal = (sh: Shipment) => {
    setReceiveTarget(sh);
    setReceiveNotes('');
  };

  const handleConfirmReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiveTarget) return;
    setSubmittingReceive(true);
    try {
      await apiRequest(`/api/outlet/shipments/${receiveTarget.id}/receive`, {
        method: 'POST',
        body: {
          received_by_name: autoReceiverName,
          notes: receiveNotes.trim() || null,
        },
      });
      pushToast({
        type: 'success',
        title: `Barang ${receiveTarget.shipment_no} diterima`,
        description: `Penerima otomatis: ${autoReceiverName}. Stok toko bertambah & status PO terupdate.`,
      });
      setReceiveTarget(null);
      await Promise.all([loadAll(), loadReferenceData()]);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal konfirmasi penerimaan',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setSubmittingReceive(false);
    }
  };

  const handleSubmitStockOpname = async (e: React.FormEvent) => {
    e.preventDefault();
    if (allBalances.length === 0 || submittingSo) return;
    const payloadItems = allBalances.map((b) => ({
      product_id: b.product_id,
      physical_qty:
        soPhysicalMap[b.product_id] !== undefined && soPhysicalMap[b.product_id] !== ''
          ? Number(soPhysicalMap[b.product_id])
          : b.on_hand,
    }));
    const changedCount = payloadItems.filter((it) => {
      const sys = stockMap.get(it.product_id)?.on_hand ?? 0;
      return it.physical_qty !== sys;
    }).length;
    if (changedCount === 0) {
      pushToast({
        type: 'info',
        title: 'Semua stok fisik sudah sesuai dengan stok sistem',
        description: 'Tidak ada selisih yang perlu disesuaikan.',
      });
      return;
    }
    setSubmittingSo(true);
    try {
      const res = await apiRequest<{ so_ref: string; adjusted_count: number }>('/api/outlet/stock-opname', {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey('outlet-so'),
        body: {
          business_date: soDate,
          notes: soNotes.trim() || null,
          items: payloadItems,
        },
      });
      pushToast({
        type: 'success',
        title: `Stock Opname ${res.so_ref} berhasil disimpan`,
        description: `${res.adjusted_count} produk disesuaikan dan langsung terlihat di Master & Supervisor.`,
      });
      setSoPhysicalMap({});
      setSoNotes('');
      await Promise.all([loadAll(), loadReferenceData()]);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyimpan Stock Opname',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setSubmittingSo(false);
    }
  };

  const openPoModal = () => {
    setPoDate(today);
    setPoDeliveryDate('');
    setPoNotes('');
    setPoItems([{ product_id: products[0]?.id ?? '', ordered_qty: 10, notes: '' }]);
    setPoModalOpen(true);
  };

  const handleSubmitPo = async (e: React.FormEvent) => {
    e.preventDefault();
    const validItems = poItems.filter((i) => i.product_id && i.ordered_qty > 0);
    if (validItems.length === 0) {
      pushToast({ type: 'error', title: 'Minimal 1 produk dengan qty > 0 wajib diisi' });
      return;
    }
    setSubmittingPo(true);
    try {
      const created = await apiRequest<OrderWithProgress>('/api/outlet/orders', {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey('outlet-po'),
        body: {
          order_date: poDate,
          requested_delivery_date: poDeliveryDate || null,
          notes: poNotes.trim() || null,
          items: validItems.map((i) => ({
            product_id: i.product_id,
            ordered_qty: Number(i.ordered_qty),
            notes: i.notes.trim() || null,
          })),
        },
      });
      pushToast({
        type: 'success',
        title: `Permintaan ${created.order_no} terkirim ke Pusat`,
        description: 'Tim Gudang Besar & Produksi langsung menerima pesanan secara realtime.',
      });
      setPoModalOpen(false);
      navigate('/outlet-portal/request');
      await loadAll();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal membuat permintaan barang',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setSubmittingPo(false);
    }
  };

  const openUsageModal = (type: UsageMovementType, preselectProductId?: string) => {
    setUsageType(type);
    setUsageDate(today);
    setUsageReason('');
    const defaultProdId =
      preselectProductId ||
      allBalances.find((b) => b.on_hand > 0)?.product_id ||
      products[0]?.id ||
      '';
    setUsageItems([{ product_id: defaultProdId, qty: 1, item_note: '' }]);
    setUsageModalOpen(true);
  };

  const handleSubmitUsage = async (e: React.FormEvent) => {
    e.preventDefault();
    const validItems = usageItems.filter((i) => i.product_id && i.qty > 0);
    if (validItems.length === 0) {
      pushToast({ type: 'error', title: 'Minimal 1 produk dengan jumlah > 0 wajib diisi' });
      return;
    }
    if (usageType !== 'daily_sale' && usageType !== 'opening_store' && usageReason.trim().length < 3) {
      pushToast({
        type: 'error',
        title: 'Keterangan wajib diisi',
        description: 'Untuk pengurangan di luar penjualan harian, tuliskan alasan minimal 3 karakter.',
      });
      return;
    }
    setSubmittingUsage(true);
    try {
      await apiRequest('/api/outlet/stock-usage', {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey('outlet-usage'),
        body: {
          movement_type: usageType,
          business_date: usageDate,
          reason: usageReason.trim() || undefined,
          items: validItems.map((i) => ({
            product_id: i.product_id,
            qty: Number(i.qty),
            item_note: i.item_note.trim() || undefined,
          })),
        },
      });
      pushToast({
        type: 'success',
        title: `${OUTLET_MOVEMENT_LABELS[usageType]} berhasil dicatat`,
        description: 'Stok toko langsung diperbarui & tersinkron ke dashboard Master.',
      });
      setUsageModalOpen(false);
      navigate('/outlet-portal/stock');
      await Promise.all([loadAll(), loadReferenceData()]);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyimpan mutasi stok toko',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setSubmittingUsage(false);
    }
  };

  const selectedUsageMeta = USAGE_OPTIONS.find((o) => o.value === usageType)!;
  const kpis = overview?.kpis;

  return (
    <div className="space-y-5">
      {/* Branch Hero Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-[#2A211A] bg-[#1A1613] p-5 text-[#FAF7F2]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#E8B229]/15 px-2.5 py-1 font-mono text-xs font-extrabold text-[#F4C954] ring-1 ring-[#E8B229]/35">
                <Store className="h-3.5 w-3.5 text-[#E8B229]" />
                CABANG {overview?.outlet.code ?? user?.outlet_code ?? '...'}
              </span>
              {overview?.outlet.area && (
                <span className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-semibold text-zinc-200">
                  <MapPin className="h-3 w-3 text-[#F4C954]" />
                  {overview.outlet.area}
                </span>
              )}
            </div>
            <h1 className="text-xl font-extrabold tracking-tight text-white sm:text-2xl">
              {overview?.outlet.name ?? user?.outlet_name ?? 'Portal Cabang / Toko Daerah'}
            </h1>
            <p className="max-w-2xl text-xs text-zinc-300">
              Kelola penerimaan barang dari Gudang Besar, buat permintaan stok (PO), serta catat penjualan harian
              maupun pengurangan stok di luar penjualan secara realtime.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openUsageModal('opening_store')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2.5 text-xs font-bold text-zinc-100 transition hover:bg-white/15"
            >
              <ArrowUpCircle className="h-4 w-4 text-[#F4C954]" /> Tambah Stok Awal
            </button>
            <button
              type="button"
              onClick={openPoModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-3.5 py-2.5 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
            >
              <Plus className="h-4 w-4" /> Minta Barang (PO)
            </button>
            <button
              type="button"
              onClick={() => openUsageModal('daily_sale')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-500"
            >
              <ShoppingBag className="h-4 w-4" /> Update Penjualan
            </button>
            <button
              type="button"
              onClick={() => openUsageModal('waste_damage')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/20 px-3.5 py-2.5 text-xs font-bold text-rose-100 transition hover:bg-rose-500/30"
            >
              <ArrowDownCircle className="h-4 w-4" /> Pengeluaran Non-Jual
            </button>
          </div>
        </div>

        {/* Date Filter Bar inside Hero */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400">Periode Ringkasan:</span>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1 text-xs font-semibold text-white outline-none focus:border-[#E8B229]"
            />
            <span className="text-zinc-400">s/d</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1 text-xs font-semibold text-white outline-none focus:border-[#E8B229]"
            />
          </div>
          {overview?.outlet.address && (
            <span className="text-[11px] text-zinc-400">{overview.outlet.address}</span>
          )}
        </div>
      </div>

      {/* 4 KPI Cards (always shown on overview, compact navigation to left-sidebar sections) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => navigate('/outlet-portal/stock')}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-blue-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Stok Fisik Toko
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <Boxes className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {(kpis?.total_on_hand ?? 0).toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-slate-400">unit</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-semibold">
            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">
              {kpis?.low_stock_count ?? 0} Menipis
            </span>
            <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">
              {kpis?.out_of_stock_count ?? 0} Habis
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/outlet-portal/receive')}
          className={`rounded-2xl border p-4 text-left shadow-xs transition ${
            (kpis?.pending_incoming_shipments ?? 0) > 0
              ? 'border-amber-300 bg-amber-50/50 hover:border-amber-400'
              : 'border-slate-200 bg-white hover:border-blue-300'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Stok In-Transit (Di Jalan)
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <Truck className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {(kpis?.in_transit_qty ?? 0).toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-slate-500">unit</span>
          </p>
          <p className="mt-2 text-[11px] font-semibold text-amber-800">
            {(kpis?.pending_incoming_shipments ?? 0) > 0
              ? `${kpis?.pending_incoming_shipments} SJ menunggu ACC / GRN cabang →`
              : 'Tidak ada barang dalam perjalanan'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/outlet-portal/request')}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-blue-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Permintaan / PO Aktif
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <ClipboardList className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums">
            {kpis?.active_orders_count ?? 0}{' '}
            <span className="text-xs font-semibold text-slate-400">PO</span>
          </p>
          <p className="mt-2 text-[11px] font-semibold text-slate-500">
            Diterima periode ini:{' '}
            <strong className="text-emerald-700">
              +{(kpis?.period_received_qty ?? 0).toLocaleString('id-ID')}
            </strong>{' '}
            unit
          </p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/outlet-portal/stock')}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-xs transition hover:border-blue-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Penjualan & Pengeluaran
            </span>
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <ShoppingBag className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-emerald-700 tabular-nums">
            {(kpis?.period_daily_sales_qty ?? 0).toLocaleString('id-ID')}{' '}
            <span className="text-xs font-semibold text-slate-400">terjual</span>
          </p>
          <p className="mt-2 text-[11px] font-semibold text-rose-700">
            Non-penjualan (rusak/tester/selisih):{' '}
            <strong>{(kpis?.period_non_sale_out_qty ?? 0).toLocaleString('id-ID')}</strong> unit
          </p>
        </button>
      </div>

      {loading && (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Memuat data portal cabang...
        </div>
      )}

      {/* ================================================================= */}
      {/* SECTION 0: RINGKASAN CABANG (OVERVIEW DASHBOARD)                  */}
      {/* ================================================================= */}
      {!loading && section === 'overview' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Pending incoming SJ awaiting branch ACC */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Menunggu ACC Terima Cabang (In-Transit)
                </h2>
                <p className="text-[11px] text-slate-500">
                  Hanya cabang tujuan yang dapat ACC barang sampai agar stok transit &amp; toko akurat.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/outlet-portal/receive')}
                className="text-xs font-bold text-blue-700 hover:underline"
              >
                Lihat Semua →
              </button>
            </div>
            {(() => {
              const pendingList = (shipmentsRes?.data ?? []).filter((s) => s.status === 'dispatched');
              if (pendingList.length === 0) {
                return (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Semua pengiriman dari Gudang Besar sudah dikonfirmasi diterima.
                  </div>
                );
              }
              return (
                <div className="divide-y divide-slate-100">
                  {pendingList.slice(0, 4).map((sh) => (
                    <div key={sh.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-extrabold text-slate-900">
                          {sh.shipment_no}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-slate-500">
                          {sh.items.map((i) => `${i.product_name} (${i.qty})`).join(', ')}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openReceiveModal(sh)}
                        className="shrink-0 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                      >
                        ACC Terima
                      </button>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>

          {/* Low / Out of stock SKU watch */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Posisi Stok Toko &amp; Peringatan Menipis
                </h2>
                <p className="text-[11px] text-slate-500">
                  Tambahkan stok awal atau buat PO restock jika produk menipis/habis.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/outlet-portal/stock')}
                className="text-xs font-bold text-blue-700 hover:underline"
              >
                Kelola Stok →
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {allBalances.slice(0, 6).map((b) => (
                <div key={b.product_id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-slate-900">{b.product_name}</p>
                    <p className="font-mono text-[10px] text-slate-400">
                      {b.sku ?? '-'}
                      {b.in_transit_qty > 0 ? ` · In-Transit: +${b.in_transit_qty}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    <span className="font-mono text-xs font-extrabold text-slate-900">
                      {b.on_hand} {b.base_unit}
                    </span>
                    <StockStatusBadge status={b.status} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: TERIMA BARANG MASUK (SURAT JALAN DARI PUSAT)               */}
      {/* ================================================================= */}
      {!loading && section === 'receive' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Daftar Pengiriman / Surat Jalan dari Gudang Besar
              </h2>
              <p className="text-xs text-slate-500">
                Saat Anda klik <strong>Konfirmasi Terima Barang</strong>, stok toko bertambah otomatis dan
                laporan pusat langsung terupdate tanpa refresh.
              </p>
            </div>
            <select
              value={shipStatus}
              onChange={(e) => {
                setShipStatus(e.target.value as ShipmentStatus | '');
                setShipPage(1);
              }}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
            >
              <option value="">Semua Status SJ</option>
              <option value="dispatched">Menunggu Diterima (Dispatched)</option>
              <option value="delivered">Sudah Diterima (Delivered)</option>
              <option value="draft">Draft Pusat</option>
            </select>
          </div>

          {!shipmentsRes || shipmentsRes.data.length === 0 ? (
            <EmptyState
              title="Belum ada pengiriman masuk"
              description="Pengiriman dari Gudang Besar yang menuju cabang Anda akan muncul di sini."
            />
          ) : (
            <>
              <div className="divide-y divide-slate-100">
                {shipmentsRes.data.map((sh) => {
                  const totalQty = sh.items.reduce((s, i) => s + i.qty, 0);
                  const isPending = sh.status === 'dispatched';
                  return (
                    <div
                      key={sh.id}
                      className={`flex flex-col gap-3 p-5 transition lg:flex-row lg:items-center lg:justify-between ${
                        isPending ? 'bg-amber-50/40' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-extrabold text-slate-900">
                            {sh.shipment_no}
                          </span>
                          <ShipmentStatusBadge status={sh.status} />
                          <span className="text-xs text-slate-500">
                            Tgl Kirim: <strong>{formatJakartaDate(sh.shipment_date)}</strong>
                          </span>
                          {sh.order_nos.length > 0 && (
                            <span className="rounded bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-bold text-blue-700">
                              PO: {sh.order_nos.join(', ')}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {sh.items.map((item) => (
                            <span
                              key={item.id}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
                            >
                              <Package className="h-3.5 w-3.5 text-blue-500" />
                              {item.product_name}
                              <strong className="font-mono text-blue-700">
                                {item.qty} {item.unit_snapshot}
                              </strong>
                            </span>
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                          <span>
                            PIC Pengiriman: <strong className="text-slate-700">{sh.pic_name_snapshot}</strong>
                          </span>
                          {sh.dispatched_at && (
                            <span>Berangkat: {formatJakartaDateTime(sh.dispatched_at)}</span>
                          )}
                          {sh.delivered_at && (
                            <span className="font-semibold text-emerald-700">
                              Diterima oleh {sh.received_by_name} · {formatJakartaDateTime(sh.delivered_at)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        <div className="text-right">
                          <p className="text-[10px] font-bold uppercase text-slate-400">Total Qty</p>
                          <p className="font-mono text-lg font-extrabold text-slate-900">{totalQty}</p>
                        </div>
                        {isPending ? (
                          <button
                            type="button"
                            onClick={() => openReceiveModal(sh)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-4 w-4" /> Konfirmasi Terima Barang
                          </button>
                        ) : sh.status === 'delivered' ? (
                          <span className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                            <Check className="h-4 w-4" /> Masuk Stok Toko
                          </span>
                        ) : (
                          <span className="text-xs font-semibold text-slate-400">Menunggu Dispatch</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <PaginationBar
                page={shipmentsRes.page}
                totalPages={shipmentsRes.totalPages}
                total={shipmentsRes.total}
                pageSize={shipPageSize}
                onPageChange={setShipPage}
                onPageSizeChange={setShipPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: MINTA BARANG KE PUSAT (PO CABANG + PELACAKAN SHOPEE)       */}
      {/* ================================================================= */}
      {!loading && section === 'request' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={orderSearch}
                  onChange={(e) => {
                    setOrderSearch(e.target.value);
                    setOrderPage(1);
                  }}
                  placeholder="Cari nomor PO atau produk..."
                  className="w-60 rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs outline-none focus:border-blue-500 focus:bg-white"
                />
              </div>
              <select
                value={orderStatus}
                onChange={(e) => {
                  setOrderStatus(e.target.value as OrderOperationalStatus | '');
                  setOrderPage(1);
                }}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
              >
                <option value="">Semua Status</option>
                <option value="Menunggu produksi">Menunggu produksi</option>
                <option value="Produksi">Produksi</option>
                <option value="Siap dikirim">Siap dikirim</option>
                <option value="Parsial">Parsial</option>
                <option value="Terkirim">Terkirim</option>
                <option value="Dibatalkan">Dibatalkan</option>
              </select>
            </div>
            <button
              type="button"
              onClick={openPoModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-4 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
            >
              <Plus className="h-4 w-4" /> Buat Permintaan Barang Baru
            </button>
          </div>

          {!ordersRes || ordersRes.data.length === 0 ? (
            <EmptyState
              title="Belum ada permintaan barang"
              description="Klik tombol Buat Permintaan Barang Baru untuk mengirim PO restock ke Gudang Besar."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">No. PO & Tanggal</th>
                      <th className="px-4 py-3">Item Diminta</th>
                      <th className="px-4 py-3">Progress Pelacakan</th>
                      <th className="px-4 py-3 text-right">Dipesan / Kirim</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ordersRes.data.map((o) => (
                      <tr key={o.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3.5 align-top">
                          <p className="font-mono font-extrabold text-slate-900">{o.order_no}</p>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            Tgl PO: {formatJakartaDate(o.order_date)}
                          </p>
                          <span
                            className={`mt-1 inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              o.order_source === 'branch'
                                ? 'bg-blue-50 text-blue-700'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {o.order_source === 'branch' ? 'Permintaan Cabang' : 'Input Manual Pusat'}
                          </span>
                          {o.requested_delivery_date && (
                            <p className="mt-0.5 text-[11px] text-blue-700">
                              Target Kirim: {formatJakartaDate(o.requested_delivery_date)}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          <div className="space-y-1">
                            {o.items.map((it) => (
                              <div key={it.id} className="flex items-center justify-between gap-3 text-xs">
                                <span className="font-medium text-slate-800">{it.product_name}</span>
                                <span className="font-mono font-bold text-slate-700">
                                  {it.ordered_qty} {it.unit_snapshot}
                                </span>
                              </div>
                            ))}
                          </div>
                          {o.notes && (
                            <p className="mt-1.5 text-[11px] italic text-slate-500">"{o.notes}"</p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          <MiniProgressStepper order={o} />
                        </td>
                        <td className="px-4 py-3.5 text-right align-top font-mono">
                          <p className="font-extrabold text-slate-900">{o.total_ordered_qty}</p>
                          <p className="text-[11px] text-emerald-700">
                            Kirim: {o.total_shipped_qty}
                          </p>
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          <OrderStatusBadge status={o.status} />
                        </td>
                        <td className="px-4 py-3.5 text-right align-top">
                          <button
                            type="button"
                            onClick={() => setTrackOrder(o)}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 transition hover:bg-blue-100"
                          >
                            <Clock className="h-3.5 w-3.5" /> Lacak
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={ordersRes.page}
                totalPages={ordersRes.totalPages}
                total={ordersRes.total}
                pageSize={orderPageSize}
                onPageChange={setOrderPage}
                onPageSizeChange={setOrderPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: STOK TOKO & UPDATE PENJUALAN / PENGURANGAN STOK            */}
      {/* ================================================================= */}
      {!loading && section === 'stock' && (
        <div className="space-y-5">
          {/* Store Inventory Balances Table */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Saldo Inventory Toko ({overview?.outlet.code})
                </h2>
                <p className="text-xs text-slate-500">
                  Stok dihitung otomatis dari penerimaan barang pusat dikurangi penjualan harian & pengurangan lain.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={invSearch}
                    onChange={(e) => {
                      setInvSearch(e.target.value);
                      setInvPage(1);
                    }}
                    placeholder="Cari SKU atau produk..."
                    className="w-52 rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs outline-none focus:border-blue-500 focus:bg-white"
                  />
                </div>
                <select
                  value={invStatus}
                  onChange={(e) => {
                    setInvStatus(e.target.value);
                    setInvPage(1);
                  }}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
                >
                  <option value="">Semua Status</option>
                  <option value="AMAN">AMAN</option>
                  <option value="MENIPIS">MENIPIS</option>
                  <option value="HABIS">HABIS</option>
                </select>
                <button
                  type="button"
                  onClick={() => openUsageModal('opening_store')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-900 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-slate-800"
                >
                  <ArrowUpCircle className="h-3.5 w-3.5" /> Tambah Stok Awal
                </button>
                <button
                  type="button"
                  onClick={() => openUsageModal('daily_sale')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-emerald-700"
                >
                  <ShoppingBag className="h-3.5 w-3.5" /> Catat Penjualan
                </button>
                <button
                  type="button"
                  onClick={() => openUsageModal('waste_damage')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-rose-700"
                >
                  <ArrowDownCircle className="h-3.5 w-3.5" /> Kurangi Stok
                </button>
              </div>
            </div>

            {!invRes || invRes.data.length === 0 ? (
              <EmptyState title="Tidak ada produk ditemukan" description="Coba ubah filter pencarian." />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-4 py-3">SKU &amp; Barang</th>
                        <th className="px-4 py-3 text-right">Stok Fisik (On-Hand)</th>
                        <th className="px-4 py-3 text-right">In-Transit (Di Jalan)</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Terima Pusat</th>
                        <th className="px-4 py-3 text-right">Terjual</th>
                        <th className="px-4 py-3 text-right">Non-Penjualan</th>
                        <th className="px-4 py-3 text-right">Aksi Cepat</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {invRes.data.map((b) => (
                        <tr key={b.product_id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              {b.image_url && (
                                <img
                                  src={b.image_url}
                                  alt={b.product_name}
                                  className="h-9 w-9 shrink-0 rounded-lg border border-slate-200 object-cover"
                                />
                              )}
                              <div>
                                <p className="font-bold text-slate-900">{b.product_name}</p>
                                <p className="font-mono text-[11px] text-slate-400">
                                  {b.sku ?? '-'} · Batas Aman: {b.store_min_stock} {b.base_unit}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-sm font-extrabold text-slate-900 tabular-nums">
                            {b.on_hand.toLocaleString('id-ID')}{' '}
                            <span className="text-[10px] font-normal text-slate-400">{b.base_unit}</span>
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs font-bold tabular-nums">
                            {b.in_transit_qty > 0 ? (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800 ring-1 ring-amber-200">
                                +{b.in_transit_qty.toLocaleString('id-ID')}
                              </span>
                            ) : (
                              <span className="text-slate-300">0</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <StockStatusBadge status={b.status} />
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-700">
                            +{b.received_period.toLocaleString('id-ID')}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold text-blue-700">
                            -{b.sold_period.toLocaleString('id-ID')}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold text-rose-700">
                            -{b.non_sale_out_period.toLocaleString('id-ID')}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={b.on_hand <= 0}
                                onClick={() => openUsageModal('daily_sale', b.product_id)}
                                className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
                              >
                                Jual
                              </button>
                              <button
                                type="button"
                                disabled={b.on_hand <= 0}
                                onClick={() => openUsageModal('waste_damage', b.product_id)}
                                className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                              >
                                Kurangi
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <PaginationBar
                  page={invRes.page}
                  totalPages={invRes.totalPages}
                  total={invRes.total}
                  pageSize={invPageSize}
                  onPageChange={setInvPage}
                  onPageSizeChange={setInvPageSize}
                />
              </>
            )}
          </div>

          {/* Store Movements Ledger */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  Riwayat Penjualan & Mutasi Stok Toko
                </h2>
                <p className="text-xs text-slate-500">
                  Catatan permanen setiap penerimaan, penjualan harian, maupun barang rusak/tester/opname.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={movSearch}
                    onChange={(e) => {
                      setMovSearch(e.target.value);
                      setMovPage(1);
                    }}
                    placeholder="Cari produk, ref, alasan..."
                    className="w-52 rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs outline-none focus:border-blue-500 focus:bg-white"
                  />
                </div>
                <select
                  value={movType}
                  onChange={(e) => {
                    setMovType(e.target.value as OutletMovementType | '');
                    setMovPage(1);
                  }}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
                >
                  <option value="">Semua Jenis Mutasi</option>
                  {(Object.keys(OUTLET_MOVEMENT_LABELS) as OutletMovementType[]).map((k) => (
                    <option key={k} value={k}>
                      {OUTLET_MOVEMENT_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {!movRes || movRes.data.length === 0 ? (
              <EmptyState
                title="Belum ada riwayat mutasi pada periode ini"
                description="Catat penjualan harian atau terima barang dari pusat untuk melihat histori."
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Tanggal & Ref</th>
                        <th className="px-4 py-3">Jenis Mutasi</th>
                        <th className="px-4 py-3">Produk</th>
                        <th className="px-4 py-3 text-right">Perubahan</th>
                        <th className="px-4 py-3">Keterangan / Alasan</th>
                        <th className="px-4 py-3">Diinput Oleh</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {movRes.data.map((m) => (
                        <tr key={m.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 align-top">
                            <p className="font-semibold text-slate-900">
                              {formatJakartaDate(m.business_date)}
                            </p>
                            <p className="font-mono text-[10px] text-slate-400">
                              {m.source_ref ?? '-'} · {formatWibClock(m.created_at)}
                            </p>
                          </td>
                          <td className="px-4 py-3 align-top">
                            <OutletMovementBadge type={m.movement_type} />
                          </td>
                          <td className="px-4 py-3 align-top font-semibold text-slate-800">
                            {m.product_name}
                          </td>
                          <td className="px-4 py-3 text-right align-top font-mono text-sm font-extrabold tabular-nums">
                            <span className={m.qty_delta >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                              {m.qty_delta >= 0 ? '+' : ''}
                              {m.qty_delta.toLocaleString('id-ID')}
                            </span>{' '}
                            <span className="text-[10px] font-normal text-slate-400">
                              {m.unit_snapshot}
                            </span>
                          </td>
                          <td className="max-w-xs px-4 py-3 align-top text-slate-600">
                            {m.reason ?? '-'}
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
                  page={movRes.page}
                  totalPages={movRes.totalPages}
                  total={movRes.total}
                  pageSize={movPageSize}
                  onPageChange={setMovPage}
                  onPageSizeChange={setMovPageSize}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: STOCK OPNAME (SO) CABANG                                   */}
      {/* ================================================================= */}
      {!loading && section === 'opname' && (
        <form
          onSubmit={handleSubmitStockOpname}
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-sm font-extrabold text-slate-900">
                Stock Opname (SO) Gudang Cabang: {overview?.outlet.code}
              </h2>
              <p className="text-xs text-slate-500">
                Masukkan jumlah stok fisik aktual di etalase/chiller. Selisih kurang otomatis tercatat sebagai{' '}
                <strong>Kehilangan / Selisih Opname</strong> dan langsung terpantau oleh Master &amp; Supervisor.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                required
                value={soDate}
                onChange={(e) => setSoDate(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs font-semibold text-slate-800"
              />
              <button
                type="submit"
                disabled={submittingSo}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-slate-800 disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                {submittingSo ? 'Menyimpan SO...' : 'Simpan Hasil Stock Opname'}
              </button>
            </div>
          </div>

          <div className="border-b border-slate-100 bg-slate-50/70 px-5 py-3">
            <label className="block text-[11px] font-bold text-slate-700">
              Catatan Stock Opname (Opsional: mis. penyebab selisih atau kondisi chiller)
            </label>
            <input
              type="text"
              value={soNotes}
              onChange={(e) => setSoNotes(e.target.value)}
              placeholder="Contoh: Opname tutup toko shift malam, ditemukan 2 pcs kemasan rusak"
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-blue-500"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">SKU &amp; Nama Barang</th>
                  <th className="px-4 py-3 text-right">Stok Sistem</th>
                  <th className="px-4 py-3 text-right">Stok Fisik Aktual (SO)</th>
                  <th className="px-4 py-3 text-right">Selisih</th>
                  <th className="px-4 py-3">Keterangan Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {allBalances.map((b) => {
                  const raw = soPhysicalMap[b.product_id];
                  const physical = raw !== undefined && raw !== '' ? Number(raw) : b.on_hand;
                  const diff = Math.round((physical - b.on_hand) * 1000) / 1000;
                  return (
                    <tr key={b.product_id} className={diff !== 0 ? 'bg-amber-50/30' : 'hover:bg-slate-50/60'}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          {b.image_url && (
                            <img
                              src={b.image_url}
                              alt={b.product_name}
                              className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 object-cover"
                            />
                          )}
                          <div>
                            <p className="font-bold text-slate-900">{b.product_name}</p>
                            <p className="font-mono text-[10px] text-slate-400">
                              {b.sku ?? '-'} · {b.base_unit}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-sm font-bold text-slate-700 tabular-nums">
                        {b.on_hand}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={raw !== undefined ? raw : String(b.on_hand)}
                          onChange={(e) =>
                            setSoPhysicalMap((prev) => ({ ...prev, [b.product_id]: e.target.value }))
                          }
                          className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-sm font-extrabold text-slate-900 outline-none focus:border-blue-600"
                        />
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-sm font-extrabold tabular-nums">
                        <span
                          className={
                            diff > 0
                              ? 'text-emerald-700'
                              : diff < 0
                                ? 'text-rose-700'
                                : 'text-slate-400'
                          }
                        >
                          {diff > 0 ? `+${diff}` : diff}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {diff === 0 ? (
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">
                            Sesuai
                          </span>
                        ) : diff > 0 ? (
                          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-700">
                            Surplus (+Koreksi Masuk)
                          </span>
                        ) : (
                          <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-[10px] font-bold text-rose-700">
                            Kurang / Hilang Opname
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </form>
      )}

      {/* ================================================================= */}
      {/* MODAL 1: KONFIRMASI TERIMA BARANG DARI PUSAT                      */}
      {/* ================================================================= */}
      <Modal
        open={Boolean(receiveTarget)}
        onClose={() => setReceiveTarget(null)}
        title={`Konfirmasi Terima Barang: ${receiveTarget?.shipment_no ?? ''}`}
        subtitle="Pastikan jumlah fisik barang sesuai sebelum mengonfirmasi penerimaan ke stok toko."
      >
        {receiveTarget && (
          <form onSubmit={handleConfirmReceive} className="space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5 text-xs">
              <p className="font-bold text-emerald-900">Rincian Barang yang Akan Masuk Stok Toko:</p>
              <ul className="mt-2 space-y-1.5">
                {receiveTarget.items.map((it) => (
                  <li key={it.id} className="flex items-center justify-between font-medium text-emerald-950">
                    <span>{it.product_name}</span>
                    <span className="font-mono font-extrabold">
                      +{it.qty} {it.unit_snapshot}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Penerima Otomatis (Berdasarkan Akun Cabang)
              </label>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-bold text-slate-900">
                {autoReceiverName}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Nama penerima dicatat otomatis dari identitas cabang yang sedang login.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Catatan Kondisi Barang (Opsional)
              </label>
              <textarea
                rows={2}
                value={receiveNotes}
                onChange={(e) => setReceiveNotes(e.target.value)}
                placeholder="Contoh: Suhu chiller aman 4°C, semua box utuh"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReceiveTarget(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={submittingReceive}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                {submittingReceive ? 'Menyimpan...' : 'Konfirmasi & Tambah ke Stok Toko'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* ================================================================= */}
      {/* MODAL 2: BUAT PERMINTAAN BARANG (PO KE GUDANG BESAR)              */}
      {/* ================================================================= */}
      <Modal
        open={poModalOpen}
        onClose={() => setPoModalOpen(false)}
        title="Buat Permintaan Barang ke Gudang Besar (PO)"
        subtitle={`Cabang ${overview?.outlet.code ?? ''} (${overview?.outlet.name ?? ''})`}
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handleSubmitPo} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Tanggal Permintaan *</label>
              <input
                type="date"
                required
                value={poDate}
                onChange={(e) => setPoDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">
                Target Tanggal Kirim (Opsional)
              </label>
              <input
                type="date"
                value={poDeliveryDate}
                onChange={(e) => setPoDeliveryDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-700">Daftar Produk yang Diminta *</label>
              <button
                type="button"
                onClick={() =>
                  setPoItems((prev) => [...prev, { product_id: products[0]?.id ?? '', ordered_qty: 10, notes: '' }])
                }
                className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-100"
              >
                <Plus className="h-3.5 w-3.5" /> Tambah SKU
              </button>
            </div>

            {poItems.map((row, idx) => {
              const storeBal = stockMap.get(row.product_id);
              return (
                <div
                  key={idx}
                  className="grid grid-cols-12 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5"
                >
                  <div className="col-span-12 sm:col-span-6">
                    <select
                      required
                      value={row.product_id}
                      onChange={(e) =>
                        setPoItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, product_id: e.target.value } : it))
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold outline-none focus:border-blue-500"
                    >
                      <option value="">-- Pilih Produk --</option>
                      {products.map((p) => {
                        const sb = stockMap.get(p.id);
                        return (
                          <option key={p.id} value={p.id}>
                            {p.name} (Stok Toko: {sb?.on_hand ?? 0} {p.base_unit})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="col-span-5 sm:col-span-2">
                    <input
                      type="number"
                      min={1}
                      step="any"
                      required
                      value={row.ordered_qty}
                      onChange={(e) =>
                        setPoItems((prev) =>
                          prev.map((it, i) =>
                            i === idx ? { ...it, ordered_qty: Number(e.target.value) } : it
                          )
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs font-bold outline-none focus:border-blue-500"
                      placeholder="Qty"
                    />
                  </div>
                  <div className="col-span-5 sm:col-span-3">
                    <input
                      type="text"
                      value={row.notes}
                      onChange={(e) =>
                        setPoItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, notes: e.target.value } : it))
                        )
                      }
                      placeholder={storeBal ? `Stok kini: ${storeBal.on_hand}` : 'Catatan item'}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="col-span-2 flex justify-end sm:col-span-1">
                    <button
                      type="button"
                      disabled={poItems.length <= 1}
                      onClick={() => setPoItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                      aria-label="Hapus baris"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">Catatan Permintaan</label>
            <textarea
              rows={2}
              value={poNotes}
              onChange={(e) => setPoNotes(e.target.value)}
              placeholder="Contoh: Prioritas kirim besok pagi sebelum jam 10:00 untuk stok weekend"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPoModalOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submittingPo}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-4 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
            >
              <ClipboardList className="h-4 w-4" />
              {submittingPo ? 'Mengirim...' : 'Kirim Permintaan ke Pusat'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ================================================================= */}
      {/* MODAL 3: CATAT PENJUALAN HARIAN / PENGURANGAN STOK NON-PENJUALAN  */}
      {/* ================================================================= */}
      <Modal
        open={usageModalOpen}
        onClose={() => setUsageModalOpen(false)}
        title="Update Penjualan Harian / Kurangi Stok Toko"
        subtitle="Stok toko akan langsung berkurang (atau dikoreksi) dan terlihat realtime di Master."
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handleSubmitUsage} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Jenis Mutasi *</label>
              <select
                value={usageType}
                onChange={(e) => setUsageType(e.target.value as UsageMovementType)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold outline-none focus:border-blue-500"
              >
                {USAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Tanggal *</label>
              <input
                type="date"
                required
                value={usageDate}
                onChange={(e) => setUsageDate(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div
            className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
              usageType === 'opening_store'
                ? 'border-blue-200 bg-blue-50 text-blue-900'
                : usageType === 'daily_sale'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : usageType === 'adjustment_in'
                    ? 'border-teal-200 bg-teal-50 text-teal-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {selectedUsageMeta.isOutbound ? (
              <ArrowDownCircle className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <span>{selectedUsageMeta.hint}</span>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-700">Daftar Produk *</label>
              <button
                type="button"
                onClick={() =>
                  setUsageItems((prev) => [
                    ...prev,
                    { product_id: allBalances[0]?.product_id ?? products[0]?.id ?? '', qty: 1, item_note: '' },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-100"
              >
                <Plus className="h-3.5 w-3.5" /> Tambah SKU
              </button>
            </div>

            {usageItems.map((row, idx) => {
              const bal = stockMap.get(row.product_id);
              const maxOut = selectedUsageMeta.isOutbound ? bal?.on_hand ?? 0 : undefined;
              const overStock = selectedUsageMeta.isOutbound && row.qty > (bal?.on_hand ?? 0);
              return (
                <div
                  key={idx}
                  className={`grid grid-cols-12 items-center gap-2 rounded-xl border p-2.5 ${
                    overStock ? 'border-rose-300 bg-rose-50/70' : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="col-span-12 sm:col-span-6">
                    <select
                      required
                      value={row.product_id}
                      onChange={(e) =>
                        setUsageItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, product_id: e.target.value } : it))
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold outline-none focus:border-blue-500"
                    >
                      <option value="">-- Pilih Produk --</option>
                      {products.map((p) => {
                        const sb = stockMap.get(p.id);
                        return (
                          <option key={p.id} value={p.id}>
                            {p.name} (Tersedia: {sb?.on_hand ?? 0} {p.base_unit})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="col-span-5 sm:col-span-2">
                    <input
                      type="number"
                      min={1}
                      max={maxOut}
                      step="any"
                      required
                      value={row.qty}
                      onChange={(e) =>
                        setUsageItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, qty: Number(e.target.value) } : it))
                        )
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs font-bold outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="col-span-5 sm:col-span-3">
                    <input
                      type="text"
                      value={row.item_note}
                      onChange={(e) =>
                        setUsageItems((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, item_note: e.target.value } : it))
                        )
                      }
                      placeholder={
                        bal ? `Sisa toko: ${bal.on_hand} ${bal.base_unit}` : 'Catatan item'
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="col-span-2 flex justify-end sm:col-span-1">
                    <button
                      type="button"
                      disabled={usageItems.length <= 1}
                      onClick={() => setUsageItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                      aria-label="Hapus baris"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  {overStock && (
                    <p className="col-span-12 flex items-center gap-1 text-[11px] font-bold text-rose-700">
                      <AlertTriangle className="h-3.5 w-3.5" /> Jumlah melebihi stok toko tersedia (
                      {bal?.on_hand ?? 0} {bal?.base_unit ?? 'Pcs'}).
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-slate-700">
              Keterangan / Alasan{' '}
              {usageType !== 'daily_sale' && usageType !== 'opening_store' ? (
                <span className="text-rose-500">* (Wajib diisi)</span>
              ) : (
                <span className="font-normal text-slate-400">(Opsional)</span>
              )}
            </label>
            <textarea
              rows={2}
              required={usageType !== 'daily_sale' && usageType !== 'opening_store'}
              value={usageReason}
              onChange={(e) => setUsageReason(e.target.value)}
              placeholder={
                usageType === 'opening_store'
                  ? 'Contoh: Saldo awal stok etalase & chiller toko saat mulai operasional'
                  : usageType === 'daily_sale'
                    ? 'Contoh: Rekap penjualan kasir shift pagi & sore'
                    : 'Contoh: 2 pcs box penyok saat penataan etalase / expired tanggal ...'
              }
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setUsageModalOpen(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submittingUsage}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50 ${
                usageType === 'opening_store'
                  ? 'bg-slate-900 hover:bg-slate-800'
                  : usageType === 'daily_sale'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : usageType === 'adjustment_in'
                      ? 'bg-teal-600 hover:bg-teal-700'
                      : 'bg-rose-600 hover:bg-rose-700'
              }`}
            >
              {submittingUsage ? 'Menyimpan...' : `Simpan ${OUTLET_MOVEMENT_LABELS[usageType]}`}
            </button>
          </div>
        </form>
      </Modal>

      {/* ================================================================= */}
      {/* MODAL 4: LACAK PROGRESS PO ALA SHOPEE                             */}
      {/* ================================================================= */}
      <Modal
        open={Boolean(trackOrder)}
        onClose={() => setTrackOrder(null)}
        title={`Lacak Permintaan: ${trackOrder?.order_no ?? ''}`}
        subtitle={
          trackOrder
            ? `Status saat ini: ${trackOrder.status} · Total ${trackOrder.total_ordered_qty} unit`
            : undefined
        }
      >
        {trackOrder && (
          <div className="space-y-4">
            <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-3.5">
              <MiniProgressStepper order={trackOrder} />
            </div>

            <div className="relative space-y-4 pl-6">
              <div className="absolute bottom-2 left-2.5 top-2 w-0.5 bg-slate-200" />
              {(trackOrder.timeline ?? []).map((ev, idx) => (
                <div key={ev.id} className="relative">
                  <span
                    className={`absolute -left-[22px] top-1 flex h-4 w-4 items-center justify-center rounded-full ring-4 ring-white ${
                      idx === 0 ? 'bg-emerald-500' : 'bg-blue-500'
                    }`}
                  />
                  <div className="rounded-xl border border-slate-200 bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className={`text-xs font-extrabold ${idx === 0 ? 'text-emerald-800' : 'text-slate-900'}`}>
                        {ev.title}
                      </p>
                      <span className="font-mono text-[11px] font-bold text-blue-700">
                        {formatJakartaDateTime(ev.timestamp)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{ev.description}</p>
                    <p className="mt-1 text-[10px] text-slate-400">
                      Oleh: <strong>{ev.actor_name}</strong>
                      {ev.ref_no ? ` · Ref: ${ev.ref_no}` : ''}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

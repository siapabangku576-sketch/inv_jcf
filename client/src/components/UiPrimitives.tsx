import React, { createContext, useCallback, useContext, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Info,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  InventoryMovementType,
  OrderOperationalStatus,
  ShipmentStatus,
  StockHealthStatus,
} from '@shared/types.ts';

// =========================================================================
// TOAST NOTIFICATION SYSTEM
// =========================================================================
interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}

const ToastContext = createContext<{
  pushToast: (t: Omit<ToastItem, 'id'>) => void;
} | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { ...t, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        className="no-print fixed bottom-4 right-4 z-50 flex max-w-md flex-col gap-2"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`flex items-start gap-3 rounded-xl border px-4 py-3 shadow-lg backdrop-blur-sm ${
              t.type === 'success'
                ? 'border-emerald-200 bg-emerald-50/95 text-emerald-950'
                : t.type === 'error'
                  ? 'border-rose-200 bg-rose-50/95 text-rose-950'
                  : 'border-amber-200 bg-amber-50/95 text-amber-950'
            }`}
          >
            {t.type === 'success' && <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />}
            {t.type === 'error' && <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />}
            {t.type === 'info' && <Info className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />}
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-semibold">{t.title}</p>
              {t.description && <p className="mt-0.5 text-xs opacity-90">{t.description}</p>}
            </div>
            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((i) => i.id !== t.id))}
              className="rounded p-0.5 opacity-60 hover:opacity-100"
              aria-label="Tutup notifikasi"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast harus digunakan dalam ToastProvider');
  return ctx;
}

// =========================================================================
// USER AVATAR, PRESENCE & AUTHOR ATTRIBUTION BADGE
// =========================================================================
const AVATAR_PALETTE = [
  'bg-amber-100 text-amber-900 border-amber-200',
  'bg-emerald-100 text-emerald-900 border-emerald-200',
  'bg-sky-100 text-sky-900 border-sky-200',
  'bg-violet-100 text-violet-900 border-violet-200',
  'bg-rose-100 text-rose-900 border-rose-200',
  'bg-indigo-100 text-indigo-900 border-indigo-200',
];

function hashColorIndex(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % AVATAR_PALETTE.length;
}

export function getInitials(name: string): string {
  const clean = name.replace(/\([^)]*\)/g, '').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function UserAvatar({
  name,
  avatarUrl,
  size = 'md',
  isOnline,
  showPresence = false,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  isOnline?: boolean;
  showPresence?: boolean;
}) {
  const dims = {
    xs: 'h-6 w-6 text-[10px]',
    sm: 'h-8 w-8 text-xs',
    md: 'h-10 w-10 text-xs',
    lg: 'h-12 w-12 text-sm',
    xl: 'h-20 w-20 text-xl',
  }[size];

  const dotDims = {
    xs: 'h-2 w-2',
    sm: 'h-2.5 w-2.5',
    md: 'h-3 w-3',
    lg: 'h-3 w-3',
    xl: 'h-4 w-4',
  }[size];

  const palette = AVATAR_PALETTE[hashColorIndex(name || 'user')];

  return (
    <div className="relative inline-flex shrink-0">
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt={name}
          className={`${dims} rounded-full border border-[#E2DACB] object-cover`}
        />
      ) : (
        <div
          className={`${dims} ${palette} flex items-center justify-center rounded-full border font-bold tracking-tight`}
        >
          {getInitials(name)}
        </div>
      )}
      {showPresence && (
        <span
          className={`absolute bottom-0 right-0 ${dotDims} rounded-full ring-2 ring-white ${
            isOnline ? 'bg-emerald-500' : 'bg-stone-300'
          }`}
          title={isOnline ? 'Online' : 'Offline'}
        />
      )}
    </div>
  );
}

export function formatPresenceLabel(isOnline: boolean, lastSeenAt?: string | null): string {
  if (isOnline) return 'Online';
  if (!lastSeenAt) return 'Offline';
  const d = new Date(lastSeenAt);
  if (Number.isNaN(d.getTime())) return 'Offline';
  const now = new Date();
  const sameDay =
    d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' }) ===
    now.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
  const timeStr = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
  if (sameDay) {
    return `Offline · Terakhir dilihat ${timeStr} WIB`;
  }
  const dateStr = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
  }).format(d);
  return `Offline · Terakhir dilihat ${dateStr}, ${timeStr} WIB`;
}

export function AuthorBadge({
  name,
  role,
  updatedByName,
}: {
  name?: string | null;
  role?: string | null;
  updatedByName?: string | null;
}) {
  const displayName = name || 'Sistem';
  const isMaster = (role ?? '').toLowerCase().includes('master');
  return (
    <div className="flex items-start gap-2">
      <UserAvatar name={displayName} size="xs" />
      <div className="min-w-0 leading-tight">
        <p className="truncate text-xs font-semibold text-stone-800">{displayName}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-1">
          {role && (
            <span
              className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[10px] font-bold ${
                isMaster
                  ? 'bg-slate-800 text-slate-100'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {isMaster && <ShieldCheck className="h-2.5 w-2.5 text-slate-300" />}
              {role}
            </span>
          )}
          {updatedByName && (
            <span
              className="rounded bg-violet-50 px-1.5 py-0.2 text-[10px] font-semibold text-violet-700"
              title={`Terakhir diubah oleh ${updatedByName}`}
            >
              Diedit: {updatedByName.split(' ')[0]}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// =========================================================================
// STATUS BADGES
// =========================================================================
export function OrderStatusBadge({ status }: { status: OrderOperationalStatus }) {
  const styles: Record<OrderOperationalStatus, string> = {
    'Menunggu produksi': 'bg-stone-100 text-stone-700 border-stone-200',
    Produksi: 'bg-sky-50 text-sky-800 border-sky-200',
    'Siap dikirim': 'bg-amber-50 text-amber-800 border-amber-300',
    Parsial: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    Terkirim: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    Dibatalkan: 'bg-rose-50 text-rose-800 border-rose-200',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${styles[status]}`}
    >
      {status}
    </span>
  );
}

export function StockStatusBadge({ status }: { status: StockHealthStatus }) {
  const styles: Record<StockHealthStatus, string> = {
    AMAN: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    MENIPIS: 'bg-amber-50 text-amber-800 border-amber-300',
    HABIS: 'bg-rose-50 text-rose-800 border-rose-300',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold tracking-wide ${styles[status]}`}
    >
      {status}
    </span>
  );
}

export function ShipmentStatusBadge({ status }: { status: ShipmentStatus }) {
  const map: Record<ShipmentStatus, { label: string; cls: string }> = {
    draft: { label: 'Draft', cls: 'bg-stone-100 text-stone-700 border-stone-300' },
    dispatched: { label: 'Dispatched', cls: 'bg-amber-50 text-amber-900 border-amber-300' },
    delivered: { label: 'Delivered', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
    cancelled: { label: 'Dibatalkan', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  };
  const info = map[status];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${info.cls}`}
    >
      {info.label}
    </span>
  );
}

export function MovementTypeBadge({ type }: { type: InventoryMovementType }) {
  const map: Record<InventoryMovementType, { label: string; cls: string }> = {
    opening: { label: 'Saldo Awal', cls: 'bg-stone-100 text-stone-700' },
    production_good: { label: 'Produksi Bagus', cls: 'bg-emerald-100 text-emerald-800' },
    shipment: { label: 'Dispatch SJ', cls: 'bg-amber-100 text-amber-900' },
    adjustment_in: { label: 'Adj Masuk', cls: 'bg-sky-100 text-sky-800' },
    adjustment_out: { label: 'Adj Keluar', cls: 'bg-rose-100 text-rose-800' },
    return_in: { label: 'Retur Masuk', cls: 'bg-teal-100 text-teal-800' },
    return_out: { label: 'Retur Keluar', cls: 'bg-orange-100 text-orange-800' },
    correction: { label: 'Koreksi', cls: 'bg-violet-100 text-violet-800' },
  };
  const item = map[type];
  return (
    <span className={`inline-flex rounded-md px-2 py-0.5 text-xs font-semibold ${item.cls}`}>
      {item.label}
    </span>
  );
}

// =========================================================================
// MODAL, ENHANCED PAGINATION, EMPTY STATE
// =========================================================================
export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 'max-w-2xl',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-stone-950/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
    >
      <div
        className={`relative flex max-h-[90vh] w-full ${maxWidth} flex-col overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white shadow-2xl`}
      >
        <div className="no-print flex items-start justify-between border-b border-[#EFEAE0] px-6 py-4">
          <div>
            <h2 className="text-lg font-bold text-stone-900">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-stone-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-stone-400 transition hover:bg-stone-100 hover:text-stone-700"
            aria-label="Tutup dialog"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
      </div>
    </div>
  );
}

export function PaginationBar({
  page,
  totalPages,
  total,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [5, 10, 15, 25, 50],
}: {
  page: number;
  totalPages: number;
  total: number;
  pageSize?: number;
  onPageChange: (p: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
}) {
  const safePageSize = pageSize ?? 10;
  const startIdx = total === 0 ? 0 : (page - 1) * safePageSize + 1;
  const endIdx = Math.min(page * safePageSize, total);

  // Build compact numbered page list
  const pages: Array<number | 'ellipsis'> = [];
  if (totalPages <= 5) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (page > 3) pages.push('ellipsis');
    const from = Math.max(2, page - 1);
    const to = Math.min(totalPages - 1, page + 1);
    for (let i = from; i <= to; i++) pages.push(i);
    if (page < totalPages - 2) pages.push('ellipsis');
    pages.push(totalPages);
  }

  return (
    <div className="no-print flex flex-wrap items-center justify-between gap-3 border-t border-[#EFEAE0] bg-[#FCFBF8] px-4 py-3 text-xs text-stone-600">
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Menampilkan{' '}
          <strong className="font-semibold text-stone-900 tabular-nums">
            {startIdx}–{endIdx}
          </strong>{' '}
          dari <strong className="font-semibold text-stone-900 tabular-nums">{total}</strong> data
        </span>
        {onPageSizeChange && (
          <label className="inline-flex items-center gap-1.5 text-stone-500">
            <span>Tampil:</span>
            <select
              aria-label="Jumlah baris per halaman"
              value={safePageSize}
              onChange={(e) => {
                onPageSizeChange(Number(e.target.value));
                onPageChange(1);
              }}
              className="rounded-lg border border-[#E2DACB] bg-white px-2 py-1 text-xs font-semibold text-stone-800 outline-none focus:border-amber-500"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt} / hal
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="inline-flex items-center gap-1 rounded-lg border border-[#E2DACB] bg-white px-2.5 py-1.5 font-semibold text-stone-700 transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Sebelumnya</span>
        </button>

        {pages.map((p, idx) =>
          p === 'ellipsis' ? (
            <span key={`el-${idx}`} className="px-1.5 text-stone-400">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              onClick={() => onPageChange(p)}
              className={`min-w-[30px] rounded-lg px-2 py-1.5 font-mono text-xs font-bold transition tabular-nums ${
                p === page
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-blue-50'
              }`}
            >
              {p}
            </button>
          )
        )}

        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="inline-flex items-center gap-1 rounded-lg border border-[#E2DACB] bg-white px-2.5 py-1.5 font-semibold text-stone-700 transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span className="hidden sm:inline">Berikutnya</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-700">
        <AlertTriangle className="h-6 w-6" />
      </div>
      <h3 className="text-sm font-bold text-stone-900">{title}</h3>
      <p className="mt-1 max-w-md text-xs text-stone-500">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ProgressBar({
  value,
  max,
  colorClass = 'bg-amber-500',
}: {
  value: number;
  max: number;
  colorClass?: string;
}) {
  const pct = max > 0 ? Math.min(Math.round((value / max) * 100), 100) : 0;
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200/80">
      <div
        className={`h-full rounded-full transition-all duration-300 ${colorClass}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

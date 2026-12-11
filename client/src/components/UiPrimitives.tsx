import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Info,
  Search,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  EditHistoryItem,
  InventoryMovementType,
  OrderOperationalStatus,
  ShipmentStatus,
  StockHealthStatus,
} from '@shared/types.ts';
import { formatJakartaDateTime } from '@shared/utils.ts';
import { apiRequest } from '../lib/api.ts';

/* Action feedback popup, confirmation dialog, and passive realtime toast */
export type CrudActionKind = 'create' | 'update' | 'delete' | 'info' | 'error';

export interface ToastPayload {
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
  /** 'popup' (default): centered CRUD action popup; 'toast': subtle corner toast for background realtime events */
  mode?: 'popup' | 'toast';
  action?: CrudActionKind;
  durationMs?: number;
}

export interface ConfirmActionOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
}

interface ToastItem extends ToastPayload {
  id: string;
}

interface ActivePopup extends ToastItem {
  resolvedKind: CrudActionKind;
  badgeLabel: string;
  durationMs: number;
}

interface PendingConfirm extends ConfirmActionOptions {
  resolve: (accepted: boolean) => void;
}

function classifyCrudAction(t: ToastPayload): {
  kind: CrudActionKind;
  badge: string;
} {
  const text = `${t.title} ${t.description ?? ''}`.toLowerCase();

  if (t.action === 'error' || t.type === 'error') {
    return { kind: 'error', badge: 'PERINGATAN SISTEM' };
  }
  if (
    t.action === 'delete' ||
    /\b(hapus|dihapus|batal|dibatalkan|tolak|ditolak|nonaktif|arsip)\b/.test(text)
  ) {
    return {
      kind: 'delete',
      badge: text.includes('batal') ? 'AKSI DIBATALKAN' : 'DATA DIHAPUS / DITOLAK',
    };
  }
  if (
    t.action === 'create' ||
    /\b(ditambah|ditambahkan|dibuat|tercatat|dicatat|didaftarkan|berhasil dibuat|berhasil dicatat)\b/.test(text)
  ) {
    return { kind: 'create', badge: 'DATA BERHASIL DITAMBAHKAN' };
  }
  if (t.action === 'update' || t.type === 'success') {
    return { kind: 'update', badge: 'AKSI BERHASIL DIPROSES' };
  }
  return { kind: 'info', badge: 'NOTIFIKASI SISTEM' };
}

const ToastContext = createContext<{
  pushToast: (t: ToastPayload) => void;
  confirmAction: (opts: ConfirmActionOptions) => Promise<boolean>;
} | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [activePopup, setActivePopup] = useState<ActivePopup | null>(null);
  const [popupPaused, setPopupPaused] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const popupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPopupTimer = useCallback(() => {
    if (popupTimerRef.current) {
      clearTimeout(popupTimerRef.current);
      popupTimerRef.current = null;
    }
  }, []);

  const closePopup = useCallback(() => {
    clearPopupTimer();
    setActivePopup(null);
    setPopupPaused(false);
  }, [clearPopupTimer]);

  // Auto-dismiss centered popup cleanly (pauses while hovered)
  useEffect(() => {
    if (!activePopup || popupPaused) return;
    clearPopupTimer();
    popupTimerRef.current = setTimeout(() => {
      setActivePopup(null);
    }, activePopup.durationMs);
    return clearPopupTimer;
  }, [activePopup, popupPaused, clearPopupTimer]);

  // Esc key closes active popup or cancels confirmation dialog
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingConfirm) {
          pendingConfirm.resolve(false);
          setPendingConfirm(null);
        } else if (activePopup) {
          closePopup();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePopup, pendingConfirm, closePopup]);

  const pushToast = useCallback((t: ToastPayload) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const meta = classifyCrudAction(t);
    const mode = t.mode ?? 'popup';

    if (mode === 'toast') {
      setToasts((prev) => [...prev.slice(-2), { ...t, id }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, t.durationMs ?? 4000);
      return;
    }

    const durationMs = t.durationMs ?? (meta.kind === 'error' ? 4200 : 2600);
    setPopupPaused(false);
    setActivePopup({
      ...t,
      id,
      resolvedKind: meta.kind,
      badgeLabel: meta.badge,
      durationMs,
    });
  }, []);

  const confirmAction = useCallback((opts: ConfirmActionOptions) => {
    return new Promise<boolean>((resolve) => {
      setPendingConfirm({ ...opts, resolve });
    });
  }, []);

  const handleConfirmDecision = (accepted: boolean) => {
    if (!pendingConfirm) return;
    const { resolve } = pendingConfirm;
    setPendingConfirm(null);
    resolve(accepted);
  };

  return (
    <ToastContext.Provider value={{ pushToast, confirmAction }}>
      {children}

      {activePopup && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-live="assertive"
          onClick={closePopup}
          className="no-print wms-backdrop-enter fixed inset-0 z-[70] flex items-center justify-center bg-[#1A1613]/40 p-4 backdrop-blur-[2px]"
        >
          <div
            key={activePopup.id}
            onClick={(e) => e.stopPropagation()}
            onMouseEnter={() => setPopupPaused(true)}
            onMouseLeave={() => setPopupPaused(false)}
            className="wms-popup-enter relative w-full max-w-[430px] overflow-hidden rounded-2xl border border-[#DDD4C7] bg-white shadow-[0_20px_50px_-14px_rgba(26,22,19,0.28)]"
          >
            <div className="flex items-start gap-3.5 px-5 py-5">
              <div
                className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${activePopup.resolvedKind === 'error'
                  ? 'border-rose-200 bg-rose-50 text-[#9C3A1F]'
                  : activePopup.resolvedKind === 'delete'
                    ? 'border-amber-200 bg-amber-50 text-amber-700'
                    : activePopup.resolvedKind === 'info'
                      ? 'border-[#E6D9BE] bg-[#FAF7F2] text-[#9A6E12]'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  }`}
              >
                {activePopup.resolvedKind === 'error' ? (
                  <XCircle className="h-5 w-5" strokeWidth={2} />
                ) : activePopup.resolvedKind === 'delete' ? (
                  <Trash2 className="h-5 w-5" strokeWidth={2} />
                ) : activePopup.resolvedKind === 'info' ? (
                  <Info className="h-5 w-5" strokeWidth={2} />
                ) : (
                  <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
                )}
              </div>

              <div className="min-w-0 flex-1 pr-6">
                <p
                  className={`text-[11px] font-semibold tracking-wide uppercase ${activePopup.resolvedKind === 'error'
                    ? 'text-[#9C3A1F]'
                    : activePopup.resolvedKind === 'delete'
                      ? 'text-amber-700'
                      : activePopup.resolvedKind === 'info'
                        ? 'text-[#8E640E]'
                        : 'text-emerald-700'
                    }`}
                >
                  {activePopup.badgeLabel}
                </p>
                <h3 className="mt-1 text-[15px] font-semibold leading-snug text-[#1E1A16]">
                  {activePopup.title}
                </h3>
                {activePopup.description && (
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#5E564C]">
                    {activePopup.description}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={closePopup}
                aria-label="Tutup popup"
                className="absolute right-3.5 top-3.5 flex h-7 w-7 items-center justify-center rounded-lg text-[#7A7065] transition-colors hover:bg-[#ECE5DC] hover:text-[#1E1A16]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-between border-t border-[#EAE2D7] bg-[#FAF7F2] px-5 py-3">
              <span className="text-[11px] font-medium text-[#7A7065]">
                Tekan <kbd className="rounded border border-[#DDD4C7] bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#5E564C]">ESC</kbd> untuk tutup
              </span>
              <button
                type="button"
                autoFocus
                onClick={closePopup}
                className={`inline-flex min-w-[92px] items-center justify-center rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors ${activePopup.resolvedKind === 'error'
                  ? 'bg-[#9C3A1F] text-white hover:bg-[#7F2E18]'
                  : activePopup.resolvedKind === 'info'
                    ? 'bg-[#C9921A] text-[#1E1A16] hover:bg-[#B38014]'
                    : 'bg-[#1E1A16] text-white hover:bg-[#2A211A]'
                  }`}
              >
                Oke
              </button>
            </div>

            <div className="h-[3px] w-full bg-[#ECE5DC]">
              <div
                key={activePopup.id}
                className={`h-full origin-left ${activePopup.resolvedKind === 'error'
                  ? 'bg-[#9C3A1F]'
                  : activePopup.resolvedKind === 'delete'
                    ? 'bg-amber-600'
                    : activePopup.resolvedKind === 'info'
                      ? 'bg-[#C9921A]'
                      : 'bg-emerald-600'
                  }`}
                style={{
                  animation: `wms-popup-progress ${activePopup.durationMs}ms linear forwards`,
                  animationPlayState: popupPaused ? 'paused' : 'running',
                }}
              />
            </div>
          </div>
        </div>
      )}

      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => handleConfirmDecision(false)}
          className="no-print wms-backdrop-enter fixed inset-0 z-[75] flex items-center justify-center bg-[#1A1613]/45 p-4 backdrop-blur-[2px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="wms-popup-enter w-full max-w-[440px] overflow-hidden rounded-2xl border border-[#DDD4C7] bg-white shadow-[0_20px_50px_-14px_rgba(26,22,19,0.3)]"
          >
            <div className="flex items-start gap-3.5 px-6 py-5">
              <div
                className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${pendingConfirm.variant === 'danger'
                  ? 'border-rose-200 bg-rose-50 text-[#9C3A1F]'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
                  }`}
              >
                <AlertTriangle className="h-5 w-5" strokeWidth={2} />
              </div>

              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold tracking-wide text-[#7A7065] uppercase">
                  Konfirmasi Tindakan
                </p>
                <h3 className="mt-1 text-[15px] font-semibold leading-snug text-[#1E1A16]">
                  {pendingConfirm.title}
                </h3>
                {pendingConfirm.description && (
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#5E564C]">
                    {pendingConfirm.description}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-[#EAE2D7] bg-[#FAF7F2] px-6 py-3.5">
              <button
                type="button"
                onClick={() => handleConfirmDecision(false)}
                className="rounded-lg border border-[#DDD4C7] bg-white px-4 py-2 text-xs font-semibold text-[#1E1A16] transition-colors hover:bg-[#ECE5DC]"
              >
                {pendingConfirm.cancelLabel ?? 'Batal'}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => handleConfirmDecision(true)}
                className={`rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${pendingConfirm.variant === 'danger'
                  ? 'bg-[#9C3A1F] text-white hover:bg-[#7F2E18]'
                  : 'bg-[#C9921A] text-[#1E1A16] hover:bg-[#B38014]'
                  }`}
              >
                {pendingConfirm.confirmLabel ?? 'Ya, Lanjutkan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="no-print fixed right-5 top-16 z-[60] flex max-w-sm flex-col gap-2"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`wms-toast-enter flex items-start gap-3 rounded-xl border bg-white px-4 py-3 shadow-[0_8px_24px_-8px_rgba(30,26,22,0.16)] ${t.type === 'success'
                ? 'border-emerald-300 text-[#1E1A16]'
                : t.type === 'error'
                  ? 'border-rose-300 text-[#1E1A16]'
                  : 'border-[#DDD4C7] text-[#1E1A16]'
                }`}
            >
              {t.type === 'success' && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />}
              {t.type === 'error' && <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#9C3A1F]" />}
              {t.type === 'info' && <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#8E640E]" />}
              <div className="min-w-0 flex-1 text-xs">
                <p className="font-bold text-[#1E1A16]">{t.title}</p>
                {t.description && <p className="mt-0.5 text-[11px] text-[#5E564C]">{t.description}</p>}
              </div>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((i) => i.id !== t.id))}
                className="rounded-full p-1 text-[#7A7065] transition-colors hover:bg-[#ECE5DC] hover:text-[#1E1A16]"
                aria-label="Tutup notifikasi"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast harus digunakan dalam ToastProvider');
  return ctx;
}

/* User avatar, presence, and author attribution badge */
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
          className={`absolute bottom-0 right-0 ${dotDims} rounded-full ring-2 ring-white ${isOnline ? 'bg-emerald-500' : 'bg-stone-300'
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
  entityTable,
  entityId,
  entityLabel,
}: {
  name?: string | null;
  role?: string | null;
  updatedByName?: string | null;
  entityTable?: string;
  entityId?: string;
  entityLabel?: string;
}) {
  const displayName = name || 'Sistem';
  const isMaster = (role ?? '').toLowerCase().includes('master');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<EditHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const canOpenHistory = Boolean(entityTable && entityId);

  const handleOpenHistory = async () => {
    if (!entityTable || !entityId) return;
    setHistoryOpen(true);
    setLoadingHistory(true);
    try {
      const res = await apiRequest<{ data: EditHistoryItem[] }>(
        `/api/edit-history?entityTable=${encodeURIComponent(entityTable)}&entityId=${encodeURIComponent(entityId)}`
      );
      setHistoryItems(res.data);
    } catch {
      setHistoryItems([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  const innerContent = (
    <div className="flex items-start gap-2 text-left">
      <UserAvatar name={displayName} size="xs" />
      <div className="min-w-0 leading-tight">
        <p className="truncate text-xs font-semibold text-stone-800">{displayName}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-1">
          {role && (
            <span
              className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[10px] font-bold ${isMaster
                ? 'bg-slate-800 text-slate-100'
                : 'bg-slate-100 text-slate-600'
                }`}
            >
              {isMaster && <ShieldCheck className="h-2.5 w-2.5 text-slate-300" />}
              {role}
            </span>
          )}
          {canOpenHistory && (
            <span
              className="inline-flex items-center gap-0.5 text-[10px] font-medium text-slate-400 group-hover/author:text-[#B8820E]"
              title={
                updatedByName
                  ? `Terakhir diedit ${updatedByName} · Klik untuk lihat riwayat lengkap`
                  : 'Klik untuk lihat riwayat input & editor'
              }
            >
              <Clock className="h-2.5 w-2.5" />
            </span>
          )}
        </div>
      </div>
    </div>
  );

  if (!canOpenHistory) {
    return innerContent;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleOpenHistory()}
        className="group/author rounded-lg p-1 -m-1 transition hover:bg-slate-100/90"
        title="Klik untuk melihat riwayat lengkap siapa yang membuat & mengedit beserta tanggalnya"
      >
        {innerContent}
      </button>

      <Modal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title={`Riwayat Editor${entityLabel ? `: ${entityLabel}` : ''}`}
        subtitle="Daftar lengkap pembuat dan semua PIC yang pernah mengubah data ini beserta tanggal & jam WIB."
        maxWidth="max-w-lg"
      >
        {loadingHistory ? (
          <p className="py-6 text-center text-xs text-slate-500">Memuat riwayat perubahan...</p>
        ) : historyItems.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            Dibuat oleh <strong>{displayName}</strong>. Belum ada perubahan lanjutan tercatat.
          </p>
        ) : (
          <div className="relative space-y-3 pl-5">
            <div className="absolute bottom-2 left-2 top-2 w-0.5 bg-slate-200" />
            {historyItems.map((h, idx) => (
              <div key={h.id} className="relative rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <span
                  className={`absolute -left-[18px] top-3.5 h-3 w-3 rounded-full ring-4 ring-white ${idx === 0 ? 'bg-[#E6AE24]' : 'bg-slate-400'
                    }`}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-extrabold text-slate-900">{h.editor_name}</p>
                  <span className="font-mono text-[10px] font-bold text-[#A3710A]">
                    {formatJakartaDateTime(h.edited_at)}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {h.editor_role} · {h.action.replace(/_/g, ' ')}
                </p>
                {h.reason && (
                  <p className="mt-1 text-xs text-slate-700">{h.reason}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </>
  );
}

/* Status badges */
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

/* Modal, pagination bar, and empty state */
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
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  const modalNode = (
    <div
      onClick={onClose}
      className="wms-backdrop-enter fixed inset-0 z-[100] flex items-center justify-center bg-[#1A1613]/55 p-4 backdrop-blur-[2px] sm:p-6"
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`wms-popup-enter relative flex max-h-[90vh] w-full ${maxWidth} flex-col overflow-hidden rounded-2xl border border-[#DDD4C7] bg-white shadow-[0_24px_60px_-16px_rgba(26,22,19,0.42)]`}
      >
        <div className="no-print flex shrink-0 items-start justify-between border-b border-[#DDD4C7] bg-[#FAF7F2] px-6 py-4">
          <div>
            <h2 className="text-base font-bold tracking-tight text-[#1E1A16]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[#5E564C]">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#7A7065] transition-colors hover:bg-[#ECE5DC] hover:text-[#1E1A16]"
            aria-label="Tutup dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return modalNode;
  return createPortal(modalNode, document.body);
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
    <div className="wms-pagination-bar no-print flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-[#DDD4C7] bg-[#FAF7F2] px-5 py-3.5 text-xs text-[#5E564C]">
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
              className={`min-w-[30px] rounded-lg px-2 py-1.5 font-mono text-xs font-bold transition tabular-nums ${p === page
                ? 'bg-[#141619] text-[#F4C954] ring-1 ring-[#E8B229]/45 shadow-xs'
                : 'border border-[#E5E0D5] bg-white text-zinc-700 hover:border-[#E8B229]/60 hover:bg-[#FDF8E8]'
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

/* Search input and single-select dropdown primitives */
export function SearchInput({
  value,
  onChange,
  placeholder = 'Ketik kata kunci pencarian...',
  className = '',
  resultCount,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  className?: string;
  resultCount?: number;
}) {
  return (
    <div className={`group relative flex items-center ${className}`}>
      <div className="pointer-events-none absolute left-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-[#ECE5DC] text-[#5E564C] transition-colors duration-150 group-focus-within:bg-[#C9921A] group-focus-within:text-[#1E1A16]">
        <Search className="h-3.5 w-3.5" />
      </div>
      <input
        type="text"
        role="searchbox"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            onChange('');
          }
        }}
        placeholder={placeholder}
        className="w-full rounded-full border border-[#DDD4C7] bg-white py-2 pl-10 pr-24 text-xs font-medium text-[#1E1A16] outline-none transition-colors duration-150 placeholder:text-[#8E857B] hover:border-[#C7BCAF] focus:border-[#C9921A] focus:ring-2 focus:ring-[#C9921A]/20"
      />
      <div className="absolute right-2 flex items-center gap-1.5">
        {typeof resultCount === 'number' && value.trim().length > 0 && (
          <span className="rounded-full bg-[#FDF8E8] px-2 py-0.5 font-mono text-[10px] font-extrabold text-[#9A6B08] ring-1 ring-[#E8B229]/45">
            {resultCount} hasil
          </span>
        )}
        {value ? (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Hapus pencarian"
            className="flex h-6 w-6 items-center justify-center rounded-full bg-[#F3F0E8] text-zinc-500 transition hover:bg-rose-100 hover:text-rose-700"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : (
          <span className="hidden rounded-full bg-[#F3F0E8] px-2.5 py-0.5 text-[10px] font-bold text-zinc-500 transition group-focus-within:bg-[#FDF8E8] group-focus-within:text-[#9A6B08] sm:inline-block">
            Search
          </span>
        )}
      </div>
    </div>
  );
}

export interface SearchableSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  badge?: string;
  imageUrl?: string | null;
}

export function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = 'Cari dan pilih...',
  emptyText = 'Tidak ditemukan pilihan yang cocok',
  disabled = false,
}: {
  options: SearchableSelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const selected = options.find((o) => o.value === value) ?? null;
  const q = query.trim().toLowerCase();
  const filtered = q
    ? options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.sublabel ?? '').toLowerCase().includes(q) ||
        (o.badge ?? '').toLowerCase().includes(q)
    )
    : options;

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#DDD7C9] bg-white px-3 py-2 text-left text-sm transition hover:border-[#C9BEA8] focus:border-[#D99B16] focus:outline-none focus:ring-4 focus:ring-[#E8B229]/15 disabled:cursor-not-allowed disabled:bg-zinc-100"
      >
        <div className="flex min-w-0 items-center gap-2">
          {selected?.imageUrl && (
            <img
              src={selected.imageUrl}
              alt={selected.label}
              className="h-6 w-6 shrink-0 rounded-md border border-[#E8E4DA] object-cover"
            />
          )}
          <div className="min-w-0">
            {selected ? (
              <div className="flex items-center gap-1.5 truncate">
                {selected.badge && (
                  <span className="rounded bg-[#FDF8E8] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#9A6B08]">
                    {selected.badge}
                  </span>
                )}
                <span className="truncate font-semibold text-[#141619]">{selected.label}</span>
              </div>
            ) : (
              <span className="text-zinc-400">{placeholder}</span>
            )}
          </div>
        </div>
        <ChevronDown className={`h-4 w-4 shrink-0 text-zinc-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-[#E8E4DA] bg-white shadow-xl">
          <div className="border-b border-[#F1EEE7] p-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ketik untuk mencari..."
                className="w-full rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] py-1.5 pl-8 pr-7 text-xs font-medium text-[#141619] outline-none focus:border-[#D99B16] focus:bg-white"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
          <div className="max-h-56 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-slate-400">{emptyText}</p>
            ) : (
              filtered.map((opt) => {
                const isSelected = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                      setQuery('');
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${isSelected ? 'bg-[#FDF8E8] text-[#7A5306]' : 'hover:bg-[#FAF9F5] text-zinc-800'
                      }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {opt.imageUrl && (
                        <img
                          src={opt.imageUrl}
                          alt={opt.label}
                          className="h-7 w-7 shrink-0 rounded-md border border-slate-200 object-cover"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {opt.badge && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                              {opt.badge}
                            </span>
                          )}
                          <span className="truncate font-semibold">{opt.label}</span>
                        </div>
                        {opt.sublabel && (
                          <p className="truncate text-[10px] text-slate-500">{opt.sublabel}</p>
                        )}
                      </div>
                    </div>
                    {isSelected && <Check className="h-4 w-4 shrink-0 text-[#C48B11]" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export interface SingleSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  badge?: string;
  dotColor?: 'emerald' | 'amber' | 'rose' | 'sky' | 'slate' | 'gold';
}

const DOT_BG: Record<NonNullable<SingleSelectOption['dotColor']>, string> = {
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  sky: 'bg-sky-500',
  slate: 'bg-slate-400',
  gold: 'bg-[#E6AE24]',
};

/**
 * Sleek Single-Select Dropdown (Portal-rendered so it NEVER clips inside cards/modals).
 * Replaces boxy native <select> boxes across CheeseOps ERP with crisp Obsidian & Cheese Gold styling.
 */
export function SingleSelect({
  options,
  value,
  onChange,
  placeholder = 'Pilih opsi...',
  prefixLabel,
  className = '',
  size = 'md',
  searchable,
  disabled = false,
  ariaLabel,
}: {
  options: SingleSelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  prefixLabel?: string;
  className?: string;
  size?: 'sm' | 'md';
  searchable?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; openUp: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? null;
  const showSearch = searchable ?? options.length > 7;

  const updatePosition = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - r.bottom;
    const openUp = spaceBelow < 240 && r.top > 240;
    setCoords({
      top: openUp ? r.top - 6 : r.bottom + 6,
      left: Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 210) - 8)),
      width: Math.max(r.width, 200),
      openUp,
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
      setQuery('');
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setQuery('');
      }
    };
    const onScrollOrResize = () => updatePosition();
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, updatePosition]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.sublabel ?? '').toLowerCase().includes(q) ||
        (o.badge ?? '').toLowerCase().includes(q)
    )
    : options;

  const padCls = size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-3.5 py-2.5 text-xs';

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel ?? placeholder}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
        }}
        className={`flex w-full items-center justify-between gap-2.5 rounded-xl border bg-white text-left font-semibold shadow-2xs transition-all duration-150 ${padCls} ${open
          ? 'border-[#D99B16] ring-4 ring-[#E8B229]/15'
          : 'border-[#E2DDD0] hover:border-[#C9BEA8]'
          } disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {prefixLabel && (
            <span className="shrink-0 rounded-md bg-[#F4F1E8] px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-zinc-500">
              {prefixLabel}
            </span>
          )}
          {selected?.dotColor && (
            <span className={`h-2 w-2 shrink-0 rounded-full ${DOT_BG[selected.dotColor]}`} />
          )}
          {selected?.badge && (
            <span className="shrink-0 rounded bg-[#FDF8E8] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#9A6B08]">
              {selected.badge}
            </span>
          )}
          <span className={`truncate ${selected ? 'text-[#141619]' : 'font-normal text-zinc-400'}`}>
            {selected ? selected.label : placeholder}
          </span>
        </div>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-150 ${open ? 'rotate-180 text-[#C48B11]' : ''
            }`}
        />
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: 'fixed',
              top: coords.openUp ? undefined : coords.top,
              bottom: coords.openUp ? window.innerHeight - coords.top : undefined,
              left: coords.left,
              width: coords.width,
              zIndex: 9999,
            }}
            className="overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white shadow-2xl ring-1 ring-black/5"
          >
            {showSearch && (
              <div className="border-b border-[#F1EEE7] bg-[#FAF9F5] p-2">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
                  <input
                    type="text"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Cari opsi..."
                    className="w-full rounded-lg border border-[#E5E0D5] bg-white py-1.5 pl-8 pr-7 text-xs font-medium text-[#141619] outline-none focus:border-[#D99B16]"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      className="absolute right-2 text-zinc-400 hover:text-zinc-700"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="max-h-60 overflow-y-auto p-1.5">
              {filtered.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-zinc-400">Tidak ada pilihan cocok</p>
              ) : (
                filtered.map((opt) => {
                  const isSel = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                        setQuery('');
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition ${isSel
                        ? 'bg-[#FDF8E8] font-bold text-[#7A5306]'
                        : 'font-medium text-zinc-700 hover:bg-[#FAF9F5] hover:text-[#141619]'
                        }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {opt.dotColor && (
                          <span className={`h-2 w-2 shrink-0 rounded-full ${DOT_BG[opt.dotColor]}`} />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {opt.badge && (
                              <span className="rounded bg-[#F4F1E8] px-1.5 py-0.5 font-mono text-[10px] font-bold text-zinc-700">
                                {opt.badge}
                              </span>
                            )}
                            <span className="truncate">{opt.label}</span>
                          </div>
                          {opt.sublabel && (
                            <p className="truncate text-[10px] font-normal text-zinc-400">{opt.sublabel}</p>
                          )}
                        </div>
                      </div>
                      {isSel && <Check className="h-3.5 w-3.5 shrink-0 text-[#C48B11]" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

export function MultiSelect({
  options,
  values,
  onChange,
  placeholder = 'Pilih satu atau lebih...',
  prefixLabel,
  allLabel = 'Semua Laporan',
  minSelected = 1,
  className = '',
  size = 'md',
  disabled = false,
  ariaLabel,
}: {
  options: SingleSelectOption[];
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  prefixLabel?: string;
  allLabel?: string;
  minSelected?: number;
  className?: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const validValues = values.filter((v) => options.some((o) => o.value === v));
  const allSelected = options.length > 0 && validValues.length === options.length;
  const firstSelected =
    validValues.length === 1 ? options.find((o) => o.value === validValues[0]) ?? null : null;

  const updatePosition = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - r.bottom;
    const openUp = spaceBelow < 310 && r.top > 310;
    const menuWidth = Math.max(r.width, 300);
    setCoords({
      top: openUp ? r.top - 6 : r.bottom + 6,
      left: Math.max(8, Math.min(r.left, window.innerWidth - menuWidth - 8)),
      width: menuWidth,
      openUp,
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScrollOrResize = () => updatePosition();
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, updatePosition]);

  const toggleItem = (val: string) => {
    const exists = validValues.includes(val);
    if (exists) {
      if (validValues.length <= minSelected) return;
      onChange(validValues.filter((x) => x !== val));
    } else {
      // Preserve canonical options order
      const nextSet = new Set([...validValues, val]);
      onChange(options.map((o) => o.value).filter((v) => nextSet.has(v)));
    }
  };

  const handleToggleAll = () => {
    if (allSelected) {
      if (minSelected > 0 && options.length > 0) {
        onChange([options[0].value]);
      } else {
        onChange([]);
      }
    } else {
      onChange(options.map((o) => o.value));
    }
  };

  const padCls = size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-3.5 py-2.5 text-xs';

  return (
    <div className={`relative inline-block ${className}`}>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel ?? placeholder}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
        }}
        className={`flex w-full items-center justify-between gap-2.5 rounded-xl border bg-white text-left font-semibold transition-colors duration-150 ${padCls} ${open
            ? 'border-[#C9921A] ring-2 ring-[#C9921A]/20'
            : 'border-[#DDD4C7] hover:border-[#C5B9A8]'
          } disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {prefixLabel && (
            <span className="shrink-0 rounded-md bg-[#ECE5DC] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#5E564C]">
              {prefixLabel}
            </span>
          )}
          {allSelected ? (
            <>
              <span className="shrink-0 rounded bg-[#1E1A16] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#E2C27A]">
                ALL
              </span>
              <span className="truncate text-[#1E1A16]">
                {allLabel} ({options.length})
              </span>
            </>
          ) : firstSelected ? (
            <>
              {firstSelected.dotColor && (
                <span className={`h-2 w-2 shrink-0 rounded-full ${DOT_BG[firstSelected.dotColor]}`} />
              )}
              {firstSelected.badge && (
                <span className="shrink-0 rounded bg-[#FAF7F2] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#8E640E]">
                  {firstSelected.badge}
                </span>
              )}
              <span className="truncate text-[#1E1A16]">{firstSelected.label}</span>
            </>
          ) : validValues.length > 1 ? (
            <>
              <span className="shrink-0 rounded bg-[#FAF3E1] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#8E640E]">
                {validValues.length}/{options.length}
              </span>
              <span className="truncate text-[#1E1A16]">
                {validValues.length} Laporan Dipilih
              </span>
            </>
          ) : (
            <span className="truncate font-normal text-[#8E857B]">{placeholder}</span>
          )}
        </div>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#7A7065] transition-transform duration-150 ${open ? 'rotate-180 text-[#8E640E]' : ''
            }`}
        />
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-multiselectable="true"
            style={{
              position: 'fixed',
              top: coords.openUp ? undefined : coords.top,
              bottom: coords.openUp ? window.innerHeight - coords.top : undefined,
              left: coords.left,
              width: coords.width,
              zIndex: 9999,
            }}
            className="overflow-hidden rounded-2xl border border-[#DDD4C7] bg-white shadow-[0_20px_50px_-14px_rgba(26,22,19,0.28)]"
          >
            {/* Select All Top Bar */}
            <div className="flex items-center justify-between border-b border-[#EAE2D7] bg-[#FAF7F2] px-3 py-2.5">
              <button
                type="button"
                onClick={handleToggleAll}
                className="flex items-center gap-2 text-xs font-semibold text-[#1E1A16] transition-colors hover:text-[#8E640E]"
              >
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded border transition-colors ${allSelected
                      ? 'border-[#1E1A16] bg-[#1E1A16] text-[#E2C27A]'
                      : 'border-[#C5B9A8] bg-white text-transparent'
                    }`}
                >
                  <Check className="h-3 w-3" strokeWidth={3} />
                </span>
                <span>{allSelected ? 'Batalkan Pilih Semua' : 'Pilih Semua (Select All)'}</span>
              </button>
              <span className="font-mono text-[10px] font-semibold text-[#5E564C]">
                {validValues.length}/{options.length}
              </span>
            </div>

            <div className="max-h-72 overflow-y-auto p-1.5">
              {options.map((opt) => {
                const checked = validValues.includes(opt.value);
                const lockedLast = checked && validValues.length <= minSelected;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onClick={() => toggleItem(opt.value)}
                    className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${checked
                        ? 'bg-[#FAF7F2] font-semibold text-[#1E1A16]'
                        : 'font-medium text-[#5E564C] hover:bg-[#FAF7F2] hover:text-[#1E1A16]'
                      }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${checked
                            ? 'border-[#1E1A16] bg-[#1E1A16] text-[#E2C27A]'
                            : 'border-[#C5B9A8] bg-white text-transparent'
                          } ${lockedLast ? 'opacity-70' : ''}`}
                      >
                        <Check className="h-3 w-3" strokeWidth={3} />
                      </span>
                      {opt.dotColor && (
                        <span className={`h-2 w-2 shrink-0 rounded-full ${DOT_BG[opt.dotColor]}`} />
                      )}
                      <span className="truncate">{opt.label}</span>
                    </div>
                    {opt.badge && (
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${opt.badge === 'MASTER'
                            ? 'bg-[#FAF3E1] text-[#8E640E]'
                            : 'bg-[#ECE5DC] text-[#5E564C]'
                          }`}
                      >
                        {opt.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between border-t border-[#EAE2D7] bg-[#FAF7F2] px-3 py-2">
              <span className="text-[11px] text-[#7A7065]">
                Bisa pilih lebih dari 1 laporan
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg bg-[#1E1A16] px-3 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#2A211A]"
              >
                Terapkan
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDownUp, History, Plus, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import type {
  InventoryBalance,
  InventoryMovement,
  InventoryMovementType,
  PaginatedResponse,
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
  MovementTypeBadge,
  PaginationBar,
  StockStatusBadge,
  useToast,
} from '../components/UiPrimitives.tsx';

export function InventoryPage() {
  const { can, settings } = useAuth();
  const { pushToast } = useToast();

  const [tab, setTab] = useState<'balances' | 'movements'>('balances');
  const [balances, setBalances] = useState<PaginatedResponse<InventoryBalance> | null>(null);
  const [allBalancesForSelect, setAllBalancesForSelect] = useState<InventoryBalance[]>([]);
  const [movements, setMovements] = useState<PaginatedResponse<InventoryMovement> | null>(null);
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [movTypeFilter, setMovTypeFilter] = useState<InventoryMovementType | ''>('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(true);

  // Adjustment modal
  const [adjOpen, setAdjOpen] = useState(false);
  const [adjProductId, setAdjProductId] = useState('');
  const [adjDate, setAdjDate] = useState(getJakartaDateParts().isoDate);
  const [adjDelta, setAdjDelta] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjReversesId, setAdjReversesId] = useState<string | null>(null);
  const [adjError, setAdjError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadBalances = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(search ? { search } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      });
      const [res, allRes] = await Promise.all([
        apiRequest<PaginatedResponse<InventoryBalance>>(`/api/inventory/balances?${qs}`),
        apiRequest<PaginatedResponse<InventoryBalance>>('/api/inventory/balances?pageSize=100'),
      ]);
      setBalances(res);
      setAllBalancesForSelect(allRes.data);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, search, statusFilter]);

  const loadMovements = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(search ? { search } : {}),
        ...(movTypeFilter ? { movementType: movTypeFilter } : {}),
        ...(createdByFilter ? { createdBy: createdByFilter } : {}),
      });
      const res = await apiRequest<PaginatedResponse<InventoryMovement>>(`/api/inventory/movements?${qs}`);
      setMovements(res);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, search, movTypeFilter, createdByFilter]);

  useEffect(() => {
    apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory')
      .then((r) => setUsersDir(r.data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (tab === 'balances') void loadBalances();
    else void loadMovements();
  }, [tab, loadBalances, loadMovements]);

  useRealtimeData(['inventory', 'production', 'shipments', 'products'], () => {
    if (tab === 'balances') void loadBalances();
    else void loadMovements();
  });

  const selectedBalance = allBalancesForSelect.find((b) => b.product_id === adjProductId);
  const threshold = settings?.adjustment_approval_threshold ?? 50;
  const needsSupervisor = Math.abs(Number(adjDelta) || 0) > threshold;

  const handleSubmitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setAdjError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ before_balance: number; after_balance: number }>(
        '/api/inventory/adjustments',
        {
          method: 'POST',
          idempotencyKey: generateIdempotencyKey('inv-adj'),
          body: {
            product_id: adjProductId,
            business_date: adjDate,
            qty_delta: Number(adjDelta),
            reason: adjReason.trim(),
            reverses_movement_id: adjReversesId,
          },
        }
      );
      pushToast({
        type: 'success',
        title: 'Adjustment stok tercatat di ledger',
        description: `Saldo berubah dari ${res.before_balance} menjadi ${res.after_balance}.`,
      });
      setAdjOpen(false);
      setAdjDelta('');
      setAdjReason('');
      setAdjReversesId(null);
      if (tab === 'balances') void loadBalances();
      else void loadMovements();
    } catch (err) {
      setAdjError(err instanceof ApiError ? err.message : 'Gagal menyimpan adjustment');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
            Inventory Kue (Ledger)
          </h1>
          <p className="mt-1 text-sm text-stone-500">
            Stok akhir dihitung otomatis dari ledger append-only · Sinkron realtime antar akun.
          </p>
        </div>
        {can('inventory:adjust') && (
          <button
            type="button"
            onClick={() => {
              setAdjError(null);
              setAdjReversesId(null);
              setAdjOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-bold text-amber-50 shadow-sm hover:bg-stone-800"
          >
            <Plus className="h-4 w-4" /> Catat Adjustment Stok
          </button>
        )}
      </div>

      {/* Tabs & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <div className="inline-flex rounded-xl border border-[#E2DACB] bg-[#FAF8F4] p-1">
          <button
            type="button"
            onClick={() => {
              setTab('balances');
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
              tab === 'balances' ? 'bg-stone-900 text-amber-50' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" /> Saldo Stok Saat Ini
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('movements');
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
              tab === 'movements' ? 'bg-stone-900 text-amber-50' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <History className="h-3.5 w-3.5" /> Histori Movement (Append-Only)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-stone-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={tab === 'balances' ? 'Cari produk atau SKU...' : 'Cari produk, ref, pelaku...'}
              className="rounded-xl border border-[#E2DACB] bg-[#FAF8F4] py-2 pl-8 pr-3 text-xs outline-none focus:border-amber-500 focus:bg-white"
            />
          </div>

          {tab === 'balances' ? (
            <select
              aria-label="Filter status stok"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-xs font-medium text-stone-700"
            >
              <option value="">Semua Status</option>
              <option value="AMAN">AMAN</option>
              <option value="MENIPIS">MENIPIS</option>
              <option value="HABIS">HABIS</option>
            </select>
          ) : (
            <>
              <select
                aria-label="Filter jenis movement"
                value={movTypeFilter}
                onChange={(e) => {
                  setMovTypeFilter(e.target.value as InventoryMovementType | '');
                  setPage(1);
                }}
                className="rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-xs font-medium text-stone-700"
              >
                <option value="">Semua Jenis</option>
                <option value="opening">Saldo Awal</option>
                <option value="production_good">Produksi Bagus</option>
                <option value="shipment">Dispatch SJ</option>
                <option value="adjustment_in">Adj Masuk</option>
                <option value="adjustment_out">Adj Keluar</option>
                <option value="return_in">Retur Masuk</option>
                <option value="correction">Koreksi</option>
              </select>
              <select
                aria-label="Filter penginput movement"
                value={createdByFilter}
                onChange={(e) => {
                  setCreatedByFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-xs font-medium text-stone-700"
              >
                <option value="">Semua Pelaku</option>
                {usersDir.map((u) => (
                  <option key={u.user_id} value={u.user_id}>
                    {u.full_name}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
      </div>

      {/* Balances Tab */}
      {tab === 'balances' && (
        <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-2.5 text-xs text-slate-600">
            <span>
              <strong>Ledger Gudang Pusat:</strong> Sisa PO yang belum memiliki Surat Jalan dispatched tetap tercatat di{' '}
              <strong>Stok Fisik Gudang Pusat</strong>. Saat SJ di-dispatch (Goods Issue), stok otomatis terpotong dan berpindah ke{' '}
              <strong className="text-amber-800">Stok In-Transit (Dalam Perjalanan)</strong> hingga diterima (GRN) oleh Gudang Cabang.
            </span>
          </div>
          {loading && !balances ? (
            <div className="p-10 text-center text-sm text-stone-500">Menghitung saldo dari ledger...</div>
          ) : !balances || balances.data.length === 0 ? (
            <EmptyState
              title="Tidak ada produk ditemukan"
              description="Coba ubah filter atau tambahkan master produk terlebih dahulu."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-[11px] font-bold uppercase tracking-wider text-stone-500">
                    <tr>
                      <th className="px-4 py-3">Produk</th>
                      <th className="px-4 py-3">Kategori</th>
                      <th className="px-4 py-3 text-right">Stok Fisik (On-Hand)</th>
                      <th className="px-4 py-3 text-right">Stok Terpesan (Reserved)</th>
                      <th className="px-4 py-3 text-right">Stok Bebas (Available)</th>
                      <th className="px-4 py-3 text-right">In-Transit (Di Jalan)</th>
                      <th className="px-4 py-3 text-right">Batas Aman</th>
                      <th className="px-4 py-3">Status</th>
                      {can('inventory:adjust') && <th className="px-4 py-3 text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F3EFE6]">
                    {balances.data.map((b) => (
                      <tr key={b.product_id} className="hover:bg-amber-50/30">
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2.5">
                            {b.image_url && (
                              <img
                                src={b.image_url}
                                alt={b.product_name}
                                className="h-9 w-9 shrink-0 rounded-lg border border-slate-200 object-cover"
                              />
                            )}
                            <div>
                              <p className="font-semibold text-stone-900">{b.product_name}</p>
                              <p className="font-mono text-[11px] text-stone-400">{b.sku || '—'}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-xs text-stone-600">{b.category_name || '—'}</td>
                        <td className="px-4 py-3.5 text-right font-mono text-base font-bold text-stone-900 tabular-nums">
                          {b.on_hand} <span className="text-xs font-normal text-stone-400">{b.base_unit}</span>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs text-sky-800 tabular-nums">
                          {b.allocated_unshipped}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs text-emerald-800 tabular-nums">
                          {b.free_stock}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs font-bold tabular-nums">
                          {b.in_transit_qty > 0 ? (
                            <span
                              className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900"
                              title="Sudah memotong stok gudang, menunggu ACC terima oleh cabang"
                            >
                              {b.in_transit_qty}
                            </span>
                          ) : (
                            <span className="text-stone-300">0</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs text-stone-500 tabular-nums">
                          {b.minimum_stock}
                        </td>
                        <td className="px-4 py-3.5">
                          <StockStatusBadge status={b.status} />
                        </td>
                        {can('inventory:adjust') && (
                          <td className="px-4 py-3.5 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setAdjProductId(b.product_id);
                                setAdjReversesId(null);
                                setAdjError(null);
                                setAdjOpen(true);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#E2DACB] px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                            >
                              <ArrowDownUp className="h-3.5 w-3.5" /> Adjust
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={balances.page}
                totalPages={balances.totalPages}
                total={balances.total}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* Movements Tab */}
      {tab === 'movements' && (
        <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
          {loading && !movements ? (
            <div className="p-10 text-center text-sm text-stone-500">Memuat ledger movement...</div>
          ) : !movements || movements.data.length === 0 ? (
            <EmptyState
              title="Belum ada histori movement"
              description="Movement ledger akan tercatat otomatis dari saldo awal, produksi bagus, dispatch surat jalan, dan adjustment."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold uppercase tracking-wider text-stone-500">
                    <tr>
                      <th className="px-4 py-3">Waktu (WIB)</th>
                      <th className="px-4 py-3">Produk</th>
                      <th className="px-4 py-3">Jenis</th>
                      <th className="px-4 py-3 text-right">Delta Qty</th>
                      <th className="px-4 py-3">Sumber / Alasan</th>
                      <th className="px-4 py-3">Diinput Oleh</th>
                      {can('inventory:adjust') && <th className="px-4 py-3 text-right">Koreksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F3EFE6]">
                    {movements.data.map((m) => (
                      <tr key={m.id} className="hover:bg-amber-50/20">
                        <td className="px-4 py-3 whitespace-nowrap text-stone-600">
                          <div className="font-medium text-stone-800">{formatJakartaDate(m.business_date)}</div>
                          <div className="text-[10px] text-stone-400">
                            {formatJakartaDateTime(m.created_at)}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-semibold text-stone-900">{m.product_name}</td>
                        <td className="px-4 py-3">
                          <MovementTypeBadge type={m.movement_type} />
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono text-sm font-bold tabular-nums ${
                            m.qty_delta > 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {m.qty_delta > 0 ? `+${m.qty_delta}` : m.qty_delta} {m.unit_snapshot}
                        </td>
                        <td className="px-4 py-3 text-stone-600">
                          <span className="font-mono font-semibold text-stone-800">
                            {m.source_ref || m.source_table}
                          </span>
                          {m.reason && <p className="text-[11px] text-stone-500">{m.reason}</p>}
                          {m.reverses_movement_id && (
                            <p className="font-mono text-[10px] text-violet-700">
                              Koreksi ref: {m.reverses_movement_id.slice(0, 8)}…
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <AuthorBadge name={m.created_by_name} role={m.created_by_role} />
                        </td>
                        {can('inventory:adjust') && (
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setAdjProductId(m.product_id);
                                setAdjDelta(String(-m.qty_delta));
                                setAdjReason(`Koreksi atas movement ${m.source_ref || m.id.slice(0, 8)}`);
                                setAdjReversesId(m.id);
                                setAdjError(null);
                                setAdjOpen(true);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-violet-200 px-2 py-1 text-[11px] font-semibold text-violet-800 hover:bg-violet-50"
                              title="Buat movement koreksi baru tanpa menghapus movement lama"
                            >
                              <RotateCcw className="h-3 w-3" /> Koreksi
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={movements.page}
                totalPages={movements.totalPages}
                total={movements.total}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* Adjustment Modal */}
      <Modal
        open={adjOpen}
        onClose={() => setAdjOpen(false)}
        title={adjReversesId ? 'Koreksi Movement Ledger' : 'Catat Adjustment Stok'}
        subtitle="Movement lama tidak pernah diubah/dihapus. Penyesuaian dicatat sebagai movement baru + audit."
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSubmitAdjustment} className="space-y-4">
          {adjReversesId && (
            <div className="rounded-xl border border-violet-200 bg-violet-50 px-3.5 py-2 text-xs text-violet-900">
              Mereferensikan movement sebelumnya: <span className="font-mono font-bold">{adjReversesId}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-stone-700">Produk *</label>
            <select
              required
              value={adjProductId}
              onChange={(e) => setAdjProductId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            >
              <option value="">— Pilih Produk —</option>
              {allBalancesForSelect.map((b) => (
                <option key={b.product_id} value={b.product_id}>
                  {b.product_name} (Saldo: {b.on_hand} {b.base_unit})
                </option>
              ))}
            </select>
            {selectedBalance && (
              <p className="mt-1 text-xs text-stone-500">
                Saldo saat ini: <strong className="font-mono text-stone-900">{selectedBalance.on_hand} {selectedBalance.base_unit}</strong> ·
                Batas pengurangan maksimum: <strong className="font-mono">-{selectedBalance.on_hand}</strong>
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-stone-700">Tanggal Bisnis *</label>
              <input
                type="date"
                required
                value={adjDate}
                onChange={(e) => setAdjDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">
                Qty Delta (+ masuk / − keluar) *
              </label>
              <input
                type="number"
                step="1"
                required
                value={adjDelta}
                onChange={(e) => setAdjDelta(e.target.value)}
                placeholder="Contoh: +10 atau -5"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>

          {needsSupervisor && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
              Adjustment melebihi ambang batas ({threshold} unit) — hanya dapat disetujui langsung oleh Master, Admin, atau Supervisor.
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-stone-700">Alasan Adjustment * (min 5 karakter)</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              placeholder="Contoh: Hasil stock opname chiller sore, selisih hitung fisik"
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] p-3 text-sm"
            />
          </div>

          {adjError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
              {adjError}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#EFEAE0] pt-4">
            <button
              type="button"
              onClick={() => setAdjOpen(false)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-stone-900 px-5 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800 disabled:opacity-50"
            >
              {submitting ? 'Mencatat...' : 'Simpan Adjustment ke Ledger'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

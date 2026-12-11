import React, { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  Pencil,
  Plus,
  Printer,
  Search,
  Send,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  OrderWithProgress,
  Outlet,
  PaginatedResponse,
  Shipment,
  ShipmentStatus,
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
  PaginationBar,
  ShipmentStatusBadge,
  useToast,
} from '../components/UiPrimitives.tsx';

export function ShipmentsPage() {
  const { user, settings, can } = useAuth();
  const { pushToast } = useToast();
  const isMaster = can('master:edit_any_data');

  const [shipments, setShipments] = useState<PaginatedResponse<Shipment> | null>(null);
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [eligibleOrders, setEligibleOrders] = useState<OrderWithProgress[]>([]);
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ShipmentStatus | ''>('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(true);

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [printTarget, setPrintTarget] = useState<Shipment | null>(null);
  const [deliverTarget, setDeliverTarget] = useState<Shipment | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Shipment | null>(null);

  // Master Edit SJ modal
  const [editTarget, setEditTarget] = useState<Shipment | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editPic, setEditPic] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editReceiver, setEditReceiver] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  // Create form
  const [selectedOutletId, setSelectedOutletId] = useState('');
  const [shipmentDate, setShipmentDate] = useState(getJakartaDateParts().isoDate);
  const [picName, setPicName] = useState(user?.full_name ?? '');
  const [notes, setNotes] = useState('');
  const [shipQtyMap, setShipQtyMap] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Deliver / Cancel states
  const [receiverName, setReceiverName] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const loadShipments = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(search ? { search } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(createdByFilter ? { createdBy: createdByFilter } : {}),
      });
      const [sRes, oRes, otRes] = await Promise.all([
        apiRequest<PaginatedResponse<Shipment>>(`/api/shipments?${qs}`),
        apiRequest<PaginatedResponse<OrderWithProgress>>('/api/orders?pageSize=100'),
        apiRequest<PaginatedResponse<Outlet>>('/api/outlets?pageSize=100'),
      ]);
      setShipments(sRes);
      setOutlets(otRes.data);
      setEligibleOrders(
        oRes.data.filter((o) => !o.cancelled_at && o.total_remaining_ship > 0)
      );
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, search, statusFilter, createdByFilter]);

  useEffect(() => {
    apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory')
      .then((r) => setUsersDir(r.data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadShipments();
  }, [loadShipments]);

  useRealtimeData(['shipments', 'orders', 'production', 'inventory'], () => {
    void loadShipments();
  });

  const outletEligibleOrders = eligibleOrders.filter((o) => o.outlet_id === selectedOutletId);

  const handleCreateShipment = async (dispatchImmediately: boolean) => {
    if (submitting) return;
    setFormError(null);

    const items = outletEligibleOrders.flatMap((o) =>
      o.items
        .filter((i) => i.remaining_ship > 0)
        .map((i) => ({
          order_id: o.id,
          order_item_id: i.id,
          product_id: i.product_id,
          qty: Number(shipQtyMap[i.id]) || 0,
        }))
        .filter((x) => x.qty > 0)
    );

    if (items.length === 0) {
      setFormError('Masukkan minimal 1 qty kirim (> 0) pada baris PO yang tersedia.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await apiRequest<Shipment>('/api/shipments', {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey('create-sj'),
        body: {
          outlet_id: selectedOutletId,
          shipment_date: shipmentDate,
          pic_name_snapshot: picName,
          additional_notes: notes || null,
          dispatch_immediately: dispatchImmediately,
          items,
        },
      });
      pushToast({
        type: 'success',
        title: `${created.shipment_no} berhasil ${dispatchImmediately ? 'dibuat & di-dispatch' : 'disimpan sebagai draft'}`,
        description: 'Tercatat atas akun Anda dan tersinkron otomatis ke seluruh tim.',
      });
      setCreateOpen(false);
      setSelectedOutletId('');
      setNotes('');
      setShipQtyMap({});
      void loadShipments();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Gagal membuat Surat Jalan');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDispatchDraft = async (sj: Shipment) => {
    if (actionBusy) return;
    if (!window.confirm(`Dispatch ${sj.shipment_no}? Stok ledger akan berkurang sesuai qty kirim.`)) {
      return;
    }
    setActionBusy(true);
    try {
      const res = await apiRequest<Shipment>(`/api/shipments/${sj.id}/dispatch`, {
        method: 'POST',
        idempotencyKey: generateIdempotencyKey(`dispatch-${sj.id.slice(0, 8)}`),
      });
      pushToast({
        type: 'success',
        title: `${res.shipment_no} berhasil di-dispatch`,
        description: 'Movement stok keluar tercatat tepat 1× di ledger.',
      });
      void loadShipments();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Dispatch ditolak',
        description: err instanceof ApiError ? err.message : 'Gagal dispatch SJ',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleMarkDelivered = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deliverTarget || actionBusy) return;
    setActionBusy(true);
    try {
      const res = await apiRequest<Shipment>(`/api/shipments/${deliverTarget.id}/deliver`, {
        method: 'POST',
        body: { received_by_name: receiverName.trim() },
      });
      pushToast({
        type: 'success',
        title: `${res.shipment_no} ditandai diterima`,
        description: `Diterima oleh ${res.received_by_name}.`,
      });
      setDeliverTarget(null);
      setReceiverName('');
      void loadShipments();
    } catch (err) {
      pushToast({ type: 'error', title: 'Gagal menandai diterima', description: err instanceof Error ? err.message : '' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelShipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget || actionBusy) return;
    setActionBusy(true);
    try {
      const res = await apiRequest<Shipment>(`/api/shipments/${cancelTarget.id}/cancel`, {
        method: 'POST',
        body: { reason: cancelReason.trim() },
      });
      pushToast({
        type: 'info',
        title: `${res.shipment_no} dibatalkan`,
        description:
          cancelTarget.status === 'dispatched'
            ? 'Movement retur masuk (pembalik) telah dicatat ke ledger.'
            : 'Draft dibatalkan tanpa mengubah stok.',
      });
      setCancelTarget(null);
      setCancelReason('');
      void loadShipments();
    } catch (err) {
      pushToast({ type: 'error', title: 'Gagal membatalkan SJ', description: err instanceof Error ? err.message : '' });
    } finally {
      setActionBusy(false);
    }
  };

  const openMasterEdit = (sj: Shipment) => {
    setEditTarget(sj);
    setEditDate(sj.shipment_date);
    setEditPic(sj.pic_name_snapshot);
    setEditNotes(sj.additional_notes ?? '');
    setEditReceiver(sj.received_by_name ?? '');
    setEditReason('');
    setEditError(null);
  };

  const handleSaveMasterEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || actionBusy) return;
    setEditError(null);
    setActionBusy(true);
    try {
      await apiRequest(`/api/shipments/${editTarget.id}`, {
        method: 'PATCH',
        body: {
          shipment_date: editDate,
          pic_name_snapshot: editPic.trim(),
          additional_notes: editNotes.trim() || null,
          received_by_name: editReceiver.trim() || null,
          reason: editReason.trim(),
        },
      });
      pushToast({
        type: 'success',
        title: `${editTarget.shipment_no} diperbarui oleh Master`,
        description: 'Perubahan langsung tercatat ke audit log tanpa login ke akun penginput.',
      });
      setEditTarget(null);
      void loadShipments();
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : 'Gagal memperbarui SJ');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
            Surat Jalan (SJ)
          </h1>
          <p className="mt-1 text-sm text-stone-500">
            Satu SJ untuk satu outlet tujuan · Tercatat per akun penginput & sinkron realtime.
          </p>
        </div>
        {can('shipments:write') && (
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setPicName(user?.full_name ?? '');
              setCreateOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-bold text-amber-50 shadow-sm hover:bg-stone-800"
          >
            <Plus className="h-4 w-4" /> Buat Surat Jalan
          </button>
        )}
      </div>

      {/* Filters */}
      <div className="no-print flex flex-wrap items-center gap-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Cari no SJ, no PO, outlet, atau penginput..."
            className="w-full rounded-xl border border-[#E2DACB] bg-[#FAF8F4] py-2 pl-9 pr-3 text-sm outline-none focus:border-amber-500 focus:bg-white"
          />
        </div>
        <select
          aria-label="Filter penginput SJ"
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
        <select
          aria-label="Filter status SJ"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as ShipmentStatus | '');
            setPage(1);
          }}
          className="rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-xs font-medium text-stone-700"
        >
          <option value="">Semua Status</option>
          <option value="draft">Draft</option>
          <option value="dispatched">Dispatched</option>
          <option value="delivered">Delivered</option>
          <option value="cancelled">Dibatalkan</option>
        </select>
      </div>

      {/* Shipments Table */}
      <div className="no-print overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
        {loading && !shipments ? (
          <div className="p-10 text-center text-sm text-stone-500">Memuat daftar Surat Jalan...</div>
        ) : !shipments || shipments.data.length === 0 ? (
          <EmptyState
            title="Belum ada Surat Jalan"
            description="Buat Surat Jalan dari pesanan cabang yang telah dialokasikan hasil produksinya."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-[11px] font-bold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-4 py-3">Nomor SJ</th>
                    <th className="px-4 py-3">Outlet & PO Terkait</th>
                    <th className="px-4 py-3 text-right">Qty</th>
                    <th className="px-4 py-3">Diinput Oleh</th>
                    <th className="px-4 py-3">PIC / Penerima</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3EFE6]">
                  {shipments.data.map((sj) => (
                    <tr key={sj.id} className="hover:bg-amber-50/30">
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <p className="font-mono text-xs font-bold text-stone-900">{sj.shipment_no}</p>
                        <p className="text-[11px] text-stone-400">{formatJakartaDate(sj.shipment_date)}</p>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-800">
                            {sj.outlet_code}
                          </span>
                          <span className="text-xs font-semibold text-stone-800">{sj.outlet_name}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {sj.order_nos.map((no) => (
                            <span
                              key={no}
                              className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-600"
                            >
                              {no}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-sm font-bold tabular-nums">
                        {sj.items.reduce((s, i) => s + i.qty, 0)}
                      </td>
                      <td className="px-4 py-3.5">
                        <AuthorBadge
                          name={sj.created_by_name}
                          role={sj.created_by_role}
                          updatedByName={sj.updated_by_name}
                        />
                      </td>
                      <td className="px-4 py-3.5 text-xs text-stone-600">
                        <div>PIC: {sj.pic_name_snapshot}</div>
                        {sj.received_by_name && (
                          <div className="text-emerald-700 font-medium">Diterima: {sj.received_by_name}</div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <ShipmentStatusBadge status={sj.status} />
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPrintTarget(sj)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2DACB] px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                            title="Preview & Cetak A4"
                          >
                            <Printer className="h-3.5 w-3.5" /> Cetak
                          </button>
                          {isMaster && sj.status !== 'cancelled' && (
                            <button
                              type="button"
                              onClick={() => openMasterEdit(sj)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-200"
                              title="Edit langsung oleh Master"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                          {sj.status === 'draft' && can('shipments:dispatch') && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => void handleDispatchDraft(sj)}
                              className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-amber-700"
                            >
                              <Send className="h-3.5 w-3.5" /> Dispatch
                            </button>
                          )}
                          {sj.status === 'dispatched' && (
                            <span
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-900"
                              title="Hanya akun cabang tujuan yang dapat ACC barang sampai di Portal Cabang"
                            >
                              <Clock className="h-3.5 w-3.5" /> Menunggu ACC Cabang
                            </span>
                          )}
                          {(sj.status === 'draft' ||
                            (sj.status === 'dispatched' && can('orders:cancel'))) &&
                            can('shipments:write') && (
                              <button
                                type="button"
                                onClick={() => setCancelTarget(sj)}
                                className="rounded-lg border border-rose-200 p-1.5 text-rose-700 hover:bg-rose-50"
                                title="Batalkan SJ"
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
              page={shipments.page}
              totalPages={shipments.totalPages}
              total={shipments.total}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </>
        )}
      </div>

      {/* Create Shipment Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Buat Surat Jalan (SJ)"
        subtitle="Pilih satu outlet tujuan; seluruh PO yang digabungkan otomatis tervalidasi dari outlet yang sama."
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-bold text-stone-700">Outlet Tujuan *</label>
              <select
                value={selectedOutletId}
                onChange={(e) => {
                  setSelectedOutletId(e.target.value);
                  setShipQtyMap({});
                }}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              >
                <option value="">— Pilih Outlet —</option>
                {outlets.map((o) => {
                  const count = eligibleOrders.filter((ord) => ord.outlet_id === o.id).length;
                  return (
                    <option key={o.id} value={o.id}>
                      {o.code} — {o.name} ({count} PO siap)
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Tanggal Kirim *</label>
              <input
                type="date"
                value={shipmentDate}
                onChange={(e) => setShipmentDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">PIC Pengirim *</label>
              <input
                type="text"
                value={picName}
                onChange={(e) => setPicName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700">Catatan Pengiriman</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Contoh: Gunakan chiller box, kloter pagi"
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            />
          </div>

          {selectedOutletId && (
            <div className="space-y-3 pt-1">
              <h3 className="text-xs font-bold uppercase tracking-wider text-stone-600">
                Item PO Siap Dikirim (Outlet Sama)
              </h3>
              {outletEligibleOrders.length === 0 ? (
                <div className="rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] p-4 text-xs text-stone-500">
                  Tidak ada PO dengan hasil produksi teralokasi yang siap dikirim untuk outlet ini.
                </div>
              ) : (
                outletEligibleOrders.map((po) => (
                  <div key={po.id} className="rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] p-3.5">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-stone-900">{po.order_no}</span>
                      <span className="text-[11px] text-stone-500">
                        Tanggal PO: {formatJakartaDate(po.order_date)}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {po.items
                        .filter((i) => i.remaining_ship > 0)
                        .map((item) => (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs"
                          >
                            <div>
                              <p className="font-semibold text-stone-900">{item.product_name}</p>
                              <p className="text-[11px] text-stone-500">
                                Pesan: {item.ordered_qty} · Alokasi: {item.allocated_good_qty} · Terkirim:{' '}
                                {item.shipped_qty} ·{' '}
                                <strong className="text-amber-800">
                                  Maks Kirim: {item.remaining_ship} {item.unit_snapshot}
                                </strong>
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setShipQtyMap((prev) => ({
                                    ...prev,
                                    [item.id]: String(item.remaining_ship),
                                  }))
                                }
                                className="rounded bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-800 hover:bg-amber-100"
                              >
                                Isi Maks
                              </button>
                              <input
                                type="number"
                                min="0"
                                max={item.remaining_ship}
                                step="1"
                                value={shipQtyMap[item.id] ?? ''}
                                onChange={(e) =>
                                  setShipQtyMap((prev) => ({ ...prev, [item.id]: e.target.value }))
                                }
                                placeholder="0"
                                className="w-20 rounded-lg border border-[#DDD4C4] px-2 py-1 text-right font-mono text-xs"
                              />
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {formError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
              {formError}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 border-t border-[#EFEAE0] pt-4">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={submitting || !selectedOutletId}
              onClick={() => void handleCreateShipment(false)}
              className="rounded-xl border border-stone-900 px-4 py-2 text-xs font-bold text-stone-900 hover:bg-stone-100 disabled:opacity-40"
            >
              Simpan sebagai Draft
            </button>
            {can('shipments:dispatch') && (
              <button
                type="button"
                disabled={submitting || !selectedOutletId}
                onClick={() => void handleCreateShipment(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800 disabled:opacity-40"
              >
                <Truck className="h-3.5 w-3.5" /> Buat & Kirim SJ (Dispatch)
              </button>
            )}
          </div>
        </div>
      </Modal>

      {/* Master Edit SJ Modal */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit Master — ${editTarget?.shipment_no ?? ''}`}
        subtitle={`Input asli oleh ${editTarget?.created_by_name ?? 'Staf'}. Perubahan tercatat di audit log.`}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSaveMasterEdit} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-bold text-stone-700">Tanggal Kirim</label>
              <input
                type="date"
                required
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">PIC Pengirim</label>
              <input
                type="text"
                required
                value={editPic}
                onChange={(e) => setEditPic(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-stone-700">Nama Penerima (Opsional)</label>
            <input
              type="text"
              value={editReceiver}
              onChange={(e) => setEditReceiver(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-stone-700">Catatan Pengiriman</label>
            <input
              type="text"
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            />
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
              placeholder="Contoh: Perbaikan nama PIC penerima sesuai berita acara outlet"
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
              onClick={() => setEditTarget(null)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={actionBusy || editReason.trim().length < 5}
              className="rounded-xl bg-stone-900 px-5 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800 disabled:opacity-50"
            >
              Simpan Perubahan Master
            </button>
          </div>
        </form>
      </Modal>

      {/* A4 Print / PDF Preview Modal */}
      <Modal
        open={Boolean(printTarget)}
        onClose={() => setPrintTarget(null)}
        title={`Preview Cetak A4 — ${printTarget?.shipment_no ?? ''}`}
        subtitle="Format cetak resmi Surat Jalan sesuai spesifikasi operasional."
        maxWidth="max-w-3xl"
      >
        {printTarget && (
          <div>
            <div className="no-print mb-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-4 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800"
              >
                <Printer className="h-4 w-4" /> Cetak / Simpan PDF (A4)
              </button>
            </div>

            <div className="print-sheet rounded-xl border border-stone-300 bg-white p-8 text-stone-900">
              <div className="flex items-start justify-between border-b-2 border-stone-900 pb-4">
                <div>
                  <h2 className="text-xl font-extrabold uppercase tracking-tight">
                    {settings?.company_name || 'Jakarta Cheese Factory'}
                  </h2>
                  <p className="text-xs text-stone-600">Dokumen Operasional Pengiriman Internal</p>
                </div>
                <div className="text-right">
                  <p className="text-xs font-bold uppercase tracking-widest text-stone-500">
                    SURAT JALAN
                  </p>
                  <p className="font-mono text-lg font-extrabold">{printTarget.shipment_no}</p>
                  <p className="text-xs text-stone-600">
                    Tanggal: {formatJakartaDate(printTarget.shipment_date)}
                  </p>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-6 text-xs">
                <div className="rounded-lg border border-stone-200 p-3">
                  <p className="font-bold uppercase text-stone-500">Tujuan / Outlet</p>
                  <p className="mt-1 text-sm font-bold">
                    [{printTarget.outlet_code}] {printTarget.outlet_name}
                  </p>
                  <p className="mt-1 text-stone-600">
                    {printTarget.outlet_address || '(Alamat terbatas sesuai role)'}
                  </p>
                  {printTarget.outlet_contact_name && (
                    <p className="mt-0.5 text-stone-600">
                      PIC Outlet: {printTarget.outlet_contact_name}
                      {printTarget.outlet_phone ? ` · ${printTarget.outlet_phone}` : ''}
                    </p>
                  )}
                </div>
                <div className="rounded-lg border border-stone-200 p-3">
                  <p className="font-bold uppercase text-stone-500">Referensi Dokumen</p>
                  <p className="mt-1">
                    <strong>Nomor PO Terkait:</strong>
                  </p>
                  <p className="mt-0.5 font-mono text-[11px]">{printTarget.order_nos.join(', ')}</p>
                  <p className="mt-2">
                    <strong>PIC Pengirim:</strong> {printTarget.pic_name_snapshot}
                  </p>
                  <p className="mt-0.5">
                    <strong>Status:</strong> {printTarget.status.toUpperCase()}
                    {printTarget.dispatched_at
                      ? ` (${formatJakartaDateTime(printTarget.dispatched_at)})`
                      : ''}
                  </p>
                </div>
              </div>

              <table className="mt-6 w-full border-collapse text-xs">
                <thead>
                  <tr className="border-y-2 border-stone-800 bg-stone-100 text-left">
                    <th className="px-2 py-2">No</th>
                    <th className="px-2 py-2">No PO</th>
                    <th className="px-2 py-2">Nama Produk Kue</th>
                    <th className="px-2 py-2 text-right">Qty Aktual</th>
                    <th className="px-2 py-2">Satuan</th>
                  </tr>
                </thead>
                <tbody>
                  {printTarget.items.map((item, i) => (
                    <tr key={item.id} className="border-b border-stone-200">
                      <td className="px-2 py-2">{i + 1}</td>
                      <td className="px-2 py-2 font-mono">{item.order_no}</td>
                      <td className="px-2 py-2 font-semibold">{item.product_name}</td>
                      <td className="px-2 py-2 text-right font-mono font-bold">{item.qty}</td>
                      <td className="px-2 py-2">{item.unit_snapshot}</td>
                    </tr>
                  ))}
                  <tr className="bg-stone-50 font-bold">
                    <td colSpan={3} className="px-2 py-2 text-right">
                      TOTAL QTY DIKIRIM
                    </td>
                    <td className="px-2 py-2 text-right font-mono">
                      {printTarget.items.reduce((s, i) => s + i.qty, 0)}
                    </td>
                    <td className="px-2 py-2">Unit</td>
                  </tr>
                </tbody>
              </table>

              {printTarget.additional_notes && (
                <div className="mt-4 rounded-lg border border-stone-200 p-3 text-xs">
                  <strong>Catatan Tambahan:</strong> {printTarget.additional_notes}
                </div>
              )}

              <div className="mt-10 grid grid-cols-3 gap-6 text-center text-xs">
                <div>
                  <p className="font-semibold">Disiapkan Oleh (Gudang)</p>
                  <div className="mt-14 border-b border-stone-400" />
                  <p className="mt-1 text-stone-500">Nama & Tanda Tangan</p>
                </div>
                <div>
                  <p className="font-semibold">Pengirim (PIC)</p>
                  <div className="mt-14 border-b border-stone-400" />
                  <p className="mt-1 font-medium">{printTarget.pic_name_snapshot}</p>
                </div>
                <div>
                  <p className="font-semibold">Diterima Oleh (Outlet)</p>
                  <div className="mt-14 border-b border-stone-400" />
                  <p className="mt-1 text-stone-600">
                    {printTarget.received_by_name || 'Nama, Tanda Tangan & Jam Terima'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Mark Delivered Modal */}
      <Modal
        open={Boolean(deliverTarget)}
        onClose={() => setDeliverTarget(null)}
        title={`Konfirmasi Diterima — ${deliverTarget?.shipment_no ?? ''}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleMarkDelivered} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-stone-700">Nama Penerima di Outlet *</label>
            <input
              type="text"
              required
              minLength={2}
              value={receiverName}
              onChange={(e) => setReceiverName(e.target.value)}
              placeholder="Nama staf outlet yang menerima barang"
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDeliverTarget(null)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={actionBusy}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
            >
              Simpan Status Delivered
            </button>
          </div>
        </form>
      </Modal>

      {/* Cancel Shipment Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Batalkan ${cancelTarget?.shipment_no ?? ''}`}
        subtitle={
          cancelTarget?.status === 'dispatched'
            ? 'SJ sudah di-dispatch: pembatalan akan membuat movement retur pembalik tanpa menghapus ledger lama.'
            : 'Draft akan dibatalkan dan histori tetap tersimpan.'
        }
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCancelShipment} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-stone-700">Alasan Pembatalan * (min 5 karakter)</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] p-3 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCancelTarget(null)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Tutup
            </button>
            <button
              type="submit"
              disabled={actionBusy || cancelReason.trim().length < 5}
              className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              Konfirmasi Batalkan SJ
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

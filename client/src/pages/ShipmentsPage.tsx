import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronRight,
  Clock,
  Download,
  Eye,
  Pencil,
  Plus,
  Printer,
  Send,
  Truck,
  XCircle,
} from 'lucide-react';
import type {
  CourierSender,
  OrderWithProgress,
  Outlet,
  PaginatedResponse,
  Shipment,
  ShipmentStatus,
  UserDirectoryItem,
} from '@shared/types.ts';
import { formatJakartaDate, formatJakartaDateTime, getJakartaDateParts } from '@shared/utils.ts';
import {
  apiRequest,
  ApiError,
  downloadShipmentPdf,
  generateIdempotencyKey,
} from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  PaginationBar,
  SearchableSelect,
  SearchInput,
  ShipmentStatusBadge,
  SingleSelect,
  useToast,
} from '../components/UiPrimitives.tsx';

export function ShipmentsPage() {
  const { user, settings, can } = useAuth();
  const { pushToast, confirmAction } = useToast();
  const isMaster = can('master:edit_any_data');

  const [shipments, setShipments] = useState<PaginatedResponse<Shipment> | null>(null);
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [eligibleOrders, setEligibleOrders] = useState<OrderWithProgress[]>([]);
  const [usersDir, setUsersDir] = useState<UserDirectoryItem[]>([]);
  const [couriers, setCouriers] = useState<CourierSender[]>([]);

  const [search, setSearch] = useState('');
  const [sjTab, setSjTab] = useState<'active' | 'archive'>('active');
  const [archiveSubTab, setArchiveSubTab] = useState<'delivered' | 'cancelled' | 'all'>('delivered');
  const [statusFilter, setStatusFilter] = useState<ShipmentStatus | ''>('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(true);

  // Modals
  const [createOpen, setCreateOpen] = useState(false);
  const [printTarget, setPrintTarget] = useState<Shipment | null>(null);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const [deliverTarget, setDeliverTarget] = useState<Shipment | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Shipment | null>(null);

  // Master Edit SJ modal
  const [editTarget, setEditTarget] = useState<Shipment | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editPic, setEditPic] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editReceiver, setEditReceiver] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  // Edit Draft SJ modal (for Admin / Supervisor / Master)
  const [draftTarget, setDraftTarget] = useState<Shipment | null>(null);
  const [draftDate, setDraftDate] = useState('');
  const [draftPic, setDraftPic] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [draftQtyMap, setDraftQtyMap] = useState<Record<string, string>>({});
  const [draftError, setDraftError] = useState<string | null>(null);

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
      const effectiveView =
        sjTab === 'active'
          ? 'active'
          : archiveSubTab === 'delivered'
            ? 'archived_delivered'
            : archiveSubTab === 'cancelled'
              ? 'archived_cancelled'
              : 'archived';
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        view: effectiveView,
        ...(search ? { search } : {}),
        ...(sjTab === 'active' && statusFilter ? { status: statusFilter } : {}),
        ...(createdByFilter ? { createdBy: createdByFilter } : {}),
      });
      const [sRes, oRes, otRes, cRes] = await Promise.all([
        apiRequest<PaginatedResponse<Shipment>>(`/api/shipments?${qs}`),
        apiRequest<PaginatedResponse<OrderWithProgress>>('/api/orders?pageSize=100'),
        apiRequest<PaginatedResponse<Outlet>>('/api/outlets?pageSize=100'),
        apiRequest<{ data: CourierSender[] }>('/api/couriers').catch(() => ({ data: [] })),
      ]);
      setShipments(sRes);
      setOutlets(otRes.data);
      setCouriers(cRes.data);
      setEligibleOrders(
        oRes.data.filter((o) => !o.cancelled_at && o.total_remaining_ship > 0)
      );
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, sjTab, archiveSubTab, search, statusFilter, createdByFilter]);

  useEffect(() => {
    apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory')
      .then((r) => setUsersDir(r.data))
      .catch(() => { });
  }, []);

  useEffect(() => {
    void loadShipments();
  }, [loadShipments]);

  useRealtimeData(['shipments', 'orders', 'production', 'inventory', 'couriers'], () => {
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

  const handleDownloadSjPdf = async (sj: Shipment) => {
    if (downloadingPdfId) return;
    setDownloadingPdfId(sj.id);
    try {
      await downloadShipmentPdf(sj.id, sj.shipment_no);
      pushToast({
        type: 'success',
        title: `PDF ${sj.shipment_no} berhasil diunduh`,
        description: 'Surat Jalan resmi siap cetak / dibagikan ke tim pengiriman.',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengunduh PDF Surat Jalan',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan sistem',
      });
    } finally {
      setDownloadingPdfId(null);
    }
  };

  const handleDispatchDraft = async (sj: Shipment) => {
    if (actionBusy) return;
    const ok = await confirmAction({
      title: `Dispatch Surat Jalan ${sj.shipment_no}?`,
      description:
        'Stok Gudang Pusat akan langsung dipotong dan masuk status In-Transit (Dalam Perjalanan) menuju cabang.',
      confirmLabel: 'Ya, Dispatch Sekarang',
      cancelLabel: 'Batal',
      variant: 'primary',
    });
    if (!ok) return;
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
              setPicName(couriers[0]?.name ?? user?.full_name ?? '');
              setCreateOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C9921A] px-4 py-2.5 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
          >
            <Plus className="h-4 w-4" /> Buat Surat Jalan
          </button>
        )}
      </div>

      {/* Cascading / Dependent Single-Select Dropdown Bar (Kategori -> Status Dependent -> Penginput -> Search) */}
      <div className="no-print space-y-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Level 1: Grup / Kategori Surat Jalan */}
            <SingleSelect
              ariaLabel="Pilih grup surat jalan"
              prefixLabel="Kategori"
              className="min-w-[215px]"
              value={sjTab}
              onChange={(val) => {
                const next = val === 'archive' ? 'archive' : 'active';
                setSjTab(next);
                setStatusFilter('');
                if (next === 'archive') {
                  setArchiveSubTab('delivered');
                }
                setPage(1);
              }}
              options={[
                {
                  value: 'active',
                  label: 'SJ Aktif (Operasional)',
                  sublabel: 'Draft & In-Transit menuju cabang',
                  dotColor: 'amber',
                },
                {
                  value: 'archive',
                  label: 'Arsip Surat Jalan',
                  sublabel: 'Diterima (Delivered) & Dibatalkan (Cancel)',
                  dotColor: 'slate',
                },
              ]}
            />

            <ChevronRight className="hidden h-4 w-4 text-zinc-400 sm:block" />

            {/* Level 2: Dependent Sub-Filter (Otomatis berubah mengikuti Level 1!) */}
            {sjTab === 'active' ? (
              <SingleSelect
                ariaLabel="Pilih status SJ aktif"
                prefixLabel="Status"
                className="min-w-[230px]"
                value={statusFilter}
                onChange={(val) => {
                  setStatusFilter(val as ShipmentStatus | '');
                  setPage(1);
                }}
                options={[
                  { value: '', label: 'Semua SJ Aktif (Draft & In-Transit)', dotColor: 'gold' },
                  { value: 'draft', label: 'Draft (Belum Dispatch)', dotColor: 'slate' },
                  { value: 'dispatched', label: 'In-Transit (Dalam Perjalanan)', dotColor: 'amber' },
                ]}
              />
            ) : (
              <SingleSelect
                ariaLabel="Pilih jenis arsip surat jalan"
                prefixLabel="Arsip"
                className="min-w-[235px]"
                value={archiveSubTab}
                onChange={(val) => {
                  setArchiveSubTab(val as 'delivered' | 'cancelled' | 'all');
                  setPage(1);
                }}
                options={[
                  {
                    value: 'delivered',
                    label: 'Arsip Diterima (Delivered)',
                    sublabel: 'Sudah dikonfirmasi ACC GRN cabang',
                    dotColor: 'emerald',
                  },
                  {
                    value: 'cancelled',
                    label: 'Arsip Dibatalkan (Cancel)',
                    sublabel: 'SJ dibatalkan beserta histori audit',
                    dotColor: 'rose',
                  },
                  {
                    value: 'all',
                    label: 'Semua Arsip (Diterima & Batal)',
                    sublabel: 'Gabungan seluruh arsip surat jalan',
                    dotColor: 'slate',
                  },
                ]}
              />
            )}
          </div>

          <span className="rounded-full border border-[#E8E4DA] bg-[#FAF9F5] px-3 py-1 text-[11px] font-medium text-zinc-500">
            {sjTab === 'active'
              ? 'SJ Delivered & Batal otomatis dipindah ke Arsip.'
              : archiveSubTab === 'delivered'
                ? 'Arsip SJ yang sudah ACC diterima cabang.'
                : archiveSubTab === 'cancelled'
                  ? 'Arsip SJ yang dibatalkan (audit terjaga).'
                  : 'Seluruh arsip SJ selesai & dibatalkan.'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-[#F1EEE7] pt-3">
          <SearchInput
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            placeholder="Cari no SJ, no PO, outlet, atau penginput..."
            resultCount={shipments?.total}
            className="min-w-[240px] flex-1"
          />
          <SingleSelect
            ariaLabel="Filter penginput SJ"
            prefixLabel="Penginput"
            className="min-w-[215px]"
            value={createdByFilter}
            onChange={(val) => {
              setCreatedByFilter(val);
              setPage(1);
            }}
            options={[
              { value: '', label: 'Semua Penginput' },
              ...usersDir.map((u) => ({ value: u.user_id, label: u.full_name })),
            ]}
          />
        </div>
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
                        <button
                          type="button"
                          onClick={() => setPrintTarget(sj)}
                          className="text-left group"
                          title="Klik untuk buka Preview Surat Jalan"
                        >
                          <p className="font-mono text-xs font-extrabold text-[#141619] underline-offset-2 group-hover:text-[#A6740A] group-hover:underline">
                            {sj.shipment_no}
                          </p>
                          <p className="text-[11px] text-stone-400">{formatJakartaDate(sj.shipment_date)}</p>
                        </button>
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
                          entityTable="shipments"
                          entityId={sj.id}
                          entityLabel={sj.shipment_no}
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
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E5E0D5] bg-white px-2.5 py-1.5 text-xs font-bold text-[#141619] transition hover:border-[#E8B229] hover:bg-[#FDF8E8] hover:text-[#9A6B08]"
                            title="Buka Preview, Download PDF & Cetak Surat Jalan"
                          >
                            <Eye className="h-3.5 w-3.5 text-[#C48B11]" /> Preview
                          </button>
                          <button
                            type="button"
                            disabled={downloadingPdfId === sj.id}
                            onClick={() => void handleDownloadSjPdf(sj)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E5E0D5] bg-[#FAF9F5] p-1.5 text-[#141619] transition hover:border-[#E8B229] hover:bg-[#FDF8E8] hover:text-[#9A6B08] disabled:opacity-50"
                            title="Download langsung PDF Surat Jalan"
                            aria-label={`Download PDF ${sj.shipment_no}`}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          {sj.status === 'draft' && can('shipments:write') && (
                            <button
                              type="button"
                              onClick={() => {
                                setDraftTarget(sj);
                                setDraftDate(sj.shipment_date);
                                setDraftPic(sj.pic_name_snapshot);
                                setDraftNotes(sj.additional_notes ?? '');
                                const map: Record<string, string> = {};
                                for (const it of sj.items) {
                                  map[it.order_item_id] = String(it.qty);
                                }
                                setDraftQtyMap(map);
                                setDraftError(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100"
                              title="Edit item/catatan Draft SJ atau lanjut dispatch"
                            >
                              <Pencil className="h-3 w-3" /> Edit Draft
                            </button>
                          )}
                          {isMaster && sj.status !== 'cancelled' && sj.status !== 'draft' && (
                            <button
                              type="button"
                              onClick={() => openMasterEdit(sj)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-200"
                              title="Edit Surat Jalan"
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
                <option value="">Pilih Outlet</option>
                {outlets.map((o) => {
                  const count = eligibleOrders.filter((ord) => ord.outlet_id === o.id).length;
                  return (
                    <option key={o.id} value={o.id}>
                      {o.code} - {o.name} ({count} PO siap)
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
              <label className="mb-1 block text-xs font-bold text-stone-700">PIC Pengirim *</label>
              <SearchableSelect
                value={picName}
                onChange={setPicName}
                placeholder="Pilih nama pengirim dari Pengaturan..."
                options={[
                  ...couriers.map((c) => ({
                    value: c.name,
                    label: c.name,
                    sublabel: [c.vehicle, c.phone].filter(Boolean).join(' · ') || 'Pengirim Aktif',
                  })),
                  ...(picName && !couriers.some((c) => c.name === picName)
                    ? [{ value: picName, label: picName, sublabel: 'Nama terpilih' }]
                    : []),
                ]}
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
        title={`Edit Master: ${editTarget?.shipment_no ?? ''}`}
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
              <label className="mb-1 block text-xs font-bold text-stone-700">PIC Pengirim</label>
              <SearchableSelect
                value={editPic}
                onChange={setEditPic}
                placeholder="Pilih nama pengirim..."
                options={[
                  ...couriers.map((c) => ({
                    value: c.name,
                    label: c.name,
                    sublabel: [c.vehicle, c.phone].filter(Boolean).join(' · ') || 'Pengirim Aktif',
                  })),
                  ...(editPic && !couriers.some((c) => c.name === editPic)
                    ? [{ value: editPic, label: editPic, sublabel: 'Tercatat sebelumnya' }]
                    : []),
                ]}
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
              disabled={actionBusy}
              className="rounded-xl bg-slate-900 px-5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Simpan Perubahan
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Draft SJ Modal (Edit items, save draft, dispatch immediately, or cancel) */}
      <Modal
        open={Boolean(draftTarget)}
        onClose={() => setDraftTarget(null)}
        title={`Edit Draft Surat Jalan: ${draftTarget?.shipment_no ?? ''}`}
        subtitle={
          draftTarget
            ? `Tujuan: [${draftTarget.outlet_code}] ${draftTarget.outlet_name}. Ubah qty, simpan draft, atau lanjut Dispatch langsung.`
            : undefined
        }
        maxWidth="max-w-2xl"
      >
        {draftTarget && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold text-slate-700">Tanggal Kirim *</label>
                <input
                  type="date"
                  value={draftDate}
                  onChange={(e) => setDraftDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">PIC Pengirim *</label>
                <SearchableSelect
                  value={draftPic}
                  onChange={setDraftPic}
                  placeholder="Pilih nama pengirim..."
                  options={[
                    ...couriers.map((c) => ({
                      value: c.name,
                      label: c.name,
                      sublabel: [c.vehicle, c.phone].filter(Boolean).join(' · ') || 'Pengirim Aktif',
                    })),
                    ...(draftPic && !couriers.some((c) => c.name === draftPic)
                      ? [{ value: draftPic, label: draftPic, sublabel: 'Tercatat sebelumnya' }]
                      : []),
                  ]}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700">Catatan Pengiriman (Opsional)</label>
              <input
                type="text"
                value={draftNotes}
                onChange={(e) => setDraftNotes(e.target.value)}
                placeholder="Kosongkan jika tidak ada catatan khusus"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-700">Item &amp; Qty Kirim (Draft)</p>
              {draftTarget.items.map((it) => (
                <div
                  key={it.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900">{it.product_name}</p>
                    <p className="font-mono text-[10px] text-slate-500">PO: {it.order_no}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={draftQtyMap[it.order_item_id] ?? String(it.qty)}
                      onChange={(e) =>
                        setDraftQtyMap((prev) => ({ ...prev, [it.order_item_id]: e.target.value }))
                      }
                      className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono font-bold"
                    />
                    <span className="text-slate-500">{it.unit_snapshot}</span>
                  </div>
                </div>
              ))}
            </div>

            {draftError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800">
                {draftError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={() => {
                  const t = draftTarget;
                  setDraftTarget(null);
                  setCancelTarget(t);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
              >
                <XCircle className="h-3.5 w-3.5" /> Batalkan Draft
              </button>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={async () => {
                    setDraftError(null);
                    const nextItems = draftTarget.items
                      .map((it) => ({
                        order_id: it.order_id,
                        order_item_id: it.order_item_id,
                        product_id: it.product_id,
                        qty: Number(draftQtyMap[it.order_item_id] ?? it.qty) || 0,
                      }))
                      .filter((x) => x.qty > 0);
                    if (nextItems.length === 0) {
                      setDraftError('Minimal 1 item harus memiliki qty > 0.');
                      return;
                    }
                    setActionBusy(true);
                    try {
                      await apiRequest(`/api/shipments/${draftTarget.id}/draft`, {
                        method: 'PATCH',
                        body: {
                          shipment_date: draftDate,
                          pic_name_snapshot: draftPic.trim(),
                          additional_notes: draftNotes.trim() || null,
                          dispatch_immediately: false,
                          items: nextItems,
                        },
                      });
                      pushToast({ type: 'success', title: `Draft ${draftTarget.shipment_no} disimpan` });
                      setDraftTarget(null);
                      void loadShipments();
                    } catch (err) {
                      setDraftError(err instanceof ApiError ? err.message : 'Gagal menyimpan draft');
                    } finally {
                      setActionBusy(false);
                    }
                  }}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Simpan Draft
                </button>
                {can('shipments:dispatch') && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={async () => {
                      setDraftError(null);
                      const nextItems = draftTarget.items
                        .map((it) => ({
                          order_id: it.order_id,
                          order_item_id: it.order_item_id,
                          product_id: it.product_id,
                          qty: Number(draftQtyMap[it.order_item_id] ?? it.qty) || 0,
                        }))
                        .filter((x) => x.qty > 0);
                      if (nextItems.length === 0) {
                        setDraftError('Minimal 1 item harus memiliki qty > 0.');
                        return;
                      }
                      setActionBusy(true);
                      try {
                        await apiRequest(`/api/shipments/${draftTarget.id}/draft`, {
                          method: 'PATCH',
                          body: {
                            shipment_date: draftDate,
                            pic_name_snapshot: draftPic.trim(),
                            additional_notes: draftNotes.trim() || null,
                            dispatch_immediately: true,
                            items: nextItems,
                          },
                        });
                        pushToast({
                          type: 'success',
                          title: `${draftTarget.shipment_no} berhasil di-Dispatch`,
                          description: 'Stok Gudang Pusat terpotong & masuk Stok In-Transit.',
                        });
                        setDraftTarget(null);
                        void loadShipments();
                      } catch (err) {
                        setDraftError(err instanceof ApiError ? err.message : 'Gagal dispatch SJ');
                      } finally {
                        setActionBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" /> Lanjut Dispatch SJ
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Executive A4 Preview, Download PDF & Print Modal */}
      <Modal
        open={Boolean(printTarget)}
        onClose={() => setPrintTarget(null)}
        title={`Preview Surat Jalan: ${printTarget?.shipment_no ?? ''}`}
        subtitle="Klik di luar dokumen atau tekan Esc untuk menutup · Tersedia Download PDF langsung & Cetak A4."
        maxWidth="max-w-3xl"
      >
        {printTarget && (
          <div className="space-y-4">
            {/* Clean Action Toolbar */}
            <div className="no-print flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#E8E4DA] bg-[#FAF9F5] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <ShipmentStatusBadge status={printTarget.status} />
                <span className="text-xs font-medium text-zinc-500">
                  {printTarget.items.length} item ·{' '}
                  <strong className="font-mono text-[#141619]">
                    {printTarget.items.reduce((s, i) => s + i.qty, 0)}
                  </strong>{' '}
                  unit
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={downloadingPdfId === printTarget.id}
                  onClick={() => void handleDownloadSjPdf(printTarget)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#C9921A] px-4 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
                >
                  <Download className="h-4 w-4" />
                  {downloadingPdfId === printTarget.id ? 'Menyusun PDF...' : 'Download PDF'}
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#141619] px-4 py-2 text-xs font-bold text-[#F4C954] shadow-xs transition hover:bg-[#23262C]"
                >
                  <Printer className="h-4 w-4" /> Cetak A4
                </button>
              </div>
            </div>

            {/* Executive JCF Obsidian & Gold Surat Jalan Document Sheet */}
            <div className="print-sheet space-y-5 rounded-2xl border border-[#E6E2D8] bg-white p-6 text-[#141619] shadow-xs sm:p-7">
              {/* Obsidian & Gold Masthead with Official JCF Logo */}
              <div className="relative overflow-hidden rounded-xl border border-[#2A211A] bg-[#1A1613] px-5 py-4 text-[#FAF7F2]">
                <div className="absolute inset-x-0 top-0 h-1 bg-[#C9921A]" />
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <img
                      src="/jcf-logo.png"
                      alt="Jakarta Cheese Factory"
                      className="h-12 w-12 shrink-0 rounded-xl border border-[#E8B229]/50 bg-[#141414] object-cover"
                    />
                    <div>
                      <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-[#F4C954]">
                        {settings?.company_name || 'Jakarta Cheese Factory'}
                      </p>
                      <h2 className="mt-0.5 text-xl font-extrabold tracking-tight text-white">
                        SURAT JALAN
                      </h2>
                      <p className="text-[11px] text-zinc-400">
                        Dokumen Resmi Pengiriman &amp; Serah Terima Barang (Delivery Note)
                      </p>
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#E8B229]/45 bg-black/35 px-4 py-2.5 text-right">
                    <p className="text-[9px] font-extrabold uppercase tracking-wider text-[#F4C954]">
                      Nomor Surat Jalan
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-extrabold text-white">
                      {printTarget.shipment_no}
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-300">
                      Tanggal: {formatJakartaDate(printTarget.shipment_date)}
                    </p>
                  </div>
                </div>
              </div>

              {/* 2 Rounded Info Cards */}
              <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2">
                <div className="rounded-xl border border-[#E8E4DA] border-l-[3.5px] border-l-[#E6AE24] bg-[#FAF9F5] p-4">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                    Tujuan Pengiriman / Outlet
                  </p>
                  <p className="mt-1.5 text-sm font-extrabold text-[#141619]">
                    [{printTarget.outlet_code}] {printTarget.outlet_name}
                  </p>
                  <p className="mt-1 leading-relaxed text-zinc-600">
                    {printTarget.outlet_address || 'Alamat cabang terdaftar di sistem CheeseOps'}
                  </p>
                  {printTarget.outlet_contact_name && (
                    <p className="mt-1.5 font-semibold text-zinc-500">
                      PIC Outlet: {printTarget.outlet_contact_name}
                      {printTarget.outlet_phone ? ` · ${printTarget.outlet_phone}` : ''}
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-[#E8E4DA] border-l-[3.5px] border-l-[#141619] bg-[#FAF9F5] p-4">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                    Referensi Dokumen &amp; Logistik
                  </p>
                  <div className="mt-1.5 space-y-1.5">
                    <div>
                      <span className="text-[10px] font-bold uppercase text-zinc-400">Nomor PO Terkait</span>
                      <p className="font-mono text-xs font-bold text-[#141619]">
                        {printTarget.order_nos.join(', ')}
                      </p>
                    </div>
                    <p className="text-zinc-700">
                      <strong className="text-[#141619]">PIC Pengirim:</strong> {printTarget.pic_name_snapshot}
                    </p>
                    <p className="text-zinc-600">
                      <strong className="text-[#141619]">Waktu:</strong>{' '}
                      {printTarget.delivered_at
                        ? `Diterima ${formatJakartaDateTime(printTarget.delivered_at)}`
                        : printTarget.dispatched_at
                          ? `Dispatch ${formatJakartaDateTime(printTarget.dispatched_at)}`
                          : `Dibuat ${formatJakartaDateTime(printTarget.created_at)}`}
                    </p>
                  </div>
                </div>
              </div>

              {/* Clean Item Table */}
              <div>
                <div className="mb-2 flex items-center justify-between border-b border-[#E8E4DA] pb-1.5">
                  <p className="text-xs font-extrabold uppercase tracking-wider text-[#141619]">
                    Rincian Barang Yang Dikirim
                  </p>
                  <span className="rounded-full border border-[#EDD388] bg-[#FDF8E8] px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#9A6B08]">
                    {printTarget.items.length} baris
                  </span>
                </div>
                <div className="overflow-hidden rounded-xl border border-[#E6E2D8]">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b-2 border-[#E6AE24] bg-[#1B1D22] text-[10px] font-bold uppercase tracking-wider text-white">
                        <th className="w-10 px-3 py-2.5 text-center text-[#F4C954]">No</th>
                        <th className="px-3 py-2.5 text-left">Nomor PO</th>
                        <th className="px-3 py-2.5 text-left">Nama Produk Kue</th>
                        <th className="px-3 py-2.5 text-right text-[#F4C954]">Qty Kirim</th>
                        <th className="px-3 py-2.5 text-center">Satuan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFECE4]">
                      {printTarget.items.map((item, i) => (
                        <tr key={item.id} className={i % 2 === 1 ? 'bg-[#FAF9F5]' : 'bg-white'}>
                          <td className="px-3 py-2.5 text-center font-mono text-zinc-500">{i + 1}</td>
                          <td className="px-3 py-2.5 font-mono text-[11px] font-semibold text-zinc-700">
                            {item.order_no}
                          </td>
                          <td className="px-3 py-2.5 font-bold text-[#141619]">{item.product_name}</td>
                          <td className="px-3 py-2.5 text-right font-mono font-extrabold text-[#141619] tabular-nums">
                            {item.qty}
                          </td>
                          <td className="px-3 py-2.5 text-center text-zinc-600">{item.unit_snapshot}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-[#E6AE24] bg-[#FDF8E8] font-extrabold text-[#111214]">
                        <td colSpan={3} className="px-3 py-2.5 text-right text-[11px] uppercase tracking-wider">
                          Total Qty Dikirim
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-sm tabular-nums">
                          {printTarget.items.reduce((s, i) => s + i.qty, 0)}
                        </td>
                        <td className="px-3 py-2.5 text-center text-[11px] text-[#A6740A]">Unit</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {printTarget.additional_notes && (
                <div className="rounded-xl border border-[#E8E4DA] bg-[#FAF9F5] px-4 py-3 text-xs">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                    Catatan Pengiriman
                  </p>
                  <p className="mt-1 text-zinc-700">{printTarget.additional_notes}</p>
                </div>
              )}

              {/* 3-Column Signature & Handover Box */}
              <div className="rounded-xl border border-[#E8E4DA] bg-[#FAF9F5] p-4">
                <p className="border-b border-[#E8E4DA] pb-2 text-[10px] font-extrabold uppercase tracking-wider text-[#A6740A]">
                  Tanda Tangan &amp; Serah Terima Barang
                </p>
                <div className="mt-4 grid grid-cols-3 gap-5 text-center text-xs">
                  <div>
                    <p className="font-bold text-zinc-500">Disiapkan Oleh (Gudang)</p>
                    <div className="mx-auto mt-12 w-32 border-b border-dashed border-zinc-400" />
                    <p className="mt-1.5 font-extrabold text-[#141619]">
                      {printTarget.created_by_name || 'Tim Gudang Pusat'}
                    </p>
                    <p className="text-[10px] text-zinc-500">Nama &amp; Tanda Tangan</p>
                  </div>
                  <div>
                    <p className="font-bold text-zinc-500">Pengirim / Kurir (PIC)</p>
                    <div className="mx-auto mt-12 w-32 border-b border-dashed border-zinc-400" />
                    <p className="mt-1.5 font-extrabold text-[#141619]">{printTarget.pic_name_snapshot}</p>
                    <p className="text-[10px] text-zinc-500">PIC Pengiriman Pusat</p>
                  </div>
                  <div>
                    <p className="font-bold text-zinc-500">Diterima Oleh (Outlet)</p>
                    <div className="mx-auto mt-12 w-32 border-b border-dashed border-zinc-400" />
                    <p className="mt-1.5 font-extrabold text-[#141619]">
                      {printTarget.received_by_name || '( ........................ )'}
                    </p>
                    <p className="text-[10px] text-zinc-500">
                      {printTarget.delivered_at
                        ? formatJakartaDateTime(printTarget.delivered_at)
                        : 'Nama, TTD & Jam Terima'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Clean Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E6AE24] pt-2.5 text-[10px] text-zinc-500">
                <div className="flex items-center gap-2">
                  <img
                    src="/daysheet-logo.png"
                    alt="DaySheet.id"
                    className="h-4 w-4 rounded-full border border-[#E8E4DA] bg-white object-contain"
                  />
                  <span>
                    {settings?.company_name || 'Jakarta Cheese Factory'} · Copyright by{' '}
                    <strong className="font-extrabold text-teal-700">DaySheet.id</strong>
                  </span>
                </div>
                <span className="rounded-full bg-[#111214] px-2.5 py-0.5 font-mono text-[9px] font-bold text-[#F4C954]">
                  Dokumen Resmi Surat Jalan
                </span>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Mark Delivered Modal */}
      <Modal
        open={Boolean(deliverTarget)}
        onClose={() => setDeliverTarget(null)}
        title={`Konfirmasi Diterima: ${deliverTarget?.shipment_no ?? ''}`}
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

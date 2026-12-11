import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Pencil, Plus, Search } from 'lucide-react';
import type { Outlet, PaginatedResponse } from '@shared/types.ts';
import { apiRequest, ApiError } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  AuthorBadge,
  EmptyState,
  Modal,
  PaginationBar,
  useToast,
} from '../components/UiPrimitives.tsx';

export function OutletsPage() {
  const { can } = useAuth();
  const { pushToast } = useToast();

  const [outlets, setOutlets] = useState<PaginatedResponse<Outlet> | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Outlet | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [area, setArea] = useState('');
  const [notes, setNotes] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    const qs = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      ...(search ? { search } : {}),
    });
    const res = await apiRequest<PaginatedResponse<Outlet>>(`/api/outlets?${qs}`);
    setOutlets(res);
  }, [page, pageSize, search]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtimeData(['outlets'], () => {
    void load();
  });

  const openCreate = () => {
    setEditTarget(null);
    setCode('');
    setName('');
    setContactName('');
    setPhone('');
    setAddress('');
    setArea('');
    setNotes('');
    setIsActive(true);
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (o: Outlet) => {
    setEditTarget(o);
    setCode(o.code);
    setName(o.name);
    setContactName(o.contact_name ?? '');
    setPhone(o.phone ?? '');
    setAddress(o.address ?? '');
    setArea(o.area ?? '');
    setNotes(o.notes ?? '');
    setIsActive(o.is_active);
    setError(null);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      if (editTarget) {
        await apiRequest(`/api/outlets/${editTarget.id}`, {
          method: 'PATCH',
          body: {
            name,
            contact_name: contactName || null,
            phone: phone || null,
            address: address || null,
            area: area || null,
            notes: notes || null,
            is_active: isActive,
          },
        });
        pushToast({ type: 'success', title: `Outlet ${editTarget.code} diperbarui` });
      } else {
        const created = await apiRequest<Outlet>('/api/outlets', {
          method: 'POST',
          body: {
            code: code.toUpperCase(),
            name,
            contact_name: contactName || null,
            phone: phone || null,
            address: address || null,
            area: area || null,
            notes: notes || null,
            is_active: isActive,
          },
        });
        pushToast({ type: 'success', title: `Outlet ${created.code} berhasil dibuat` });
      }
      setModalOpen(false);
      void load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menyimpan outlet');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
            Data Pemesan / Outlet
          </h1>
          <p className="mt-1 text-sm text-stone-500">
            Kode outlet bersifat unik & permanen · Tersinkron realtime antar akun.
          </p>
        </div>
        {can('outlets:write') && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-bold text-amber-50 hover:bg-stone-800"
          >
            <Plus className="h-4 w-4" /> Tambah Outlet
          </button>
        )}
      </div>

      {!can('outlets:read_contact') && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <Lock className="h-4 w-4 shrink-0" />
          <span>Data kontak & alamat outlet disembunyikan sesuai kebijakan akses minimum untuk role Anda.</span>
        </div>
      )}

      <div className="rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Cari kode, nama outlet, atau area..."
            className="w-full rounded-xl border border-[#E2DACB] bg-[#FAF8F4] py-2 pl-9 pr-3 text-sm outline-none focus:border-amber-500 focus:bg-white"
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
        {!outlets || outlets.data.length === 0 ? (
          <EmptyState title="Belum ada data outlet" description="Tambahkan outlet cabang untuk mulai mencatat PO." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-[11px] font-bold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-4 py-3">Kode</th>
                    <th className="px-4 py-3">Nama Cabang</th>
                    <th className="px-4 py-3">Area</th>
                    <th className="px-4 py-3">Kontak & Alamat</th>
                    <th className="px-4 py-3">Diinput Oleh</th>
                    <th className="px-4 py-3">Status</th>
                    {can('outlets:write') && <th className="px-4 py-3 text-right">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3EFE6]">
                  {outlets.data.map((o) => (
                    <tr key={o.id} className="hover:bg-amber-50/20">
                      <td className="px-4 py-3.5 font-mono font-bold text-amber-800">{o.code}</td>
                      <td className="px-4 py-3.5 font-semibold text-stone-900">{o.name}</td>
                      <td className="px-4 py-3.5 text-xs text-stone-600">{o.area || '—'}</td>
                      <td className="px-4 py-3.5 text-xs text-stone-600">
                        {can('outlets:read_contact') ? (
                          <>
                            <div className="font-medium text-stone-800">
                              {o.contact_name || '—'} {o.phone ? `· ${o.phone}` : ''}
                            </div>
                            <div className="text-[11px] text-stone-500">{o.address || '—'}</div>
                          </>
                        ) : (
                          <span className="italic text-stone-400">Terbatas (role)</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <AuthorBadge name={o.created_by_name} role={o.created_by_role} />
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${
                            o.is_active
                              ? 'bg-emerald-50 text-emerald-800'
                              : 'bg-stone-100 text-stone-500'
                          }`}
                        >
                          {o.is_active ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </td>
                      {can('outlets:write') && (
                        <td className="px-4 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => openEdit(o)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2DACB] px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                          >
                            <Pencil className="h-3.5 w-3.5" /> Edit
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={outlets.page}
              totalPages={outlets.totalPages}
              total={outlets.total}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </>
        )}
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editTarget ? `Edit Outlet ${editTarget.code}` : 'Tambah Outlet Baru'}
        subtitle="Kode outlet tidak dapat diubah atau dipakai ulang setelah tersimpan."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-bold text-stone-700">Kode Outlet *</label>
              <input
                type="text"
                required
                disabled={Boolean(editTarget)}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="Contoh: CNDT"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm uppercase disabled:bg-stone-100"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Nama Cabang *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Nama Kontak / PIC</label>
              <input
                type="text"
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Telepon</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Area / Wilayah</label>
              <input
                type="text"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div className="flex items-end">
              <label className="flex items-center gap-2 text-xs font-semibold text-stone-700">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 rounded accent-amber-600"
                />
                Outlet Aktif (bisa membuat PO baru)
              </label>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700">Alamat Lengkap</label>
            <textarea
              rows={2}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] p-2.5 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700">Catatan Internal</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#EFEAE0] pt-4">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-stone-900 px-5 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800"
            >
              {submitting ? 'Menyimpan...' : 'Simpan Outlet'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

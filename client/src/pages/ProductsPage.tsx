import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, Package, Pencil, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import type { PaginatedResponse, Product, ProductCategory } from '@shared/types.ts';
import { apiRequest, ApiError } from '../lib/api.ts';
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

export function ProductsPage() {
  const { can, settings } = useAuth();
  const { pushToast } = useToast();

  const [products, setProducts] = useState<PaginatedResponse<Product> | null>(null);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Product | null>(null);
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [baseUnit, setBaseUnit] = useState('Pcs');
  const [minStock, setMinStock] = useState('15');
  const [branchMinStock, setBranchMinStock] = useState('5');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [isActive, setIsActive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    const qs = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      ...(search ? { search } : {}),
      ...(categoryFilter ? { categoryId: categoryFilter } : {}),
    });
    const [pRes, cRes] = await Promise.all([
      apiRequest<PaginatedResponse<Product>>(`/api/products?${qs}`),
      apiRequest<{ data: ProductCategory[] }>('/api/categories'),
    ]);
    setProducts(pRes);
    setCategories(cRes.data);
  }, [page, pageSize, search, categoryFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtimeData(['products'], () => {
    void load();
  });

  const openCreate = () => {
    setEditTarget(null);
    setSku('');
    setName('');
    setCategoryId(categories[0]?.id ?? '');
    setBaseUnit('Pcs');
    setMinStock('15');
    setBranchMinStock('5');
    setImageUrl(null);
    setIsActive(true);
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (p: Product) => {
    setEditTarget(p);
    setSku(p.sku ?? '');
    setName(p.name);
    setCategoryId(p.category_id ?? '');
    setBaseUnit(p.base_unit);
    setMinStock(String(p.minimum_stock));
    setBranchMinStock(String(p.branch_minimum_stock ?? Math.max(Math.ceil(p.minimum_stock / 4), 5)));
    setImageUrl(p.image_url ?? null);
    setIsActive(p.is_active);
    setError(null);
    setModalOpen(true);
  };

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('File gambar harus berupa PNG, JPG, atau WebP.');
      return;
    }
    if (file.size > 300 * 1024) {
      setError('Ukuran gambar maksimal 300 KB agar penyimpanan tetap cepat.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageUrl(reader.result);
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const payload = {
        sku: sku.trim() || null,
        name: name.trim(),
        category_id: categoryId || null,
        base_unit: baseUnit.trim() || 'Pcs',
        minimum_stock: Number(minStock) || 0,
        branch_minimum_stock: Number(branchMinStock) || 0,
        image_url: imageUrl,
        is_active: isActive,
      };
      if (editTarget) {
        await apiRequest(`/api/products/${editTarget.id}`, { method: 'PATCH', body: payload });
        pushToast({ type: 'success', title: `Produk ${payload.name} diperbarui` });
      } else {
        await apiRequest('/api/products', { method: 'POST', body: payload });
        pushToast({ type: 'success', title: `Produk ${payload.name} berhasil ditambahkan` });
      }
      setModalOpen(false);
      void load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal menyimpan produk');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
            Master Produk Kue
          </h1>
          <p className="mt-1 text-sm text-stone-500">
            Produk yang pernah digunakan transaksi tidak dihapus permanen · Tersinkron realtime antar akun.
          </p>
        </div>
        {can('products:write') && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-lg bg-[#C9921A] px-4 py-2.5 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
          >
            <Plus className="h-4 w-4" /> Tambah Produk
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
        <SearchInput
          value={search}
          onChange={(v) => {
            setSearch(v);
            setPage(1);
          }}
          placeholder="Cari nama produk kue atau SKU..."
          resultCount={products?.total}
          className="min-w-[240px] flex-1"
        />
        <SingleSelect
          ariaLabel="Filter kategori"
          prefixLabel="Kategori"
          className="min-w-[200px]"
          value={categoryFilter}
          onChange={(v) => {
            setCategoryFilter(v);
            setPage(1);
          }}
          options={[
            { value: '', label: 'Semua Kategori' },
            ...categories.map((c) => ({ value: c.id, label: c.name, dotColor: 'gold' as const })),
          ]}
        />
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
        {!products || products.data.length === 0 ? (
          <EmptyState title="Belum ada produk" description="Tambahkan master produk kue untuk mulai membuat pesanan." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-[11px] font-bold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-4 py-3">Foto &amp; Nama Barang</th>
                    <th className="px-4 py-3">Kategori</th>
                    <th className="px-4 py-3">Satuan</th>
                    <th className="px-4 py-3 text-right">Batas Aman Pusat</th>
                    <th className="px-4 py-3 text-right">Batas Aman Cabang</th>
                    <th className="px-4 py-3">PIC Input / Edit</th>
                    <th className="px-4 py-3">Status</th>
                    {can('products:write') && <th className="px-4 py-3 text-right">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3EFE6]">
                  {products.data.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-3">
                          {p.image_url ? (
                            <img
                              src={p.image_url}
                              alt={p.name}
                              className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 object-cover shadow-2xs"
                            />
                          ) : (
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 text-slate-400">
                              <Package className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900">{p.name}</p>
                            <p className="font-mono text-[11px] text-slate-400">{p.sku || '-'}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600">{p.category_name || '-'}</td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-700">{p.base_unit}</td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs font-bold text-slate-800 tabular-nums">
                        {p.minimum_stock} {p.base_unit}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs font-semibold text-blue-700 tabular-nums">
                        {p.branch_minimum_stock ?? Math.max(Math.ceil(p.minimum_stock / 4), 5)} {p.base_unit}
                      </td>
                      <td className="px-4 py-3.5">
                        <AuthorBadge
                          name={p.created_by_name}
                          role={p.created_by_role}
                          updatedByName={p.updated_by_name}
                          entityTable="products"
                          entityId={p.id}
                          entityLabel={p.name}
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${
                            p.is_active
                              ? 'bg-emerald-50 text-emerald-800'
                              : 'bg-stone-100 text-stone-500'
                          }`}
                        >
                          {p.is_active ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </td>
                      {can('products:write') && (
                        <td className="px-4 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => openEdit(p)}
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
              page={products.page}
              totalPages={products.totalPages}
              total={products.total}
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
        title={editTarget ? 'Edit Produk Kue' : 'Tambah Produk Kue'}
        subtitle="Lengkapi identitas barang, foto produk, serta batas aman stok (Safety Stock) untuk Gudang Pusat & Cabang."
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Section 1: Foto & Identitas Barang */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/50 p-4">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
              1. Foto &amp; Identitas Barang
            </p>
            <div className="flex items-center gap-4">
              {imageUrl ? (
                <img
                  src={imageUrl}
                  alt="Preview produk"
                  className="h-16 w-16 shrink-0 rounded-xl border border-slate-200 bg-white object-cover shadow-xs"
                />
              ) : (
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white text-slate-400">
                  <ImagePlus className="h-6 w-6" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-slate-800">Gambar Produk (Opsional)</p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  PNG, JPG, atau WebP maks 300 KB.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleImagePick}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <ImagePlus className="h-3.5 w-3.5" /> {imageUrl ? 'Ganti Gambar' : 'Upload Gambar'}
                  </button>
                  {imageUrl && (
                    <button
                      type="button"
                      onClick={() => setImageUrl(null)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Hapus
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700">Nama Produk *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Contoh: Original Basque Cheesecake 16cm"
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold text-slate-700">Kode SKU (Opsional)</label>
                <input
                  type="text"
                  value={sku}
                  onChange={(e) => setSku(e.target.value.toUpperCase())}
                  placeholder="JCF-BC-04"
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm uppercase outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Kategori</label>
                <SingleSelect
                  ariaLabel="Kategori produk"
                  value={categoryId}
                  onChange={setCategoryId}
                  className="w-full"
                  options={[
                    { value: '', label: 'Tanpa Kategori' },
                    ...categories.map((c) => ({ value: c.id, label: c.name, dotColor: 'gold' as const })),
                  ]}
                />
              </div>
            </div>
          </div>

          {/* Section 2: Satuan & Batas Aman (Safety Stock) */}
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
              2. Satuan &amp; Batas Aman (Safety Stock)
            </p>
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">Satuan Dasar *</label>
                <SingleSelect
                  ariaLabel="Satuan produk"
                  value={baseUnit}
                  onChange={setBaseUnit}
                  className="w-full"
                  options={Array.from(
                    new Set([...(settings?.product_units ?? []), baseUnit].filter(Boolean))
                  ).map((u) => ({ value: u, label: u, badge: u }))}
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700">Batas Aman Pusat *</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={minStock}
                  onChange={(e) => setMinStock(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm font-bold outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-blue-800">Batas Aman Cabang *</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={branchMinStock}
                  onChange={(e) => setBranchMinStock(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-blue-200 bg-blue-50/40 px-3 py-2 font-mono text-sm font-bold outline-none focus:border-blue-600"
                />
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
              <span>
                Stok di bawah <strong>Batas Aman</strong> otomatis ditandai <strong>MENIPIS</strong> di Dashboard &amp; Gudang; stok 0 ditandai <strong>HABIS</strong>.
              </span>
            </div>
          </div>

          <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="h-4 w-4 rounded accent-slate-900"
            />
            Produk Aktif (tampil pada form PO, Produksi &amp; Portal Cabang)
          </label>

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
              {submitting ? 'Menyimpan...' : 'Simpan Produk'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

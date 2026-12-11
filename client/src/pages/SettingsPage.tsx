import React, { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  Pencil,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  Sliders,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  PRIMARY_ROLES,
  ROLE_LABELS,
  type AppRole,
  type AppSettings,
  type AuditLog,
  type Outlet,
  type PaginatedResponse,
  type UserDirectoryItem,
  type UserProfile,
} from '@shared/types.ts';
import { formatJakartaDateTime } from '@shared/utils.ts';
import { apiRequest, ApiError } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtime, useRealtimeData } from '../context/RealtimeContext.tsx';
import {
  EmptyState,
  formatPresenceLabel,
  Modal,
  PaginationBar,
  UserAvatar,
  useToast,
} from '../components/UiPrimitives.tsx';

export function SettingsPage() {
  const { user: currentUser, can, refreshMe } = useAuth();
  const { presenceMap } = useRealtime();
  const { pushToast } = useToast();
  const isMaster = can('master:manage_users');

  const defaultTab = can('users:manage')
    ? 'users'
    : can('settings:manage')
      ? 'settings'
      : 'audit';
  const [tab, setTab] = useState<'users' | 'settings' | 'audit'>(defaultTab);

  // Settings form
  const [settingsForm, setSettingsForm] = useState<AppSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Users (paginated + filters)
  const [usersPageData, setUsersPageData] = useState<PaginatedResponse<UserProfile> | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<AppRole | ''>('');
  const [userPage, setUserPage] = useState(1);
  const [userPageSize, setUserPageSize] = useState(10);

  // Master Create / Edit User Modal
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editUserTarget, setEditUserTarget] = useState<UserProfile | null>(null);
  const [uEmail, setUEmail] = useState('');
  const [uName, setUName] = useState('');
  const [uPassword, setUPassword] = useState('');
  const [uPhone, setUPhone] = useState('');
  const [uDepartment, setUDepartment] = useState('');
  const [uBio, setUBio] = useState('');
  const [uRoles, setURoles] = useState<AppRole[]>(['admin']);
  const [uOutletId, setUOutletId] = useState<string>('');
  const [uActive, setUActive] = useState(true);
  const [uReason, setUReason] = useState('');
  const [uError, setUError] = useState<string | null>(null);
  const [uSubmitting, setUSubmitting] = useState(false);
  const [outlets, setOutlets] = useState<Outlet[]>([]);

  // Audit logs
  const [auditLogs, setAuditLogs] = useState<PaginatedResponse<AuditLog> | null>(null);
  const [auditPage, setAuditPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(15);
  const [entityFilter, setEntityFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [directory, setDirectory] = useState<UserDirectoryItem[]>([]);

  const loadSettings = useCallback(async () => {
    const s = await apiRequest<AppSettings>('/api/settings');
    setSettingsForm(s);
  }, []);

  const loadUsers = useCallback(async () => {
    if (!can('users:manage')) return;
    const qs = new URLSearchParams({
      page: String(userPage),
      pageSize: String(userPageSize),
      ...(userSearch ? { search: userSearch } : {}),
      ...(userRoleFilter ? { role: userRoleFilter } : {}),
    });
    const res = await apiRequest<PaginatedResponse<UserProfile>>(`/api/admin/users?${qs}`);
    setUsersPageData(res);
  }, [can, userPage, userPageSize, userSearch, userRoleFilter]);

  const loadAudit = useCallback(async () => {
    if (!can('audit:read')) return;
    const qs = new URLSearchParams({
      page: String(auditPage),
      pageSize: String(auditPageSize),
      ...(entityFilter ? { entityTable: entityFilter } : {}),
      ...(actorFilter ? { actorUserId: actorFilter } : {}),
    });
    const res = await apiRequest<PaginatedResponse<AuditLog>>(`/api/audit-logs?${qs}`);
    setAuditLogs(res);
  }, [can, auditPage, auditPageSize, entityFilter, actorFilter]);

  useEffect(() => {
    apiRequest<{ data: UserDirectoryItem[] }>('/api/users/directory')
      .then((r) => setDirectory(r.data))
      .catch(() => {});
    apiRequest<PaginatedResponse<Outlet>>('/api/outlets?activeOnly=true&pageSize=100')
      .then((r) => setOutlets(r.data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (tab === 'settings') void loadSettings();
    if (tab === 'users') void loadUsers();
    if (tab === 'audit') void loadAudit();
  }, [tab, loadSettings, loadUsers, loadAudit]);

  useRealtimeData(['users', 'profile', 'settings', 'orders', 'production', 'shipments', 'inventory'], () => {
    if (tab === 'users') void loadUsers();
    if (tab === 'settings') void loadSettings();
    if (tab === 'audit') void loadAudit();
  });

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsForm || savingSettings) return;
    setSavingSettings(true);
    try {
      const updated = await apiRequest<AppSettings>('/api/settings', {
        method: 'PATCH',
        body: {
          company_name: settingsForm.company_name,
          po_pattern: settingsForm.po_pattern,
          sj_pattern: settingsForm.sj_pattern,
          adjustment_approval_threshold: Number(settingsForm.adjustment_approval_threshold),
          require_receiver_signature_on_print: settingsForm.require_receiver_signature_on_print,
        },
      });
      setSettingsForm(updated);
      await refreshMe();
      pushToast({ type: 'success', title: 'Pengaturan sistem disimpan dan dicatat ke audit log' });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyimpan pengaturan',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleRole = async (target: UserProfile, role: AppRole) => {
    const has = target.roles.includes(role);
    const reason = window.prompt(
      `${has ? 'Cabut' : 'Berikan'} role ${ROLE_LABELS[role]} untuk ${target.full_name}. Masukkan alasan (min 5 karakter):`
    );
    if (!reason || reason.trim().length < 5) return;
    try {
      await apiRequest(
        `/api/admin/users/${target.user_id}/roles/${has ? 'revoke' : 'grant'}`,
        {
          method: 'POST',
          body: { role, reason: reason.trim() },
        }
      );
      pushToast({
        type: 'success',
        title: `Role ${ROLE_LABELS[role]} ${has ? 'dicabut' : 'diberikan'}`,
      });
      void loadUsers();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Perubahan role ditolak',
        description: err instanceof ApiError ? err.message : '',
      });
    }
  };

  const openCreateUser = () => {
    setEditUserTarget(null);
    setUEmail('');
    setUName('');
    setUPassword('');
    setUPhone('');
    setUDepartment('');
    setUBio('');
    setURoles(['admin']);
    setUOutletId('');
    setUActive(true);
    setUReason('');
    setUError(null);
    setUserModalOpen(true);
  };

  const openEditUser = (u: UserProfile) => {
    setEditUserTarget(u);
    setUEmail(u.email);
    setUName(u.full_name);
    setUPassword('');
    setUPhone(u.phone ?? '');
    setUDepartment(u.department ?? '');
    setUBio(u.bio ?? '');
    setURoles([...u.roles]);
    setUOutletId(u.outlet_id ?? '');
    setUActive(u.is_active);
    setUReason('');
    setUError(null);
    setUserModalOpen(true);
  };

  const toggleFormRole = (role: AppRole) => {
    setURoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]
    );
  };

  const handleSaveMasterUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uSubmitting) return;
    if (uRoles.length === 0) {
      setUError('Pilih minimal 1 role untuk akun ini.');
      return;
    }
    if (uRoles.includes('outlet') && !uOutletId) {
      setUError('Akun dengan role Cabang / Toko wajib memilih cabang daerahnya.');
      return;
    }
    setUError(null);
    setUSubmitting(true);
    try {
      if (editUserTarget) {
        await apiRequest(`/api/master/users/${editUserTarget.user_id}`, {
          method: 'PATCH',
          body: {
            email: uEmail.trim(),
            full_name: uName.trim(),
            phone: uPhone.trim() || null,
            department: uDepartment.trim() || null,
            bio: uBio.trim() || null,
            outlet_id: uRoles.includes('outlet') ? uOutletId : null,
            roles: uRoles,
            is_active: uActive,
            ...(uPassword.trim() ? { password: uPassword.trim() } : {}),
            reason: uReason.trim() || 'Pembaruan data akun oleh Master',
          },
        });
        pushToast({
          type: 'success',
          title: `Akun ${uName.trim()} diperbarui oleh Master`,
          description: 'Perubahan langsung berlaku tanpa perlu masuk ke akun tersebut.',
        });
      } else {
        await apiRequest('/api/master/users', {
          method: 'POST',
          body: {
            email: uEmail.trim(),
            full_name: uName.trim(),
            password: uPassword.trim(),
            phone: uPhone.trim() || null,
            department: uDepartment.trim() || null,
            bio: uBio.trim() || null,
            outlet_id: uRoles.includes('outlet') ? uOutletId : null,
            roles: uRoles,
            is_active: uActive,
          },
        });
        pushToast({
          type: 'success',
          title: `Akun baru ${uName.trim()} berhasil didaftarkan`,
          description: 'User dapat langsung login dan muncul otomatis di daftar Chat Tim.',
        });
      }
      setUserModalOpen(false);
      void loadUsers();
    } catch (err) {
      setUError(err instanceof ApiError ? err.message : 'Gagal menyimpan akun');
    } finally {
      setUSubmitting(false);
    }
  };

  const handleDeleteUser = async (u: UserProfile) => {
    const reason = window.prompt(
      `Hapus atau nonaktifkan akun ${u.full_name} (${u.email})? Masukkan alasan:`
    );
    if (!reason || reason.trim().length < 3) return;
    try {
      const res = await apiRequest<{ deleted: boolean; deactivated?: boolean }>(
        `/api/master/users/${u.user_id}`,
        { method: 'DELETE', body: { reason: reason.trim() } }
      );
      pushToast({
        type: 'info',
        title: res.deleted ? 'Akun berhasil dihapus' : 'Akun dinonaktifkan (riwayat dijaga)',
        description: res.deactivated
          ? 'Akun memiliki histori transaksi sehingga dinonaktifkan agar jejak audit tetap utuh.'
          : undefined,
      });
      void loadUsers();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menghapus akun',
        description: err instanceof ApiError ? err.message : '',
      });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
              {isMaster ? 'Master Kontrol, Akun & Audit' : 'Pengaturan, Role & Audit Log'}
            </h1>
            {isMaster && (
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-0.5 text-xs font-bold text-white">
                <ShieldCheck className="h-3.5 w-3.5 text-slate-300" /> MASTER
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-stone-500">
            {isMaster
              ? 'Kontrol penuh Master: tambah, edit, reset sandi, kelola role semua akun tanpa login ke akun mereka, serta audit lengkap.'
              : 'Kelola pola penomoran dokumen, role berbasis least-privilege, dan telusuri jejak audit append-only.'}
          </p>
        </div>

        {isMaster && tab === 'users' && (
          <button
            type="button"
            onClick={openCreateUser}
            className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-bold text-amber-50 shadow-sm hover:bg-stone-800"
          >
            <UserPlus className="h-4 w-4" /> Tambah Akun Baru
          </button>
        )}
      </div>

      <div className="inline-flex flex-wrap rounded-xl border border-[#E2DACB] bg-white p-1">
        {can('users:manage') && (
          <button
            type="button"
            onClick={() => setTab('users')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
              tab === 'users' ? 'bg-stone-900 text-amber-50' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <Users className="h-3.5 w-3.5" /> {isMaster ? 'Master Kelola Akun' : 'Pengguna & Role'}
          </button>
        )}
        {can('settings:manage') && (
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
              tab === 'settings' ? 'bg-stone-900 text-amber-50' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <Sliders className="h-3.5 w-3.5" /> Pola Dokumen & Kebijakan
          </button>
        )}
        {can('audit:read') && (
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
              tab === 'audit' ? 'bg-stone-900 text-amber-50' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <FileText className="h-3.5 w-3.5" /> Audit Log (Read-Only)
          </button>
        )}
      </div>

      {/* Users & Master Account Management Tab */}
      {tab === 'users' && can('users:manage') && (
        <div className="space-y-4">
          {/* Search & Role Filter */}
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
              <input
                type="search"
                value={userSearch}
                onChange={(e) => {
                  setUserSearch(e.target.value);
                  setUserPage(1);
                }}
                placeholder="Cari nama, email, atau bagian..."
                className="w-full rounded-xl border border-[#E2DACB] bg-[#FAF8F4] py-2 pl-9 pr-3 text-sm outline-none focus:border-amber-500 focus:bg-white"
              />
            </div>
            <select
              aria-label="Filter role pengguna"
              value={userRoleFilter}
              onChange={(e) => {
                setUserRoleFilter(e.target.value as AppRole | '');
                setUserPage(1);
              }}
              className="rounded-xl border border-[#E2DACB] bg-white px-3 py-2 text-sm text-stone-700"
            >
              <option value="">Semua Role (4 Role Utama)</option>
              {PRIMARY_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
            <div className="flex items-center gap-2 border-b border-[#EFEAE0] bg-amber-50/60 px-5 py-3 text-xs text-amber-950">
              <Shield className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                {isMaster
                  ? 'Sebagai Master, Anda dapat menambah akun baru, mengubah profil/role/sandi semua akun, dan mengedit data operasional siapa pun tanpa login ke akun mereka.'
                  : 'Perubahan role wajib beralasan & tercatat di audit log. Akun Master hanya dapat dikelola oleh Master.'}
              </span>
            </div>

            {!usersPageData || usersPageData.data.length === 0 ? (
              <EmptyState
                title="Tidak ada akun yang cocok"
                description="Ubah filter pencarian atau tambahkan akun staf baru."
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold uppercase tracking-wider text-stone-500">
                      <tr>
                        <th className="px-4 py-3">Akun & Kehadiran</th>
                        <th className="px-4 py-3">Divisi & Kontak</th>
                        <th className="px-4 py-3">Role Akses</th>
                        <th className="px-4 py-3">Status</th>
                        {isMaster && <th className="px-4 py-3 text-right">Aksi Master</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3EFE6]">
                      {usersPageData.data.map((u) => {
                        const live = presenceMap[u.user_id];
                        const isOnline = live ? live.is_online : Boolean(u.is_online);
                        const lastSeen = live ? live.last_seen_at : u.last_seen_at;
                        const targetIsMaster = u.roles.includes('master');

                        return (
                          <tr key={u.user_id} className="hover:bg-amber-50/20">
                            <td className="px-4 py-3.5">
                              <div className="flex items-center gap-3">
                                <UserAvatar
                                  name={u.full_name}
                                  avatarUrl={u.avatar_url}
                                  size="md"
                                  isOnline={isOnline}
                                  showPresence
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <p className="font-bold text-stone-900">{u.full_name}</p>
                                    {targetIsMaster && (
                                      <span className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-100">
                                        <ShieldCheck className="h-2.5 w-2.5 text-slate-300" /> Master
                                      </span>
                                    )}
                                  </div>
                                  <p className="font-mono text-[11px] text-stone-500">{u.email}</p>
                                  <p
                                    className={`mt-0.5 text-[10px] font-semibold ${
                                      isOnline ? 'text-emerald-600' : 'text-stone-400'
                                    }`}
                                  >
                                    {formatPresenceLabel(isOnline, lastSeen)}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3.5">
                              <p className="font-medium text-stone-800">{u.department || '—'}</p>
                              <p className="font-mono text-[11px] text-stone-500">{u.phone || '—'}</p>
                              {u.outlet_code && (
                                <span className="mt-1 inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800 ring-1 ring-emerald-200">
                                  Cabang: {u.outlet_code} · {u.outlet_name}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3.5">
                              <div className="flex flex-wrap gap-1">
                                {PRIMARY_ROLES.map((role) => {
                                  const active = u.roles.includes(role);
                                  const disabled = !isMaster && (role === 'master' || targetIsMaster);
                                  return (
                                    <button
                                      key={role}
                                      type="button"
                                      disabled={disabled}
                                      onClick={() => void handleToggleRole(u, role)}
                                      className={`rounded-md border px-2 py-0.5 text-[11px] font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                                        active
                                          ? 'border-slate-800 bg-slate-900 text-white'
                                          : 'border-slate-200 bg-white text-slate-400 hover:text-slate-700'
                                      }`}
                                    >
                                      {ROLE_LABELS[role]}
                                    </button>
                                  );
                                })}
                              </div>
                            </td>
                            <td className="px-4 py-3.5">
                              <span
                                className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                                  u.is_active
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                {u.is_active ? 'Aktif' : 'Nonaktif'}
                              </span>
                            </td>
                            {isMaster && (
                              <td className="px-4 py-3.5 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditUser(u)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-[#E2DACB] bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                                  >
                                    <Pencil className="h-3.5 w-3.5" /> Edit
                                  </button>
                                  {u.user_id !== currentUser?.user_id && (
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteUser(u)}
                                      className="rounded-lg border border-rose-200 p-1.5 text-rose-700 hover:bg-rose-50"
                                      title="Hapus / Nonaktifkan akun"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <PaginationBar
                  page={usersPageData.page}
                  totalPages={usersPageData.totalPages}
                  total={usersPageData.total}
                  pageSize={userPageSize}
                  onPageChange={setUserPage}
                  onPageSizeChange={setUserPageSize}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* Settings Tab */}
      {tab === 'settings' && settingsForm && can('settings:manage') && (
        <form
          onSubmit={handleSaveSettings}
          className="max-w-2xl space-y-4 rounded-2xl border border-[#E8E2D6] bg-white p-6"
        >
          <div>
            <label className="block text-xs font-bold text-stone-700">Nama Perusahaan (Header Cetak)</label>
            <input
              type="text"
              required
              value={settingsForm.company_name}
              onChange={(e) => setSettingsForm({ ...settingsForm, company_name: e.target.value })}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-bold text-stone-700">Pola Nomor PO</label>
              <input
                type="text"
                required
                value={settingsForm.po_pattern}
                onChange={(e) => setSettingsForm({ ...settingsForm, po_pattern: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-xs"
              />
              <p className="mt-1 text-[11px] text-stone-400">
                Token: {'{KODE_OUTLET}'}, {'{NNN}'}, {'{ROMAWI_BULAN}'}, {'{TAHUN}'}
              </p>
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Pola Nomor SJ</label>
              <input
                type="text"
                required
                value={settingsForm.sj_pattern}
                onChange={(e) => setSettingsForm({ ...settingsForm, sj_pattern: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-xs"
              />
              <p className="mt-1 text-[11px] text-stone-400">
                Token: {'{NNNN}'}, {'{ROMAWI_BULAN}'}, {'{TAHUN}'}
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700">
              Ambang Batas Adjustment Stok Memerlukan Persetujuan Supervisor/Admin (Unit)
            </label>
            <input
              type="number"
              min="1"
              value={settingsForm.adjustment_approval_threshold}
              onChange={(e) =>
                setSettingsForm({
                  ...settingsForm,
                  adjustment_approval_threshold: Number(e.target.value),
                })
              }
              className="mt-1 w-40 rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
            />
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-stone-700">
            <input
              type="checkbox"
              checked={settingsForm.require_receiver_signature_on_print}
              onChange={(e) =>
                setSettingsForm({
                  ...settingsForm,
                  require_receiver_signature_on_print: e.target.checked,
                })
              }
              className="h-4 w-4 rounded accent-amber-600"
            />
            Tampilkan area tanda tangan penerima pada template cetak A4 Surat Jalan
          </label>

          <div className="pt-2">
            <button
              type="submit"
              disabled={savingSettings}
              className="rounded-xl bg-stone-900 px-5 py-2.5 text-xs font-bold text-amber-50 hover:bg-stone-800"
            >
              {savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan'}
            </button>
          </div>
        </form>
      )}

      {/* Audit Log Tab */}
      {tab === 'audit' && can('audit:read') && (
        <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFEAE0] px-4 py-3">
            <span className="text-xs font-bold text-stone-600">
              Jejak Perubahan Append-Only (Tidak Dapat Diubah/Dihapus)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter pelaku audit"
                value={actorFilter}
                onChange={(e) => {
                  setActorFilter(e.target.value);
                  setAuditPage(1);
                }}
                className="rounded-lg border border-[#DDD4C4] px-2.5 py-1.5 text-xs"
              >
                <option value="">Semua Pelaku</option>
                {directory.map((u) => (
                  <option key={u.user_id} value={u.user_id}>
                    {u.full_name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter tabel audit"
                value={entityFilter}
                onChange={(e) => {
                  setEntityFilter(e.target.value);
                  setAuditPage(1);
                }}
                className="rounded-lg border border-[#DDD4C4] px-2.5 py-1.5 text-xs"
              >
                <option value="">Semua Entitas</option>
                <option value="orders">orders</option>
                <option value="production_batches">production_batches</option>
                <option value="shipments">shipments</option>
                <option value="inventory_movements">inventory_movements</option>
                <option value="outlet_inventory_movements">outlet_inventory_movements</option>
                <option value="profiles">profiles</option>
                <option value="user_roles">user_roles</option>
                <option value="app_settings">app_settings</option>
                <option value="reports">reports</option>
              </select>
            </div>
          </div>
          {auditLogs && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] font-bold text-stone-500">
                    <tr>
                      <th className="px-4 py-2.5">Waktu (WIB)</th>
                      <th className="px-4 py-2.5">Pelaku & Role</th>
                      <th className="px-4 py-2.5">Aksi</th>
                      <th className="px-4 py-2.5">Entitas</th>
                      <th className="px-4 py-2.5">Alasan / Ringkasan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F3EFE6]">
                    {auditLogs.data.map((log) => (
                      <tr key={log.id} className="hover:bg-amber-50/20">
                        <td className="px-4 py-2.5 whitespace-nowrap font-mono text-[11px] text-stone-600">
                          {formatJakartaDateTime(log.created_at)}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-stone-900">{log.actor_name}</div>
                          <div className="font-mono text-[10px] text-amber-800">
                            {log.actor_role_snapshot}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono font-bold text-stone-800">{log.action}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-stone-600">
                          {log.entity_table}
                          <span className="block text-[10px] text-stone-400">
                            {log.entity_id.slice(0, 12)}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-stone-600">
                          {log.reason && <p className="font-medium text-stone-800">{log.reason}</p>}
                          {log.after_data && (
                            <pre className="mt-1 max-w-md overflow-x-auto rounded bg-[#FAF8F4] p-1.5 font-mono text-[10px] text-stone-600">
                              {JSON.stringify(log.after_data)}
                            </pre>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={auditLogs.page}
                totalPages={auditLogs.totalPages}
                total={auditLogs.total}
                pageSize={auditPageSize}
                onPageChange={setAuditPage}
                onPageSizeChange={setAuditPageSize}
              />
            </>
          )}
        </div>
      )}

      {/* Master Create / Edit User Modal */}
      <Modal
        open={userModalOpen}
        onClose={() => setUserModalOpen(false)}
        title={editUserTarget ? `Master Edit Akun — ${editUserTarget.full_name}` : 'Master Tambah Akun Baru'}
        subtitle="Master dapat langsung membuat atau mengubah data akun siapapun tanpa perlu masuk ke akun tersebut."
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveMasterUser} className="space-y-4">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-bold text-stone-700">Nama Lengkap *</label>
              <input
                type="text"
                required
                value={uName}
                onChange={(e) => setUName(e.target.value)}
                placeholder="Contoh: Reza Mahendra (Produksi)"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Email Login *</label>
              <input
                type="email"
                required
                value={uEmail}
                onChange={(e) => setUEmail(e.target.value)}
                placeholder="nama@jcf.internal"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">
                {editUserTarget ? 'Reset Kata Sandi (Opsional)' : 'Kata Sandi Awal * (min 8 karakter)'}
              </label>
              <input
                type="password"
                required={!editUserTarget}
                minLength={editUserTarget ? undefined : 8}
                value={uPassword}
                onChange={(e) => setUPassword(e.target.value)}
                placeholder={editUserTarget ? 'Kosongkan jika tidak diganti' : 'Minimal 8 karakter'}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Divisi / Bagian</label>
              <input
                type="text"
                value={uDepartment}
                onChange={(e) => setUDepartment(e.target.value)}
                placeholder="Contoh: Gudang & Chiller"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Telepon / Ext</label>
              <input
                type="text"
                value={uPhone}
                onChange={(e) => setUPhone(e.target.value)}
                placeholder="0812-555-xxxx"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-xs font-semibold text-stone-700">
                <input
                  type="checkbox"
                  checked={uActive}
                  onChange={(e) => setUActive(e.target.checked)}
                  className="h-4 w-4 rounded accent-amber-600"
                />
                Akun Aktif (dapat login & chat)
              </label>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700">Bio / Keterangan Singkat</label>
            <input
              type="text"
              value={uBio}
              onChange={(e) => setUBio(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700 mb-1.5">
              Pilih Role Akses * (minimal 1)
            </label>
            <div className="flex flex-wrap gap-2">
              {PRIMARY_ROLES.map((role) => {
                const selected = uRoles.includes(role);
                return (
                  <button
                    key={role}
                    type="button"
                    onClick={() => toggleFormRole(role)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                      selected
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                    }`}
                  >
                    {ROLE_LABELS[role]}
                  </button>
                );
              })}
            </div>
          </div>

          {uRoles.includes('outlet') && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
              <label className="block text-xs font-bold text-emerald-950">
                Pilih Cabang / Toko Daerah * (Wajib untuk role Cabang / Toko)
              </label>
              <select
                required
                value={uOutletId}
                onChange={(e) => setUOutletId(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-sm font-semibold text-stone-900 outline-none focus:border-emerald-600"
              >
                <option value="">-- Pilih Cabang Daerah --</option>
                {outlets.map((o) => (
                  <option key={o.id} value={o.id}>
                    [{o.code}] {o.name} {o.area ? `(${o.area})` : ''}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-emerald-800">
                Akun ini akan terkunci ke portal cabang tersebut untuk menerima barang, minta stok, dan update penjualan harian.
              </p>
            </div>
          )}

          {editUserTarget && (
            <div>
              <label className="block text-xs font-bold text-stone-700">Alasan Perubahan (Audit Log)</label>
              <input
                type="text"
                value={uReason}
                onChange={(e) => setUReason(e.target.value)}
                placeholder="Contoh: Pembaruan divisi dan reset sandi oleh Master"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
          )}

          {uError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800">
              {uError}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#EFEAE0] pt-4">
            <button
              type="button"
              onClick={() => setUserModalOpen(false)}
              className="rounded-xl border border-[#DDD4C4] px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={uSubmitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-5 py-2 text-xs font-bold text-amber-50 hover:bg-stone-800 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {uSubmitting ? 'Menyimpan...' : editUserTarget ? 'Simpan Perubahan Akun' : 'Daftarkan Akun Baru'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

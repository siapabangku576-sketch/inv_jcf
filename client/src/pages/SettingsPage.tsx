import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Clock,
  FileText,
  ListChecks,
  Pencil,
  Plus,
  Shield,
  ShieldCheck,
  Sliders,
  Store,
  Trash2,
  Truck,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  PRIMARY_ROLES,
  ROLE_LABELS,
  type AppRole,
  type AppSettings,
  type AuditLog,
  type CourierSender,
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
  SearchableSelect,
  SearchInput,
  UserAvatar,
  useToast,
} from '../components/UiPrimitives.tsx';

const ROLE_BADGE_STYLES: Record<AppRole, string> = {
  master: 'bg-slate-900 text-amber-300 border border-slate-800',
  supervisor: 'bg-indigo-50 text-indigo-800 border border-indigo-200',
  admin: 'bg-blue-50 text-blue-800 border border-blue-200',
  outlet: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
  production: 'bg-sky-50 text-sky-800 border border-sky-200',
  warehouse: 'bg-amber-50 text-amber-800 border border-amber-200',
  shipping: 'bg-cyan-50 text-cyan-800 border border-cyan-200',
  viewer: 'bg-slate-100 text-slate-600 border border-slate-200',
};

export function SettingsPage() {
  const { user: currentUser, can, refreshMe } = useAuth();
  const { presenceMap } = useRealtime();
  const { pushToast, confirmAction } = useToast();
  const isMaster = can('master:manage_users');
  const canCreateBranch = can('branch_accounts:create');

  const defaultTab = can('users:manage')
    ? 'users'
    : can('settings:manage')
      ? 'settings'
      : 'audit';
  const [tab, setTab] = useState<'users' | 'dropdowns' | 'couriers' | 'settings' | 'audit'>(defaultTab);
  const [dropdownInputs, setDropdownInputs] = useState<{
    raw_material_categories: string;
    product_units: string;
    reject_reasons: string;
    outlet_areas: string;
  }>({
    raw_material_categories: '',
    product_units: '',
    reject_reasons: '',
    outlet_areas: '',
  });
  const [savingDropdownKey, setSavingDropdownKey] = useState<string | null>(null);

  // Master Pengirim / Kurir (Dropdown di Surat Jalan)
  const [couriers, setCouriers] = useState<CourierSender[]>([]);
  const [cName, setCName] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cVehicle, setCVehicle] = useState('');
  const [cNotes, setCNotes] = useState('');
  const [cEditId, setCEditId] = useState<string | null>(null);
  const [cBusy, setCBusy] = useState(false);

  // Settings form
  const [settingsForm, setSettingsForm] = useState<AppSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Users (grouped cleanly: Tim Pusat vs Cabang/Toko + Pending Approval Queue + searching input)
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [pendingUsers, setPendingUsers] = useState<UserProfile[]>([]);
  const [approvalRoleMap, setApprovalRoleMap] = useState<Record<string, AppRole>>({});
  const [approvalOutletMap, setApprovalOutletMap] = useState<Record<string, string>>({});
  const [reviewingUserId, setReviewingUserId] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [userGroupTab, setUserGroupTab] = useState<'grouped' | 'central' | 'branch'>('grouped');
  const [userRoleFilter, setUserRoleFilter] = useState<AppRole | ''>('');
  const [centralPage, setCentralPage] = useState(1);
  const [branchPage, setBranchPage] = useState(1);
  const USER_GROUP_PAGE_SIZE = 10;

  // Create / Edit User Modal (Master: any role; Supervisor: strictly Cabang / Toko)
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

  const handleUpdateDropdownList = async (
    field: 'raw_material_categories' | 'product_units' | 'reject_reasons' | 'outlet_areas',
    nextList: string[],
    label: string
  ) => {
    if (nextList.length === 0) {
      pushToast({ type: 'error', title: `Minimal 1 pilihan wajib tersisa pada ${label}` });
      return;
    }
    setSavingDropdownKey(field);
    try {
      const updated = await apiRequest<AppSettings>('/api/settings', {
        method: 'PATCH',
        body: { [field]: nextList },
      });
      setSettingsForm(updated);
      pushToast({
        type: 'success',
        title: `Dropdown ${label} diperbarui`,
        description: `${nextList.length} pilihan aktif tersinkron realtime ke seluruh form sistem.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: `Gagal memperbarui ${label}`,
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setSavingDropdownKey(null);
    }
  };

  const loadCouriers = useCallback(async () => {
    const res = await apiRequest<{ data: CourierSender[] }>('/api/couriers?includeInactive=true');
    setCouriers(res.data);
  }, []);

  const handleSaveCourier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cName.trim() || cBusy) return;
    setCBusy(true);
    try {
      if (cEditId) {
        await apiRequest(`/api/couriers/${cEditId}`, {
          method: 'PATCH',
          body: {
            name: cName.trim(),
            phone: cPhone.trim() || null,
            vehicle: cVehicle.trim() || null,
            notes: cNotes.trim() || null,
          },
        });
        pushToast({ type: 'success', title: `Pengirim ${cName.trim()} diperbarui` });
      } else {
        await apiRequest('/api/couriers', {
          method: 'POST',
          body: {
            name: cName.trim(),
            phone: cPhone.trim() || null,
            vehicle: cVehicle.trim() || null,
            notes: cNotes.trim() || null,
          },
        });
        pushToast({
          type: 'success',
          action: 'create',
          title: `Pengirim ${cName.trim()} ditambahkan`,
          description: 'Langsung tersedia di dropdown PIC Pengirim pada Surat Jalan.',
        });
      }
      setCName('');
      setCPhone('');
      setCVehicle('');
      setCNotes('');
      setCEditId(null);
      void loadCouriers();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyimpan data pengirim',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setCBusy(false);
    }
  };

  const handleToggleCourierActive = async (c: CourierSender) => {
    try {
      await apiRequest(`/api/couriers/${c.id}`, {
        method: 'PATCH',
        body: { is_active: !c.is_active },
      });
      pushToast({
        type: 'success',
        title: `Pengirim ${c.name} ${c.is_active ? 'dinonaktifkan' : 'diaktifkan'}`,
      });
      void loadCouriers();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengubah status pengirim',
        description: err instanceof ApiError ? err.message : '',
      });
    }
  };

  const handleDeleteCourier = async (c: CourierSender) => {
    const ok = await confirmAction({
      title: `Hapus Pengirim "${c.name}"?`,
      description: 'Pengirim akan dihapus dari daftar dropdown Surat Jalan baru (riwayat SJ lama tetap aman).',
      confirmLabel: 'Ya, Hapus',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      await apiRequest(`/api/couriers/${c.id}`, { method: 'DELETE' });
      pushToast({ type: 'info', action: 'delete', title: `Pengirim ${c.name} dihapus` });
      void loadCouriers();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menghapus pengirim',
        description: err instanceof ApiError ? err.message : '',
      });
    }
  };

  const loadUsers = useCallback(async () => {
    if (!can('users:manage')) return;
    const [res, pendRes] = await Promise.all([
      apiRequest<PaginatedResponse<UserProfile>>('/api/admin/users?page=1&pageSize=100'),
      apiRequest<{ data: UserProfile[] }>('/api/admin/pending-users').catch(() => ({ data: [] })),
    ]);
    setAllUsers(res.data);
    setPendingUsers(pendRes.data);
    setApprovalRoleMap((prev) => {
      const next = { ...prev };
      for (const p of pendRes.data) {
        if (!next[p.user_id]) next[p.user_id] = p.requested_role ?? p.roles[0] ?? 'outlet';
      }
      return next;
    });
    setApprovalOutletMap((prev) => {
      const next = { ...prev };
      for (const p of pendRes.data) {
        if (next[p.user_id] === undefined) next[p.user_id] = p.outlet_id ?? '';
      }
      return next;
    });
  }, [can]);

  const handleApprovePending = async (target: UserProfile) => {
    if (reviewingUserId) return;
    const finalRole = isMaster ? (approvalRoleMap[target.user_id] ?? target.requested_role ?? 'outlet') : 'outlet';
    const finalOutletId = finalRole === 'outlet' ? (approvalOutletMap[target.user_id] || target.outlet_id || '') : null;
    if (finalRole === 'outlet' && !finalOutletId) {
      pushToast({ type: 'error', title: 'Pilih cabang daerah dulu sebelum menyetujui akun Cabang / Toko' });
      return;
    }
    setReviewingUserId(target.user_id);
    try {
      const approved = await apiRequest<UserProfile>(`/api/admin/users/${target.user_id}/approve`, {
        method: 'POST',
        body: { role: finalRole, outlet_id: finalOutletId },
      });
      pushToast({
        type: 'success',
        title: `Akun ${approved.full_name} disetujui & aktif`,
        description: `Role ditetapkan: ${ROLE_LABELS[finalRole]}${approved.outlet_code ? ` · Cabang ${approved.outlet_code}` : ''}`,
      });
      void loadUsers();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyetujui akun',
        description: err instanceof ApiError ? err.message : 'Terjadi kesalahan',
      });
    } finally {
      setReviewingUserId(null);
    }
  };

  const handleRejectPending = async (target: UserProfile) => {
    if (reviewingUserId) return;
    const reason = window.prompt(`Tolak pengajuan akun ${target.full_name} (${target.email})? Alasan opsional:`, 'Data tidak terdaftar sebagai staf aktif');
    if (reason === null) return;
    setReviewingUserId(target.user_id);
    try {
      await apiRequest(`/api/admin/users/${target.user_id}/reject`, {
        method: 'POST',
        body: { reason: reason.trim() || 'Pengajuan ditolak oleh manajemen' },
      });
      pushToast({ type: 'info', title: `Pengajuan akun ${target.full_name} ditolak` });
      void loadUsers();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menolak pengajuan',
        description: err instanceof ApiError ? err.message : '',
      });
    } finally {
      setReviewingUserId(null);
    }
  };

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
    if (tab === 'couriers') void loadCouriers();
    if (tab === 'users') void loadUsers();
    if (tab === 'audit') void loadAudit();
  }, [tab, loadSettings, loadCouriers, loadUsers, loadAudit]);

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

  const openCreateUser = (presetRole?: AppRole) => {
    setEditUserTarget(null);
    setUEmail('');
    setUName('');
    setUPassword('');
    setUPhone('');
    setUDepartment('');
    setUBio('');
    setURoles([isMaster ? presetRole ?? 'admin' : 'outlet']);
    setUOutletId('');
    setUActive(true);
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
    setUError(null);
    setUserModalOpen(true);
  };

  const selectPrimaryRole = (role: AppRole) => {
    if (!isMaster) return;
    setURoles([role]);
    if (role !== 'outlet') setUOutletId('');
  };

  const handleSaveMasterUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uSubmitting) return;
    const finalRoles: AppRole[] = isMaster ? uRoles : ['outlet'];
    if (finalRoles.length === 0) {
      setUError('Pilih minimal 1 role untuk akun ini.');
      return;
    }
    if (finalRoles.includes('outlet') && !uOutletId) {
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
            outlet_id: finalRoles.includes('outlet') ? uOutletId : null,
            roles: finalRoles,
            is_active: uActive,
            ...(uPassword.trim() ? { password: uPassword.trim() } : {}),
            reason: 'Pembaruan data akun oleh Master',
          },
        });
        pushToast({
          type: 'success',
          title: `Akun ${uName.trim()} diperbarui`,
          description: 'Perubahan langsung aktif di sistem.',
        });
      } else {
        const endpoint = isMaster ? '/api/master/users' : '/api/branch-accounts';
        await apiRequest(endpoint, {
          method: 'POST',
          body: {
            email: uEmail.trim(),
            full_name: uName.trim(),
            password: uPassword.trim(),
            phone: uPhone.trim() || null,
            department: uDepartment.trim() || null,
            bio: uBio.trim() || null,
            outlet_id: finalRoles.includes('outlet') ? uOutletId : null,
            roles: finalRoles,
            is_active: uActive,
          },
        });
        const chosenBranch = outlets.find((o) => o.id === uOutletId);
        pushToast({
          type: 'success',
          title: finalRoles.includes('outlet')
            ? `Akun Cabang ${chosenBranch?.code ?? ''} berhasil dibuka`
            : `Akun baru ${uName.trim()} berhasil didaftarkan`,
          description: 'Akun sudah dapat langsung login ke sistem WMS & Chat Tim.',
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

  // Filtered & cleanly separated Central vs Regional Branch accounts
  const roleCounts = useMemo(() => {
    return {
      master: allUsers.filter((u) => u.roles.includes('master')).length,
      supervisor: allUsers.filter((u) => u.roles.includes('supervisor')).length,
      admin: allUsers.filter((u) => u.roles.includes('admin')).length,
      outlet: allUsers.filter((u) => u.roles.includes('outlet')).length,
    };
  }, [allUsers]);

  const filteredAllUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return allUsers.filter((u) => {
      if (userRoleFilter && !u.roles.includes(userRoleFilter)) return false;
      if (!q) return true;
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.department ?? '').toLowerCase().includes(q) ||
        (u.outlet_code ?? '').toLowerCase().includes(q) ||
        (u.outlet_name ?? '').toLowerCase().includes(q)
      );
    });
  }, [allUsers, userSearch, userRoleFilter]);

  const centralUsers = useMemo(
    () => filteredAllUsers.filter((u) => !u.roles.includes('outlet')),
    [filteredAllUsers]
  );
  const branchUsers = useMemo(
    () => filteredAllUsers.filter((u) => u.roles.includes('outlet')),
    [filteredAllUsers]
  );

  const centralTotalPages = Math.max(Math.ceil(centralUsers.length / USER_GROUP_PAGE_SIZE), 1);
  const safeCentralPage = Math.min(centralPage, centralTotalPages);
  const pagedCentralUsers = centralUsers.slice(
    (safeCentralPage - 1) * USER_GROUP_PAGE_SIZE,
    safeCentralPage * USER_GROUP_PAGE_SIZE
  );

  const branchTotalPages = Math.max(Math.ceil(branchUsers.length / USER_GROUP_PAGE_SIZE), 1);
  const safeBranchPage = Math.min(branchPage, branchTotalPages);
  const pagedBranchUsers = branchUsers.slice(
    (safeBranchPage - 1) * USER_GROUP_PAGE_SIZE,
    safeBranchPage * USER_GROUP_PAGE_SIZE
  );

  const outletSelectOptions = useMemo(
    () =>
      outlets.map((o) => ({
        value: o.id,
        label: o.name,
        badge: o.code,
        sublabel: o.area || o.address || 'Cabang Daerah',
      })),
    [outlets]
  );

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

        {canCreateBranch && tab === 'users' && (
          <div className="flex flex-wrap items-center gap-2">
            {isMaster ? (
              <>
                <button
                  type="button"
                  onClick={() => openCreateUser('outlet')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                >
                  <Store className="h-4 w-4" /> Buka Akun Cabang
                </button>
                <button
                  type="button"
                  onClick={() => openCreateUser('admin')}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#C9921A] px-4 py-2.5 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014]"
                >
                  <UserPlus className="h-4 w-4" /> Tambah Akun Pusat / Baru
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => openCreateUser('outlet')}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"
              >
                <Store className="h-4 w-4" /> Buka Akun Cabang / Toko Baru
              </button>
            )}
          </div>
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
            {pendingUsers.length > 0 && (
              <span className="ml-1 rounded-full bg-amber-500 px-1.5 py-0.2 font-mono text-[10px] font-extrabold text-white">
                {pendingUsers.length}
              </span>
            )}
          </button>
        )}
        {can('settings:manage') && (
          <button
            type="button"
            onClick={() => setTab('dropdowns')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
              tab === 'dropdowns' ? 'bg-[#141619] text-[#F4C954]' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <ListChecks className="h-3.5 w-3.5" /> Daftar Dropdown Sistem
          </button>
        )}
        {can('settings:manage') && (
          <button
            type="button"
            onClick={() => setTab('couriers')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
              tab === 'couriers' ? 'bg-[#141619] text-[#F4C954]' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            <Truck className="h-3.5 w-3.5" /> Daftar Pengirim (Kurir)
          </button>
        )}
        {can('settings:manage') && (
          <button
            type="button"
            onClick={() => setTab('settings')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold ${
              tab === 'settings' ? 'bg-[#141619] text-[#F4C954]' : 'text-stone-600 hover:bg-stone-100'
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

      {/* Users & Master Account Management Tab: grouped by Pusat vs Cabang/Toko + Approval Queue */}
      {tab === 'users' && can('users:manage') && (
        <div className="space-y-4">
          {/* PENDING APPROVAL QUEUE (Appears prominently whenever new registrations await approval) */}
          {pendingUsers.length > 0 && (
            <div className="overflow-hidden rounded-2xl border-2 border-amber-300 bg-white shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500 text-white">
                    <Clock className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-extrabold text-amber-950">
                      Antrean Persetujuan Akun Baru ({pendingUsers.length} Menunggu)
                    </h2>
                    <p className="text-[11px] text-amber-900/80">
                      Pendaftar baru tidak bisa masuk sebelum diverifikasi &amp; disetujui. Tentukan role/cabang final lalu klik Setujui.
                    </p>
                  </div>
                </div>
              </div>

              <div className="divide-y divide-amber-100">
                {pendingUsers.map((p) => {
                  const chosenRole = approvalRoleMap[p.user_id] ?? p.requested_role ?? 'outlet';
                  const chosenOutlet = approvalOutletMap[p.user_id] ?? p.outlet_id ?? '';
                  const isBranchReq = (p.requested_role ?? p.roles[0]) === 'outlet';
                  const supervisorCanAct = isMaster || isBranchReq;
                  const busy = reviewingUserId === p.user_id;

                  return (
                    <div
                      key={p.user_id}
                      className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-amber-50/30"
                    >
                      <div className="min-w-[220px] flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-extrabold text-slate-900">{p.full_name}</p>
                          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                            Ajukan: {ROLE_LABELS[p.requested_role ?? p.roles[0] ?? 'outlet']}
                          </span>
                          {p.outlet_code && (
                            <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                              {p.outlet_code} · {p.outlet_name}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-xs text-slate-500">
                          {p.email}
                          {p.phone ? ` · ${p.phone}` : ''}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-400">
                          Diajukan: {formatJakartaDateTime(p.created_at)}
                        </p>
                      </div>

                      {supervisorCanAct ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {isMaster && (
                            <select
                              aria-label={`Role final untuk ${p.full_name}`}
                              value={chosenRole}
                              onChange={(e) =>
                                setApprovalRoleMap((prev) => ({
                                  ...prev,
                                  [p.user_id]: e.target.value as AppRole,
                                }))
                              }
                              className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-800"
                            >
                              {PRIMARY_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {ROLE_LABELS[r]}
                                </option>
                              ))}
                            </select>
                          )}

                          {(chosenRole === 'outlet' || !isMaster) && (
                            <select
                              aria-label={`Cabang final untuk ${p.full_name}`}
                              value={chosenOutlet}
                              onChange={(e) =>
                                setApprovalOutletMap((prev) => ({
                                  ...prev,
                                  [p.user_id]: e.target.value,
                                }))
                              }
                              className="rounded-xl border border-emerald-300 bg-emerald-50/40 px-2.5 py-1.5 text-xs font-bold text-slate-800"
                            >
                              <option value="">-- Pilih Cabang --</option>
                              {outlets.map((o) => (
                                <option key={o.id} value={o.id}>
                                  [{o.code}] {o.name}
                                </option>
                              ))}
                            </select>
                          )}

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleApprovePending(p)}
                            className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {busy ? 'Memproses...' : 'Setujui & Aktifkan'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRejectPending(p)}
                            className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" /> Tolak
                          </button>
                        </div>
                      ) : (
                        <span className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-500">
                          Menunggu persetujuan Master (Role Pusat)
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4-Role Summary Cards (Clickable quick filter) */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { role: 'master' as const, label: 'Master Kontrol', count: roleCounts.master, desc: 'Akses penuh sistem & semua cabang', accent: 'border-slate-300 bg-slate-900 text-white', numCls: 'text-amber-400' },
              { role: 'supervisor' as const, label: 'Supervisor', count: roleCounts.supervisor, desc: 'Supervisi, buka akun cabang & laporan', accent: 'border-indigo-200 bg-white text-slate-900', numCls: 'text-indigo-700' },
              { role: 'admin' as const, label: 'Admin Pusat', count: roleCounts.admin, desc: 'Operasional PO, produksi, gudang & SJ', accent: 'border-blue-200 bg-white text-slate-900', numCls: 'text-blue-700' },
              { role: 'outlet' as const, label: 'Akun Cabang / Toko', count: roleCounts.outlet, desc: 'Portal terima barang, SO & penjualan toko', accent: 'border-emerald-200 bg-white text-slate-900', numCls: 'text-emerald-700' },
            ].map((card) => {
              const active = userRoleFilter === card.role;
              return (
                <button
                  key={card.role}
                  type="button"
                  onClick={() => {
                    setUserRoleFilter(active ? '' : card.role);
                    setUserGroupTab(
                      active ? 'grouped' : card.role === 'outlet' ? 'branch' : 'central'
                    );
                    setCentralPage(1);
                    setBranchPage(1);
                  }}
                  className={`rounded-2xl border p-4 text-left transition ${card.accent} ${
                    active ? 'ring-2 ring-blue-600 shadow-sm' : 'hover:shadow-xs'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider opacity-80">
                      {card.label}
                    </span>
                    <span className={`font-mono text-2xl font-extrabold tabular-nums ${card.numCls}`}>
                      {card.count}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] opacity-70">{card.desc}</p>
                </button>
              );
            })}
          </div>

          {/* Search Input + Clean Group Segmented Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E8E2D6] bg-white p-4">
            <SearchInput
              value={userSearch}
              onChange={(v) => {
                setUserSearch(v);
                setCentralPage(1);
                setBranchPage(1);
              }}
              placeholder="Cari nama akun, email, kode cabang (CNDT/KMG/PIK/BSD), atau divisi..."
              resultCount={filteredAllUsers.length}
              className="min-w-[260px] flex-1"
            />
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs">
              {[
                { id: 'grouped' as const, label: `Semua (${filteredAllUsers.length})` },
                { id: 'central' as const, label: `Tim Pusat (${centralUsers.length})` },
                { id: 'branch' as const, label: `Cabang / Toko (${branchUsers.length})` },
              ].map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    setUserGroupTab(g.id);
                    if (g.id === 'grouped') setUserRoleFilter('');
                  }}
                  className={`rounded-lg px-3 py-1.5 font-bold transition ${
                    userGroupTab === g.id
                      ? 'bg-slate-900 text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          {/* GROUP 1: TIM PUSAT & MANAJEMEN (Master · Supervisor · Admin) */}
          {(userGroupTab === 'grouped' || userGroupTab === 'central') && (
            <div className="overflow-hidden rounded-2xl border border-[#E8E2D6] bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-amber-400">
                    <Building2 className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-extrabold text-slate-900">
                      Tim Pusat &amp; Manajemen ({centralUsers.length} Akun)
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Dikelompokkan rapi berdasarkan tingkatan: Master, Supervisor, dan Admin Operasional Gudang Pusat.
                    </p>
                  </div>
                </div>
                {isMaster && (
                  <button
                    type="button"
                    onClick={() => openCreateUser('admin')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100"
                  >
                    <Plus className="h-3.5 w-3.5" /> Tambah Tim Pusat
                  </button>
                )}
              </div>

              {centralUsers.length === 0 ? (
                <EmptyState
                  title="Tidak ada akun Tim Pusat yang cocok"
                  description="Ubah kata kunci pencarian atau filter role."
                />
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#EFEAE0] bg-[#FAF8F4] text-[10px] font-bold uppercase tracking-wider text-stone-500">
                        <tr>
                          <th className="px-4 py-3">Akun &amp; Kehadiran</th>
                          <th className="px-4 py-3">Role Pusat</th>
                          <th className="px-4 py-3">Divisi &amp; Kontak</th>
                          <th className="px-4 py-3">Status</th>
                          {isMaster && <th className="px-4 py-3 text-right">Aksi</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {pagedCentralUsers.map((u) => {
                          const live = presenceMap[u.user_id];
                          const isOnline = live ? live.is_online : Boolean(u.is_online);
                          const lastSeen = live ? live.last_seen_at : u.last_seen_at;
                          const targetIsMaster = u.roles.includes('master');

                          return (
                            <tr key={u.user_id} className="hover:bg-slate-50/70">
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
                                    <p className="font-bold text-stone-900">{u.full_name}</p>
                                    <p className="font-mono text-[11px] text-stone-500">{u.email}</p>
                                    <p className={`mt-0.5 text-[10px] font-semibold ${isOnline ? 'text-emerald-600' : 'text-stone-400'}`}>
                                      {formatPresenceLabel(isOnline, lastSeen)}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-3.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {u.roles.map((r) => (
                                    <span
                                      key={r}
                                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold ${ROLE_BADGE_STYLES[r]}`}
                                    >
                                      {r === 'master' && <ShieldCheck className="h-3 w-3 text-amber-400" />}
                                      {ROLE_LABELS[r]}
                                    </span>
                                  ))}
                                </div>
                                {!targetIsMaster && (
                                  <div className="mt-1.5 flex flex-wrap gap-1">
                                    {(['supervisor', 'admin'] as AppRole[]).map((role) => {
                                      const has = u.roles.includes(role);
                                      if (has) return null;
                                      return (
                                        <button
                                          key={role}
                                          type="button"
                                          onClick={() => void handleToggleRole(u, role)}
                                          className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 hover:border-blue-400 hover:text-blue-700"
                                        >
                                          + {ROLE_LABELS[role]}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3.5">
                                <p className="font-semibold text-stone-800">{u.department || '-'}</p>
                                <p className="font-mono text-[11px] text-stone-500">{u.phone || '-'}</p>
                              </td>
                              <td className="px-4 py-3.5">
                                <span
                                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                                    u.is_active
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                      : 'border-rose-200 bg-rose-50 text-rose-700'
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
                                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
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
                  {centralUsers.length > USER_GROUP_PAGE_SIZE && (
                    <PaginationBar
                      page={safeCentralPage}
                      totalPages={centralTotalPages}
                      total={centralUsers.length}
                      pageSize={USER_GROUP_PAGE_SIZE}
                      onPageChange={setCentralPage}
                    />
                  )}
                </>
              )}
            </div>
          )}

          {/* GROUP 2: AKUN CABANG / TOKO DAERAH (Dedicated Clean Branch Section) */}
          {(userGroupTab === 'grouped' || userGroupTab === 'branch') && (
            <div className="overflow-hidden rounded-2xl border border-emerald-200/80 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 bg-emerald-50/50 px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
                    <Store className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-extrabold text-slate-900">
                      Akun Cabang / Toko Daerah ({branchUsers.length} Akun)
                    </h2>
                    <p className="text-[11px] text-slate-600">
                      Terpisah khusus untuk akun cabang. Master &amp; Supervisor dapat langsung membuka akun baru untuk cabang mana saja.
                    </p>
                  </div>
                </div>
                {canCreateBranch && (
                  <button
                    type="button"
                    onClick={() => openCreateUser('outlet')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                  >
                    <Plus className="h-3.5 w-3.5" /> Buka Akun Cabang Baru
                  </button>
                )}
              </div>

              {branchUsers.length === 0 ? (
                <EmptyState
                  title="Belum ada akun cabang yang cocok"
                  description="Klik tombol 'Buka Akun Cabang Baru' untuk membuat akses login cabang / toko daerah."
                />
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-emerald-100 bg-[#FAF8F4] text-[10px] font-bold uppercase tracking-wider text-stone-500">
                        <tr>
                          <th className="px-4 py-3">Cabang / Toko Daerah</th>
                          <th className="px-4 py-3">PIC &amp; Akun Login</th>
                          <th className="px-4 py-3">Kontak &amp; Area</th>
                          <th className="px-4 py-3">Status</th>
                          {isMaster && <th className="px-4 py-3 text-right">Aksi Master</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3EFE6]">
                        {pagedBranchUsers.map((u) => {
                          const live = presenceMap[u.user_id];
                          const isOnline = live ? live.is_online : Boolean(u.is_online);
                          const lastSeen = live ? live.last_seen_at : u.last_seen_at;

                          return (
                            <tr key={u.user_id} className="hover:bg-emerald-50/30">
                              <td className="px-4 py-3.5">
                                <div className="flex items-center gap-2">
                                  <span className="rounded-lg bg-emerald-100 px-2 py-1 font-mono text-xs font-extrabold text-emerald-900">
                                    {u.outlet_code || 'OUTLET'}
                                  </span>
                                  <div>
                                    <p className="font-bold text-slate-900">{u.outlet_name || 'Cabang Belum Diatur'}</p>
                                    <span className="inline-flex rounded bg-emerald-50 px-1.5 py-0.2 text-[10px] font-bold text-emerald-700">
                                      Kelas Cabang / Toko
                                    </span>
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-3.5">
                                <div className="flex items-center gap-2.5">
                                  <UserAvatar
                                    name={u.full_name}
                                    avatarUrl={u.avatar_url}
                                    size="sm"
                                    isOnline={isOnline}
                                    showPresence
                                  />
                                  <div className="min-w-0">
                                    <p className="font-bold text-stone-900">{u.full_name}</p>
                                    <p className="font-mono text-[11px] text-stone-500">{u.email}</p>
                                    <p className={`text-[10px] font-semibold ${isOnline ? 'text-emerald-600' : 'text-stone-400'}`}>
                                      {formatPresenceLabel(isOnline, lastSeen)}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-3.5">
                                <p className="font-medium text-stone-800">{u.department || 'Toko Daerah'}</p>
                                <p className="font-mono text-[11px] text-stone-500">{u.phone || '-'}</p>
                              </td>
                              <td className="px-4 py-3.5">
                                <span
                                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                                    u.is_active
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                      : 'border-rose-200 bg-rose-50 text-rose-700'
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
                                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                    >
                                      <Pencil className="h-3.5 w-3.5" /> Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteUser(u)}
                                      className="rounded-lg border border-rose-200 p-1.5 text-rose-700 hover:bg-rose-50"
                                      title="Hapus / Nonaktifkan akun cabang"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {branchUsers.length > USER_GROUP_PAGE_SIZE && (
                    <PaginationBar
                      page={safeBranchPage}
                      totalPages={branchTotalPages}
                      total={branchUsers.length}
                      pageSize={USER_GROUP_PAGE_SIZE}
                      onPageChange={setBranchPage}
                    />
                  )}
                </>
              )}
            </div>
          )}

          {/* Subtle RBAC Governance Note */}
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-600">
            <Shield className="h-4 w-4 shrink-0 text-slate-500" />
            <span>
              {isMaster
                ? 'Master dapat mengelola seluruh akun Pusat & Cabang tanpa login ke akun mereka. Semua perubahan tercatat di Audit Log.'
                : 'Supervisor dapat membuka akun baru khusus kelas Cabang / Toko dengan memilih cabang tujuan secara langsung.'}
            </span>
          </div>
        </div>
      )}

      {/* Master Daftar Dropdown Sistem Tab */}
      {tab === 'dropdowns' && settingsForm && can('settings:manage') && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-[#EDD388] bg-[#FDF8E8]/60 px-5 py-4">
            <h2 className="text-sm font-extrabold text-[#141619]">
              Pusat Pengaturan Daftar Dropdown Seluruh Sistem
            </h2>
            <p className="mt-0.5 text-xs text-zinc-600">
              Kelola seluruh opsi pilihan dropdown di CheeseOps (Kategori Bahan Baku, Satuan Produk Kue, Alasan Reject QC, dan Area Cabang) dari satu tempat. Perubahan otomatis tersinkron ke seluruh akun.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {(
              [
                {
                  key: 'raw_material_categories' as const,
                  title: 'Kategori Bahan Baku',
                  subtitle: 'Digunakan pada dropdown Kategori di halaman Bahan Baku & HPP.',
                  placeholder: 'Tambah kategori bahan (mis. Buah & Topping)...',
                },
                {
                  key: 'product_units' as const,
                  title: 'Satuan Produk Kue',
                  subtitle: 'Digunakan pada dropdown Satuan di Master SKU Produk Kue.',
                  placeholder: 'Tambah satuan produk (mis. Jar, Slice)...',
                },
                {
                  key: 'reject_reasons' as const,
                  title: 'Alasan Reject QC Produksi',
                  subtitle: 'Digunakan pada pilihan cepat Alasan Reject di Produksi & QC.',
                  placeholder: 'Tambah alasan reject QC...',
                },
                {
                  key: 'outlet_areas' as const,
                  title: 'Area / Wilayah Cabang',
                  subtitle: 'Digunakan pada dropdown Area di Data Outlet & Cabang.',
                  placeholder: 'Tambah area/kota cabang (mis. Bandung)...',
                },
              ] as const
            ).map((group) => {
              const items = settingsForm[group.key] ?? [];
              const draft = dropdownInputs[group.key];
              const isBusy = savingDropdownKey === group.key;
              const handleAdd = () => {
                const clean = draft.trim().replace(/\s+/g, ' ');
                if (clean.length < 2 && group.key !== 'product_units') return;
                if (!clean) return;
                if (items.some((x) => x.toLowerCase() === clean.toLowerCase())) {
                  pushToast({
                    type: 'error',
                    title: `"${clean}" sudah ada di ${group.title}`,
                  });
                  return;
                }
                setDropdownInputs((prev) => ({ ...prev, [group.key]: '' }));
                void handleUpdateDropdownList(group.key, [...items, clean], group.title);
              };
              return (
                <div
                  key={group.key}
                  className="flex flex-col justify-between rounded-2xl border border-[#E8E4DA] bg-white p-5"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-extrabold text-[#141619]">{group.title}</h3>
                        <p className="mt-0.5 text-[11px] text-zinc-500">{group.subtitle}</p>
                      </div>
                      <span className="rounded-full bg-[#FDF8E8] px-2.5 py-0.5 font-mono text-[10px] font-extrabold text-[#9A6B08] ring-1 ring-[#EDD388]">
                        {items.length} opsi
                      </span>
                    </div>

                    <div className="mt-3.5 flex flex-wrap gap-1.5">
                      {items.map((val) => (
                        <span
                          key={val}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E0D5] bg-[#FAF9F5] px-3 py-1.5 text-xs font-bold text-[#141619]"
                        >
                          <span>{val}</span>
                          <button
                            type="button"
                            disabled={isBusy || items.length <= 1}
                            onClick={() =>
                              void handleUpdateDropdownList(
                                group.key,
                                items.filter((x) => x !== val),
                                group.title
                              )
                            }
                            className="rounded-full p-0.5 text-zinc-400 transition hover:bg-rose-100 hover:text-rose-700 disabled:opacity-30"
                            title={`Hapus "${val}"`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4 flex items-center gap-2 border-t border-[#F1EEE7] pt-3.5">
                    <input
                      type="text"
                      value={draft}
                      onChange={(e) =>
                        setDropdownInputs((prev) => ({ ...prev, [group.key]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAdd();
                        }
                      }}
                      placeholder={group.placeholder}
                      className="flex-1 rounded-xl border border-[#DDD7C9] bg-[#FAF9F5] px-3 py-2 text-xs font-medium text-[#141619] outline-none focus:border-[#D99B16] focus:bg-white"
                    />
                    <button
                      type="button"
                      disabled={isBusy || !draft.trim()}
                      onClick={handleAdd}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#C9921A] px-3.5 py-2 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" /> Tambah
                    </button>
                  </div>
                </div>
              );
            })}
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

      {/* Master Pengirim / Kurir Tab (Dropdown untuk Surat Jalan) */}
      {tab === 'couriers' && can('settings:manage') && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <form
            onSubmit={handleSaveCourier}
            className="space-y-3.5 rounded-2xl border border-[#E8E4DA] bg-white p-5 lg:col-span-1"
          >
            <div>
              <h2 className="text-sm font-extrabold text-[#141619]">
                {cEditId ? 'Edit Nama Pengirim / Kurir' : 'Tambah Nama Pengirim / Kurir'}
              </h2>
              <p className="mt-0.5 text-xs text-zinc-500">
                Nama yang ditambahkan otomatis muncul pada dropdown <strong>PIC Pengirim</strong> saat membuat Surat Jalan.
              </p>
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">Nama Pengirim *</label>
              <input
                type="text"
                required
                minLength={2}
                value={cName}
                onChange={(e) => setCName(e.target.value)}
                placeholder="Masukkan nama lengkap pengirim"
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2 text-sm outline-none focus:border-[#D99B16]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">No. Telepon / WA</label>
              <input
                type="text"
                value={cPhone}
                onChange={(e) => setCPhone(e.target.value)}
                placeholder="0812-xxxx-xxxx"
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2 text-sm outline-none focus:border-[#D99B16]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">Armada / Kendaraan</label>
              <input
                type="text"
                value={cVehicle}
                onChange={(e) => setCVehicle(e.target.value)}
                placeholder="Jenis armada dan nomor polisi"
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2 text-sm outline-none focus:border-[#D99B16]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-zinc-700">Catatan / Rute</label>
              <input
                type="text"
                value={cNotes}
                onChange={(e) => setCNotes(e.target.value)}
                placeholder="Opsional (mis. Rute Selatan)"
                className="mt-1 w-full rounded-xl border border-[#DDD7C9] px-3 py-2 text-sm outline-none focus:border-[#D99B16]"
              />
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={cBusy || cName.trim().length < 2}
                className="flex-1 rounded-lg bg-[#C9921A] px-4 py-2.5 text-xs font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:opacity-50"
              >
                {cBusy ? 'Menyimpan...' : cEditId ? 'Simpan Perubahan' : '+ Tambah Pengirim'}
              </button>
              {cEditId && (
                <button
                  type="button"
                  onClick={() => {
                    setCEditId(null);
                    setCName('');
                    setCPhone('');
                    setCVehicle('');
                    setCNotes('');
                  }}
                  className="rounded-xl border border-[#DDD7C9] px-3 py-2.5 text-xs font-bold text-zinc-600 hover:bg-zinc-50"
                >
                  Batal
                </button>
              )}
            </div>
          </form>

          <div className="overflow-hidden rounded-2xl border border-[#E8E4DA] bg-white lg:col-span-2">
            <div className="flex items-center justify-between border-b border-[#EFECE4] bg-[#FAF9F5] px-5 py-3.5">
              <div>
                <h2 className="text-sm font-extrabold text-[#141619]">
                  Daftar Pengirim / Kurir ({couriers.length})
                </h2>
                <p className="text-[11px] text-zinc-500">
                  Pengirim berstatus Aktif tampil di pilihan dropdown Surat Jalan.
                </p>
              </div>
            </div>
            {couriers.length === 0 ? (
              <EmptyState
                title="Belum ada data pengirim"
                description="Tambahkan nama pengirim / kurir di form sebelah kiri agar bisa dipilih langsung di Surat Jalan."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#EFECE4] bg-[#FAF9F5] text-[10px] font-bold uppercase text-zinc-500">
                    <tr>
                      <th className="px-4 py-3">Nama Pengirim</th>
                      <th className="px-4 py-3">Kontak &amp; Armada</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1EEE7]">
                    {couriers.map((c) => (
                      <tr key={c.id} className="hover:bg-[#FAF9F5]">
                        <td className="px-4 py-3">
                          <p className="font-bold text-[#141619]">{c.name}</p>
                          {c.notes && <p className="text-[11px] text-zinc-500">{c.notes}</p>}
                        </td>
                        <td className="px-4 py-3 text-zinc-600">
                          <p className="font-mono text-[11px]">{c.phone || '-'}</p>
                          <p className="text-[11px] text-zinc-500">{c.vehicle || 'Armada standar'}</p>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => void handleToggleCourierActive(c)}
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                              c.is_active
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                : 'border-zinc-200 bg-zinc-100 text-zinc-500'
                            }`}
                          >
                            {c.is_active ? 'Aktif' : 'Nonaktif'}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setCEditId(c.id);
                                setCName(c.name);
                                setCPhone(c.phone ?? '');
                                setCVehicle(c.vehicle ?? '');
                                setCNotes(c.notes ?? '');
                              }}
                              className="rounded-lg border border-[#E5E0D5] p-1.5 text-zinc-700 hover:bg-[#FDF8E8]"
                              title="Edit pengirim"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteCourier(c)}
                              className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50"
                              title="Hapus pengirim"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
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

      {/* Create / Edit User Modal (Master: full roles; Supervisor: strictly Branch / Store account) */}
      <Modal
        open={userModalOpen}
        onClose={() => setUserModalOpen(false)}
        title={
          editUserTarget
            ? `Edit Akun: ${editUserTarget.full_name}`
            : isMaster
              ? 'Tambah Akun Pengguna Baru'
              : 'Buka Akun Cabang / Toko Baru'
        }
        subtitle={
          isMaster
            ? 'Pilih kelas akun (Tim Pusat atau Cabang / Toko) lalu lengkapi kredensial login.'
            : 'Pilih cabang / toko daerah yang ingin dibuka akun aksesnya. Role otomatis terkunci pada kelas Cabang / Toko.'
        }
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveMasterUser} className="space-y-4">
          {isMaster ? (
            <div>
              <label className="mb-1.5 block text-xs font-bold text-stone-700">
                Kelas &amp; Role Akun *
              </label>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {PRIMARY_ROLES.map((role) => {
                  const selected = uRoles.includes(role);
                  return (
                    <button
                      key={role}
                      type="button"
                      onClick={() => selectPrimaryRole(role)}
                      className={`rounded-xl border px-3 py-2 text-xs font-bold transition ${
                        selected
                          ? role === 'outlet'
                            ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                            : 'border-slate-900 bg-slate-900 text-white shadow-xs'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                      }`}
                    >
                      {ROLE_LABELS[role]}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs">
              <span className="font-bold text-emerald-900">Kelas Akun</span>
              <span className="rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white">
                Cabang / Toko (Outlet)
              </span>
            </div>
          )}

          {(!isMaster || uRoles.includes('outlet')) && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
              <label className="mb-1.5 block text-xs font-bold text-emerald-950">
                Pilih Cabang / Toko Daerah *
              </label>
              <SearchableSelect
                options={outletSelectOptions}
                value={uOutletId}
                onChange={setUOutletId}
                placeholder="Cari & pilih cabang (contoh: Condet, Kemang, PIK, BSD)..."
                emptyText="Cabang tidak ditemukan"
              />
              <p className="mt-1.5 text-[11px] text-emerald-800">
                Akun cabang otomatis terhubung ke portal terima barang, permintaan stok, Stock Opname (SO), dan penjualan toko cabang tersebut.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-bold text-stone-700">Nama Lengkap PIC *</label>
              <input
                type="text"
                required
                value={uName}
                onChange={(e) => setUName(e.target.value)}
                placeholder={uRoles.includes('outlet') ? 'Nama PIC & cabang' : 'Nama lengkap pengguna'}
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
                placeholder={uRoles.includes('outlet') ? 'cabang@perusahaan.com' : 'nama@perusahaan.com'}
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
              <label className="block text-xs font-bold text-stone-700">Telepon / WhatsApp PIC</label>
              <input
                type="text"
                value={uPhone}
                onChange={(e) => setUPhone(e.target.value)}
                placeholder="0812-555-xxxx"
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-stone-700">Divisi / Area</label>
              <input
                type="text"
                value={uDepartment}
                onChange={(e) => setUDepartment(e.target.value)}
                placeholder={uRoles.includes('outlet') ? 'Otomatis diisi dari cabang' : 'Contoh: Operasional Pusat'}
                className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-xs font-semibold text-stone-700">
                <input
                  type="checkbox"
                  checked={uActive}
                  onChange={(e) => setUActive(e.target.checked)}
                  className="h-4 w-4 rounded accent-blue-600"
                />
                Akun Aktif (dapat login &amp; chat)
              </label>
            </div>
          </div>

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
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {uSubmitting
                ? 'Menyimpan...'
                : editUserTarget
                  ? 'Simpan Perubahan Akun'
                  : isMaster
                    ? 'Daftarkan Akun Baru'
                    : 'Buka Akun Cabang'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import { Camera, KeyRound, Lock, Save, ShieldCheck, Trash2, UserCheck } from 'lucide-react';
import { ROLE_LABELS, type UserProfile } from '@shared/types.ts';
import { formatJakartaDateTime } from '@shared/utils.ts';
import { apiRequest, ApiError } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { UserAvatar, useToast } from '../components/UiPrimitives.tsx';

export function ProfilePage() {
  const { user, can, refreshMe } = useAuth();
  const { pushToast } = useToast();
  const canEdit = can('profile:edit');
  const isMaster = user?.roles.includes('master') ?? false;

  const [fullName, setFullName] = useState(user?.full_name ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [department, setDepartment] = useState(user?.department ?? '');
  const [bio, setBio] = useState(user?.bio ?? '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.avatar_url ?? null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name);
    setPhone(user.phone ?? '');
    setDepartment(user.department ?? '');
    setBio(user.bio ?? '');
    setAvatarUrl(user.avatar_url ?? null);
  }, [user]);

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('File harus berupa gambar (PNG, JPG, WEBP, GIF).');
      return;
    }
    if (file.size > 280 * 1024) {
      setError('Ukuran foto profil maksimal 280 KB agar ringan dan cepat dimuat.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setAvatarUrl(String(reader.result || ''));
      setError(null);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || saving) return;
    setError(null);

    if (newPassword) {
      if (newPassword.length < 8) {
        setError('Kata sandi baru minimal 8 karakter.');
        return;
      }
      if (newPassword !== confirmPassword) {
        setError('Konfirmasi kata sandi baru tidak cocok.');
        return;
      }
      if (!currentPassword) {
        setError('Masukkan kata sandi saat ini untuk mengganti kata sandi.');
        return;
      }
    }

    setSaving(true);
    try {
      await apiRequest<UserProfile>('/api/profile/me', {
        method: 'PATCH',
        body: {
          full_name: fullName.trim(),
          phone: phone.trim() || null,
          department: department.trim() || null,
          bio: bio.trim() || null,
          avatar_url: avatarUrl,
          ...(newPassword
            ? { current_password: currentPassword, new_password: newPassword }
            : {}),
        },
      });
      await refreshMe();
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      pushToast({
        type: 'success',
        title: 'Profil berhasil diperbarui',
        description: 'Perubahan langsung tersinkron ke seluruh sistem dan chat tim.',
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal memperbarui profil');
    } finally {
      setSaving(false);
    }
  };

  if (!user) return null;

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
          Profil Akun Saya
        </h1>
        <p className="mt-1 text-sm text-stone-500">
          Atur identitas tampilan, foto profil, status singkat untuk chat tim, dan keamanan kata sandi akun Anda.
        </p>
      </div>

      {!canEdit && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <p className="font-bold">Mode Baca-Saja (Role Viewer)</p>
            <p className="mt-0.5 text-amber-900/90">
              Sesuai kebijakan sistem, akun dengan role <strong>Viewer</strong> tidak dapat mengubah pengaturan profil sendiri. Hubungi akun <strong>Master</strong> bila diperlukan pembaruan data akun.
            </p>
          </div>
        </div>
      )}

      {/* Profile Header Card */}
      <div className="rounded-2xl border border-[#E8E2D6] bg-white p-6">
        <div className="flex flex-wrap items-center gap-5">
          <div className="relative">
            <UserAvatar
              name={fullName || user.full_name}
              avatarUrl={avatarUrl}
              size="xl"
              isOnline
              showPresence
            />
            {canEdit && (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-stone-900 text-amber-50 shadow-sm hover:bg-stone-800"
                title="Ubah foto profil"
              >
                <Camera className="h-4 w-4" />
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handleAvatarUpload}
              className="hidden"
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-extrabold text-stone-900">{user.full_name}</h2>
              {isMaster && (
                <span className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-0.5 text-[11px] font-bold text-white">
                  <ShieldCheck className="h-3 w-3 text-slate-300" /> MASTER AKUN
                </span>
              )}
            </div>
            <p className="mt-0.5 font-mono text-xs text-stone-500">{user.email}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {user.roles.map((r) => (
                <span
                  key={r}
                  className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] font-bold text-stone-700"
                >
                  {ROLE_LABELS[r]}
                </span>
              ))}
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                <UserCheck className="h-3 w-3" /> Online Sekarang
              </span>
            </div>
            <p className="mt-2 text-[11px] text-stone-400">
              Terdaftar sejak {formatJakartaDateTime(user.created_at)}
            </p>
          </div>

          {canEdit && avatarUrl && (
            <button
              type="button"
              onClick={() => setAvatarUrl(null)}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> Hapus Foto
            </button>
          )}
        </div>
      </div>

      {/* Edit Form */}
      <form onSubmit={handleSubmit} className="space-y-5 rounded-2xl border border-[#E8E2D6] bg-white p-6">
        <div className="border-b border-[#EFEAE0] pb-3">
          <h3 className="text-sm font-bold text-stone-900">Informasi Identitas & Chat</h3>
          <p className="text-xs text-stone-500">
            Nama dan bagian Anda akan otomatis tercatat pada setiap inputan database yang Anda buat.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-bold text-stone-700">Nama Lengkap *</label>
            <input
              type="text"
              required
              disabled={!canEdit}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3.5 py-2 text-sm disabled:bg-stone-100 disabled:text-stone-500"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-stone-700">Email Login (Diatur Master)</label>
            <input
              type="email"
              disabled
              value={user.email}
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] bg-stone-100 px-3.5 py-2 font-mono text-sm text-stone-500"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-stone-700">Divisi / Bagian</label>
            <input
              type="text"
              disabled={!canEdit}
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              placeholder="Contoh: Dapur Produksi Shift 1"
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3.5 py-2 text-sm disabled:bg-stone-100 disabled:text-stone-500"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-stone-700">Nomor Telepon / Ext Internal</label>
            <input
              type="text"
              disabled={!canEdit}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="0812-xxxx-xxxx"
              className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3.5 py-2 font-mono text-sm disabled:bg-stone-100 disabled:text-stone-500"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-stone-700">
            Status / Bio Singkat (tampil di daftar kontak Chat)
          </label>
          <input
            type="text"
            disabled={!canEdit}
            maxLength={200}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="Contoh: Fokus produksi kloter pagi, chat untuk info PO urgent"
            className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3.5 py-2 text-sm disabled:bg-stone-100 disabled:text-stone-500"
          />
        </div>

        {canEdit && (
          <div className="space-y-4 border-t border-[#EFEAE0] pt-5">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-amber-700" />
              <h3 className="text-sm font-bold text-stone-900">Ganti Kata Sandi (Opsional)</h3>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-bold text-stone-700">Kata Sandi Saat Ini</label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-stone-700">Kata Sandi Baru</label>
                <input
                  type="password"
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimal 8 karakter"
                  className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-stone-700">Konfirmasi Kata Sandi</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Ulangi sandi baru"
                  className="mt-1 w-full rounded-xl border border-[#DDD4C4] px-3 py-2 text-sm"
                />
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
            {error}
          </div>
        )}

        {canEdit && (
          <div className="flex justify-end border-t border-[#EFEAE0] pt-4">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-5 py-2.5 text-sm font-bold text-amber-50 shadow-sm hover:bg-stone-800 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Menyimpan Perubahan...' : 'Simpan Profil Saya'}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}

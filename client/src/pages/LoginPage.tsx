import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Box,
  Boxes,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Phone,
  ShieldAlert,
  ShieldCheck,
  Store,
  User,
  UserPlus,
} from 'lucide-react';
import { apiRequest, ApiError } from '../lib/api.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { useAuth } from '../context/AuthContext.tsx';

const SAVED_IDENTIFIER_KEY = 'cheeseops_last_identifier';

interface PublicOutlet {
  id: string;
  code: string;
  name: string;
  area: string | null;
}

interface ForgotResponse {
  ok: boolean;
  email: string;
  full_name: string;
  verification_code: string;
  expires_in_minutes: number;
  message: string;
}

export function LoginPage() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');

  // Login state
  const [identifier, setIdentifier] = useState(() => {
    try {
      return localStorage.getItem(SAVED_IDENTIFIER_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  // Register state (Pending Approval flow: public cannot self-assign Master)
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [regRole, setRegRole] = useState<'supervisor' | 'admin' | 'outlet'>('outlet');
  const [regOutletId, setRegOutletId] = useState('');
  const [publicOutlets, setPublicOutlets] = useState<PublicOutlet[]>([]);
  const [pendingSuccess, setPendingSuccess] = useState<{
    email: string;
    role: string;
    message: string;
  } | null>(null);

  // Forgot / Reset Password state
  const [forgotStep, setForgotStep] = useState<'request' | 'verify' | 'done'>('request');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotMeta, setForgotMeta] = useState<{
    email: string;
    fullName: string;
    issuedCode: string;
    expiresMinutes: number;
  } | null>(null);
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const supabaseEnabled = isSupabaseConfigured();

  useEffect(() => {
    if (mode === 'register' && publicOutlets.length === 0) {
      apiRequest<{ data: PublicOutlet[] }>('/api/auth/public-outlets')
        .then((res) => setPublicOutlets(res.data))
        .catch(() => setPublicOutlets([]));
    }
  }, [mode, publicOutlets.length]);

  const switchMode = (next: 'login' | 'register' | 'forgot') => {
    setMode(next);
    setError(null);
    if (next === 'forgot') {
      setForgotStep('request');
      setForgotEmail(identifier.includes('@') ? identifier.trim() : '');
      setForgotMeta(null);
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const cleaned = identifier.trim();
      try {
        if (rememberMe) {
          localStorage.setItem(SAVED_IDENTIFIER_KEY, cleaned);
        } else {
          localStorage.removeItem(SAVED_IDENTIFIER_KEY);
        }
      } catch {
        // ignore storage restrictions
      }
      await login(cleaned, password);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Gagal masuk ke sistem. Periksa kembali akun Anda.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (regName.trim().length < 2) {
      setError('Nama lengkap minimal 2 karakter.');
      return;
    }
    if (regPassword.length < 8) {
      setError('Kata sandi minimal 8 karakter.');
      return;
    }
    if (regPassword !== regConfirm) {
      setError('Konfirmasi kata sandi tidak cocok.');
      return;
    }
    if (regRole === 'outlet' && !regOutletId) {
      setError('Pilih cabang / toko daerah untuk akun kelas Cabang / Toko.');
      return;
    }

    setSubmitting(true);
    try {
      const cleanedEmail = regEmail.trim().toLowerCase();
      try {
        localStorage.setItem(SAVED_IDENTIFIER_KEY, cleanedEmail);
      } catch {
        // ignore storage restrictions
      }
      const res = await register({
        full_name: regName.trim(),
        username: regUsername.trim() || undefined,
        email: cleanedEmail,
        phone: regPhone.trim() || undefined,
        password: regPassword,
        role: regRole,
        outlet_id: regRole === 'outlet' ? regOutletId : null,
      });
      setPendingSuccess({
        email: cleanedEmail,
        role:
          regRole === 'outlet'
            ? 'Cabang / Toko'
            : regRole === 'supervisor'
              ? 'Supervisor'
              : 'Admin Pusat',
        message: res.message,
      });
      setRegPassword('');
      setRegConfirm('');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Gagal mendaftarkan akun baru.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    const cleaned = forgotEmail.trim().toLowerCase();
    if (!cleaned) {
      setError('Masukkan email yang terdaftar di sistem.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<ForgotResponse>('/api/auth/forgot-password', {
        method: 'POST',
        body: { email: cleaned },
      });
      setForgotMeta({
        email: res.email,
        fullName: res.full_name,
        issuedCode: res.verification_code,
        expiresMinutes: res.expires_in_minutes,
      });
      setResetCode('');
      setNewPassword('');
      setConfirmNewPassword('');
      setForgotStep('verify');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Gagal memproses permintaan reset kata sandi.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !forgotMeta) return;
    setError(null);

    if (!/^\d{6}$/.test(resetCode.trim())) {
      setError('Masukkan 6 digit kode verifikasi dengan benar.');
      return;
    }
    if (newPassword.length < 8) {
      setError('Kata sandi baru minimal 8 karakter.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('Konfirmasi kata sandi baru tidak cocok.');
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest<{ ok: boolean; email: string; message: string }>(
        '/api/auth/reset-password',
        {
          method: 'POST',
          body: {
            email: forgotMeta.email,
            code: resetCode.trim(),
            new_password: newPassword,
          },
        }
      );
      setIdentifier(forgotMeta.email);
      setPassword('');
      setForgotStep('done');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Gagal memperbarui kata sandi.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const inputBase =
    'h-11 w-full rounded-xl border border-[#DDD4C7] bg-[#FAF8F5] text-sm font-medium text-[#1E1A16] outline-none transition-colors placeholder:text-[#9A9086] hover:border-[#C5B9A8] focus:border-[#C9921A] focus:bg-white focus:ring-2 focus:ring-[#C9921A]/20';

  const compactInputBase =
    'h-10 w-full rounded-xl border border-[#DDD4C7] bg-[#FAF8F5] text-xs font-medium text-[#1E1A16] outline-none transition-colors placeholder:text-[#9A9086] hover:border-[#C5B9A8] focus:border-[#C9921A] focus:bg-white focus:ring-2 focus:ring-[#C9921A]/20';

  return (
    <div className="grid min-h-screen w-full grid-cols-1 bg-white lg:grid-cols-12">
      {/* LEFT PANEL: Full-Bleed Architectural Dark Gallery (Desktop) */}
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-[#1A1613] px-12 py-12 text-[#FAF7F2] lg:col-span-7 lg:flex xl:px-20">
        {/* Subtle architectural hairline grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #FAF7F2 1px, transparent 1px), linear-gradient(to bottom, #FAF7F2 1px, transparent 1px)',
            backgroundSize: '64px 64px',
          }}
        />

        {/* Top Brand Lockup */}
        <div className="relative z-10 flex items-center gap-4">
          <div className="flex items-center gap-3">
            <img
              src="/jcf-logo.png"
              alt="Jakarta Cheese Factory"
              className="h-12 w-12 rounded-xl border border-[#3D332B] bg-[#14110F] object-cover"
            />
            <div className="leading-[1.1]">
              <p className="text-[13px] font-extrabold uppercase tracking-wider text-[#FAF7F2]">
                Jakarta
              </p>
              <p className="text-[13px] font-extrabold uppercase tracking-wider text-[#E2C27A]">
                Cheese Factory
              </p>
            </div>
          </div>
          <div className="h-8 w-px bg-[#3D332B]" />
          <span className="rounded-lg border border-[#3D332B] bg-[#231D18] px-3 py-1 font-mono text-[11px] font-semibold tracking-widest text-[#E2C27A]">
            WMS
          </span>
        </div>

        {/* Center Hero Value Proposition */}
        <div className="relative z-10 my-auto max-w-xl py-10">
          <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-[#A69B8F]">
            Warehouse Management System
          </p>
          <div className="mt-3 h-0.5 w-10 bg-[#C9921A]" />

          <h1 className="mt-6 text-4xl font-bold leading-[1.14] tracking-tight text-[#FAF7F2] xl:text-[44px]">
            Kelola Gudang
            <span className="mt-1 block text-[#E2C27A]">Lebih Terarah &amp; Efisien</span>
          </h1>

          <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-[#C8BEB3]">
            Pantau stok pusat, produksi batch, bahan baku FIFO, dan distribusi ke seluruh cabang
            secara real-time dalam satu sistem terintegrasi.
          </p>

          <div className="mt-10 grid grid-cols-3 gap-3.5">
            {[
              {
                icon: Boxes,
                title: 'Kelola Stok',
                subtitle: 'Akurat & realtime',
              },
              {
                icon: ArrowLeftRight,
                title: 'Pergerakan Barang',
                subtitle: 'Masuk & keluar terkontrol',
              },
              {
                icon: Box,
                title: 'Distribusi',
                subtitle: 'Siap & tepat waktu',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-xl border border-[#2E261F] bg-[#231D18] p-4 transition-colors hover:border-[#493D32]"
                >
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#3D332B] bg-[#1A1613] text-[#C9921A]">
                    <Icon className="h-4 w-4" />
                  </div>
                  <p className="mt-3.5 text-xs font-semibold text-[#FAF7F2]">{item.title}</p>
                  <p className="mt-1 text-[11px] leading-snug text-[#A69B8F]">{item.subtitle}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bottom Attribution */}
        <div className="relative z-10 flex items-center justify-between border-t border-[#2A211A] pt-5 text-xs text-[#8F8478]">
          <span>CheeseOps ERP · Jakarta Cheese Factory</span>
          <a
            href="https://daysheet.id"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-full border border-[#2E261F] bg-[#231D18] px-3 py-1 text-[11px] font-medium text-[#C8BEB3] transition-colors hover:border-teal-700 hover:text-white"
          >
            <img
              src="/daysheet-logo.png"
              alt="DaySheet.id"
              className="h-4 w-4 rounded-full bg-white object-contain p-0.5"
            />
            <span>Powered by DaySheet.id</span>
          </a>
        </div>
      </aside>

      {/* RIGHT PANEL: Full-Bleed Crisp White Executive Auth Workspace */}
      <section className="flex min-h-screen flex-col justify-between border-l border-[#EAE2D7] bg-white px-6 py-7 text-[#1E1A16] sm:px-12 lg:col-span-5 lg:px-12 xl:px-16">
        {/* Top Utility Bar */}
        <div className="flex items-center justify-between">
          {/* Mobile-only Brand Header */}
          <div className="flex items-center gap-2.5 lg:hidden">
            <img
              src="/jcf-logo.png"
              alt="Jakarta Cheese Factory"
              className="h-9 w-9 rounded-lg border border-[#DDD4C7] bg-[#1A1613] object-cover"
            />
            <div className="leading-tight">
              <p className="text-xs font-bold tracking-tight text-[#1E1A16]">CheeseOps WMS</p>
              <p className="text-[10px] font-medium text-[#5E564C]">Jakarta Cheese Factory</p>
            </div>
          </div>

          <div className="hidden items-center gap-2 lg:flex">
            <span className="h-2 w-2 rounded-full bg-emerald-600" />
            <span className="font-mono text-[11px] font-medium text-[#5E564C]">
              {supabaseEnabled ? 'Supabase Auth Active' : 'Enterprise Auth Active'}
            </span>
          </div>

          {mode !== 'forgot' ? (
            <button
              type="button"
              onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}
              className="text-xs font-semibold text-[#5E564C] transition-colors hover:text-[#1E1A16]"
            >
              {mode === 'login' ? 'Daftar akun baru →' : '← Sudah punya akun'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => switchMode('login')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#5E564C] transition-colors hover:text-[#1E1A16]"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Kembali ke Masuk
            </button>
          )}
        </div>

        {/* Center Main Auth Form Area */}
        <div className="mx-auto my-auto w-full max-w-[400px] py-8">
          {/* Segmented Mode Switcher (Masuk | Daftar Akun) */}
          {mode !== 'forgot' && (
            <div className="mb-7 grid grid-cols-2 rounded-xl border border-[#E6DFD4] bg-[#F4EFE8] p-1 text-xs">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`rounded-lg py-2 font-semibold transition-all ${
                  mode === 'login'
                    ? 'bg-white text-[#1E1A16] shadow-[0_1px_3px_rgba(26,22,19,0.08)]'
                    : 'text-[#5E564C] hover:text-[#1E1A16]'
                }`}
              >
                Masuk
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`rounded-lg py-2 font-semibold transition-all ${
                  mode === 'register'
                    ? 'bg-white text-[#1E1A16] shadow-[0_1px_3px_rgba(26,22,19,0.08)]'
                    : 'text-[#5E564C] hover:text-[#1E1A16]'
                }`}
              >
                Daftar Akun
              </button>
            </div>
          )}

          {/* ======================== MODE 1: LOGIN ======================== */}
          {mode === 'login' && (
            <div>
              <div>
                <h2 className="text-[26px] font-bold tracking-tight text-[#1E1A16]">
                  Masuk ke Sistem
                </h2>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#5E564C]">
                  Gunakan email atau username akun perusahaan Anda untuk melanjutkan.
                </p>
              </div>

              <form onSubmit={handleLoginSubmit} className="mt-7 space-y-5">
                <div>
                  <label
                    htmlFor="wms-login-identifier"
                    className="block text-xs font-semibold text-[#1E1A16]"
                  >
                    Email atau Username
                  </label>
                  <div className="relative mt-1.5">
                    <User className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-[#8E857B]" />
                    <input
                      id="wms-login-identifier"
                      type="text"
                      required
                      autoComplete="username"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="Masukkan email atau username"
                      className={`${inputBase} pl-10 pr-3.5`}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="wms-login-password"
                      className="block text-xs font-semibold text-[#1E1A16]"
                    >
                      Kata Sandi
                    </label>
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-xs font-semibold text-[#9A6E12] transition-colors hover:text-[#1E1A16] hover:underline"
                    >
                      Lupa kata sandi?
                    </button>
                  </div>
                  <div className="relative mt-1.5">
                    <Lock className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-[#8E857B]" />
                    <input
                      id="wms-login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Masukkan kata sandi"
                      className={`${inputBase} pl-10 pr-11`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                      className="absolute right-2.5 top-2 flex h-7 w-7 items-center justify-center rounded-lg text-[#7A7065] transition-colors hover:bg-[#ECE5DC] hover:text-[#1E1A16]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#5E564C]">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="h-4 w-4 rounded border-[#CFC6B8] accent-[#C9921A]"
                    />
                    Ingat akun saya di perangkat ini
                  </label>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs font-medium text-[#9C3A1F]"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="group flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C9921A] px-4 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span>{submitting ? 'Memverifikasi akun...' : 'Masuk'}</span>
                  {!submitting && (
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  )}
                </button>
              </form>

              <div className="mt-6 flex items-center justify-between border-t border-[#EFEAE1] pt-5 text-xs text-[#5E564C]">
                <span>Belum punya akun WMS?</span>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className="font-semibold text-[#1E1A16] underline-offset-4 hover:underline"
                >
                  Ajukan pendaftaran
                </button>
              </div>
            </div>
          )}

          {/* ======================== MODE 2: FORGOT / RESET PASSWORD ======================== */}
          {mode === 'forgot' && (
            <div>
              {forgotStep === 'request' && (
                <div>
                  <div className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#E6D9BE] bg-[#FAF7F2] text-[#9A6E12]">
                    <KeyRound className="h-5 w-5" />
                  </div>
                  <h2 className="text-2xl font-bold tracking-tight text-[#1E1A16]">
                    Lupa Kata Sandi
                  </h2>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#5E564C]">
                    Masukkan email yang terdaftar di sistem CheeseOps. Kami akan menerbitkan kode
                    verifikasi 6 digit untuk mereset kata sandi langsung di aplikasi ini.
                  </p>

                  <form onSubmit={handleForgotRequest} className="mt-6 space-y-4">
                    <div>
                      <label
                        htmlFor="wms-forgot-email"
                        className="block text-xs font-semibold text-[#1E1A16]"
                      >
                        Email Terdaftar *
                      </label>
                      <div className="relative mt-1.5">
                        <Mail className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-[#8E857B]" />
                        <input
                          id="wms-forgot-email"
                          type="email"
                          required
                          autoFocus
                          value={forgotEmail}
                          onChange={(e) => setForgotEmail(e.target.value)}
                          placeholder="nama@perusahaan.com"
                          className={`${inputBase} pl-10 pr-3.5`}
                        />
                      </div>
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs font-medium text-[#9C3A1F]"
                      >
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{error}</span>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C9921A] px-4 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span>{submitting ? 'Memeriksa email...' : 'Dapatkan Kode Verifikasi'}</span>
                      {!submitting && <ArrowRight className="h-4 w-4" />}
                    </button>
                  </form>
                </div>
              )}

              {forgotStep === 'verify' && forgotMeta && (
                <div>
                  <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-semibold text-emerald-800">
                    <ShieldCheck className="h-3.5 w-3.5" /> Email Terverifikasi
                  </div>
                  <h2 className="text-2xl font-bold tracking-tight text-[#1E1A16]">
                    Buat Kata Sandi Baru
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-[#5E564C]">
                    Akun: <strong className="text-[#1E1A16]">{forgotMeta.fullName}</strong> (
                    <span className="font-mono text-[#1E1A16]">{forgotMeta.email}</span>)
                  </p>

                  {/* In-App Verification Code Card */}
                  <div className="mt-4 rounded-xl border border-[#DDD4C7] bg-[#FAF7F2] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5E564C]">
                          Kode Verifikasi Sistem ({forgotMeta.expiresMinutes} menit)
                        </p>
                        <p className="mt-1 font-mono text-2xl font-bold tracking-[0.26em] text-[#1E1A16]">
                          {forgotMeta.issuedCode}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setResetCode(forgotMeta.issuedCode)}
                        className="shrink-0 rounded-lg border border-[#DDD4C7] bg-white px-3 py-2 text-xs font-semibold text-[#1E1A16] transition-colors hover:border-[#C9921A] hover:bg-[#FAF7F2]"
                      >
                        Isi Otomatis
                      </button>
                    </div>
                  </div>

                  <form onSubmit={handleResetComplete} className="mt-5 space-y-4">
                    <div>
                      <label
                        htmlFor="wms-reset-code"
                        className="block text-xs font-semibold text-[#1E1A16]"
                      >
                        Kode Verifikasi (6 Digit) *
                      </label>
                      <input
                        id="wms-reset-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        value={resetCode}
                        onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="000000"
                        className={`${inputBase} mt-1.5 px-3.5 text-center font-mono text-base tracking-[0.35em]`}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="wms-reset-newpw"
                        className="block text-xs font-semibold text-[#1E1A16]"
                      >
                        Kata Sandi Baru * (minimal 8 karakter)
                      </label>
                      <div className="relative mt-1.5">
                        <Lock className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-[#8E857B]" />
                        <input
                          id="wms-reset-newpw"
                          type={showNewPassword ? 'text' : 'password'}
                          required
                          minLength={8}
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Minimal 8 karakter"
                          className={`${inputBase} pl-10 pr-11`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowNewPassword((v) => !v)}
                          aria-label={showNewPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                          className="absolute right-2.5 top-2 flex h-7 w-7 items-center justify-center rounded-lg text-[#7A7065] transition-colors hover:bg-[#ECE5DC] hover:text-[#1E1A16]"
                        >
                          {showNewPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="wms-reset-confirm"
                        className="block text-xs font-semibold text-[#1E1A16]"
                      >
                        Konfirmasi Kata Sandi Baru *
                      </label>
                      <div className="relative mt-1.5">
                        <Lock className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-[#8E857B]" />
                        <input
                          id="wms-reset-confirm"
                          type={showNewPassword ? 'text' : 'password'}
                          required
                          minLength={8}
                          value={confirmNewPassword}
                          onChange={(e) => setConfirmNewPassword(e.target.value)}
                          placeholder="Ulangi kata sandi baru"
                          className={`${inputBase} pl-10 pr-3.5`}
                        />
                      </div>
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs font-medium text-[#9C3A1F]"
                      >
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{error}</span>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C9921A] px-4 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{submitting ? 'Menyimpan sandi baru...' : 'Simpan Kata Sandi Baru'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setForgotStep('request');
                        setError(null);
                      }}
                      className="w-full py-1 text-center text-xs font-semibold text-[#5E564C] hover:text-[#1E1A16]"
                    >
                      Ganti email atau minta ulang kode
                    </button>
                  </form>
                </div>
              )}

              {forgotStep === 'done' && (
                <div className="space-y-5">
                  <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="h-6 w-6" />
                  </div>
                  <div>
                    <h2 className="text-2xl font-bold tracking-tight text-[#1E1A16]">
                      Kata Sandi Diperbarui
                    </h2>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-[#5E564C]">
                      Kata sandi untuk{' '}
                      <strong className="font-mono text-[#1E1A16]">{forgotMeta?.email}</strong> telah
                      berhasil direset. Anda dapat langsung masuk menggunakan kata sandi baru.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#1E1A16] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#2E2721]"
                  >
                    <span>Masuk dengan Kata Sandi Baru</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ======================== MODE 3: REGISTER ======================== */}
          {mode === 'register' &&
            (pendingSuccess ? (
              <div className="space-y-5">
                <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-700">
                  <Clock className="h-6 w-6" />
                </div>
                <div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Menunggu Persetujuan
                  </span>
                  <h2 className="mt-2.5 text-2xl font-bold tracking-tight text-[#1E1A16]">
                    Pengajuan Akun Terkirim
                  </h2>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[#5E564C]">
                    {pendingSuccess.message}
                  </p>
                </div>
                <div className="rounded-xl border border-[#DDD4C7] bg-[#FAF7F2] p-4 text-xs">
                  <div className="flex justify-between py-1.5">
                    <span className="text-[#5E564C]">Email</span>
                    <span className="font-mono font-semibold text-[#1E1A16]">
                      {pendingSuccess.email}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-[#E6DFD4] py-1.5">
                    <span className="text-[#5E564C]">Pengajuan Role</span>
                    <span className="font-semibold text-[#1E1A16]">{pendingSuccess.role}</span>
                  </div>
                  <div className="flex justify-between border-t border-[#E6DFD4] py-1.5">
                    <span className="text-[#5E564C]">Status</span>
                    <span className="font-semibold text-amber-700">Pending Approval</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIdentifier(pendingSuccess.email);
                    setPendingSuccess(null);
                    switchMode('login');
                  }}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#1E1A16] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#2E2721]"
                >
                  Kembali ke Halaman Masuk
                </button>
              </div>
            ) : (
              <div>
                <div>
                  <h2 className="text-2xl font-bold tracking-tight text-[#1E1A16]">
                    Ajukan Akun Baru
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-[#5E564C]">
                    Akun baru akan masuk antrean verifikasi &amp; aktif setelah disetujui Master /
                    Supervisor.
                  </p>
                </div>

                <form onSubmit={handleRegisterSubmit} className="mt-5 space-y-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-[#1E1A16]">
                        Nama Lengkap *
                      </label>
                      <div className="relative mt-1">
                        <User className="pointer-events-none absolute left-3 top-3 h-3.5 w-3.5 text-[#8E857B]" />
                        <input
                          type="text"
                          required
                          value={regName}
                          onChange={(e) => setRegName(e.target.value)}
                          placeholder="Nama PIC"
                          className={`${compactInputBase} pl-9 pr-2.5`}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#1E1A16]">
                        No. HP / WhatsApp
                      </label>
                      <div className="relative mt-1">
                        <Phone className="pointer-events-none absolute left-3 top-3 h-3.5 w-3.5 text-[#8E857B]" />
                        <input
                          type="text"
                          value={regPhone}
                          onChange={(e) => setRegPhone(e.target.value)}
                          placeholder="0812-xxxx-xxxx"
                          className={`${compactInputBase} pl-9 pr-2.5`}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-[#1E1A16]">Email *</label>
                      <div className="relative mt-1">
                        <Mail className="pointer-events-none absolute left-3 top-3 h-3.5 w-3.5 text-[#8E857B]" />
                        <input
                          type="email"
                          required
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          placeholder="nama@perusahaan.com"
                          className={`${compactInputBase} pl-9 pr-2.5`}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#1E1A16]">
                        Username (Opsional)
                      </label>
                      <input
                        type="text"
                        value={regUsername}
                        onChange={(e) => setRegUsername(e.target.value)}
                        placeholder="otomatis dari email"
                        className={`${compactInputBase} mt-1 px-3`}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#1E1A16]">
                      Pengajuan Role Akses *
                    </label>
                    <div className="mt-1.5 grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'outlet', label: 'Cabang / Toko' },
                          { id: 'admin', label: 'Admin Pusat' },
                          { id: 'supervisor', label: 'Supervisor' },
                        ] as const
                      ).map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            setRegRole(r.id);
                            if (r.id !== 'outlet') setRegOutletId('');
                          }}
                          className={`rounded-lg border px-2 py-2 text-[11px] font-semibold transition-colors ${
                            regRole === r.id
                              ? 'border-[#C9921A] bg-[#FAF3E1] text-[#8E640E]'
                              : 'border-[#DDD4C7] bg-white text-[#5E564C] hover:bg-[#FAF7F2]'
                          }`}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {regRole === 'outlet' && (
                    <div>
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                        <Store className="h-3.5 w-3.5" /> Pilih Cabang / Toko Daerah *
                      </label>
                      <select
                        required
                        value={regOutletId}
                        onChange={(e) => setRegOutletId(e.target.value)}
                        className="mt-1 h-10 w-full rounded-xl border border-emerald-300 bg-emerald-50/40 px-3 text-xs font-semibold text-[#1E1A16] outline-none focus:border-emerald-600"
                      >
                        <option value="">Pilih Cabang</option>
                        {publicOutlets.map((o) => (
                          <option key={o.id} value={o.id}>
                            [{o.code}] {o.name} {o.area ? `(${o.area})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-[#1E1A16]">
                        Kata Sandi *
                      </label>
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="Min 8 karakter"
                        className={`${compactInputBase} mt-1 px-3`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#1E1A16]">
                        Ulangi Sandi *
                      </label>
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        value={regConfirm}
                        onChange={(e) => setRegConfirm(e.target.value)}
                        placeholder="Konfirmasi sandi"
                        className={`${compactInputBase} mt-1 px-3`}
                      />
                    </div>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-[#9C3A1F]"
                    >
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#C9921A] px-4 text-sm font-bold text-[#1E1A16] transition-colors hover:bg-[#B38014] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>{submitting ? 'Mengirim Pengajuan...' : 'Ajukan Pendaftaran Akun'}</span>
                  </button>
                </form>
              </div>
            ))}
        </div>

        {/* Bottom Copyright Bar */}
        <div className="flex items-center justify-between border-t border-[#EFEAE1] pt-4 text-[11px] text-[#7A7065]">
          <span>&copy; {new Date().getFullYear()} Jakarta Cheese Factory</span>
          <a
            href="https://daysheet.id"
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-teal-800 hover:underline"
          >
            DaySheet.id
          </a>
        </div>
      </section>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Boxes,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  Lock,
  Mail,
  ShieldAlert,
  ShieldCheck,
  Store,
  Truck,
} from 'lucide-react';
import { ROLE_LABELS, type AppRole } from '@shared/types.ts';
import { apiRequest, ApiError } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';

interface DemoAccount {
  email: string;
  full_name: string;
  roles: AppRole[];
  outlet_code?: string | null;
  outlet_name?: string | null;
}

const SAVED_EMAIL_KEY = 'cheeseops_last_email';

export function LoginPage() {
  const { login } = useAuth();
  const [email, setEmail] = useState(() => {
    try {
      return localStorage.getItem(SAVED_EMAIL_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberEmail, setRememberEmail] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [demoOpen, setDemoOpen] = useState(true);

  useEffect(() => {
    apiRequest<{ accounts: DemoAccount[] }>('/api/auth/demo-accounts')
      .then((res) => setDemoAccounts(res.accounts))
      .catch(() => setDemoAccounts([]));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const cleaned = email.trim();
      if (rememberEmail) {
        try {
          localStorage.setItem(SAVED_EMAIL_KEY, cleaned);
        } catch {
          // ignore storage errors
        }
      }
      await login(cleaned, password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Gagal masuk ke sistem');
    } finally {
      setSubmitting(false);
    }
  };

  const centralAccounts = demoAccounts.filter((a) => !a.roles.includes('outlet'));
  const branchAccounts = demoAccounts.filter((a) => a.roles.includes('outlet'));

  const gridBgStyle: React.CSSProperties = {
    backgroundImage:
      'linear-gradient(to right, rgba(148, 163, 184, 0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(148, 163, 184, 0.06) 1px, transparent 1px)',
    backgroundSize: '40px 40px',
  };

  return (
    <div className="flex min-h-screen bg-[#070B14] text-slate-900">
      {/* LEFT EXECUTIVE CORPORATE ERP PANEL */}
      <div
        style={gridBgStyle}
        className="relative hidden flex-col justify-between overflow-hidden bg-[#090F1D] p-11 text-white lg:flex lg:w-[50%] xl:w-[52%]"
      >
        {/* Subtle Corporate Gold Ambient Aura harmonized with JCF Logo */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-24 -top-24 h-96 w-96 rounded-full bg-[#D4AF37]/10 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 right-0 h-96 w-96 rounded-full bg-blue-600/10 blur-3xl"
        />

        {/* Top Corporate Identity */}
        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-3.5">
            <img
              src="/jcf-logo.png"
              alt="Jakarta Cheese Factory"
              className="h-14 w-14 rounded-2xl border border-[#D4AF37]/30 bg-[#141414] object-cover shadow-2xl"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-extrabold tracking-tight text-white">
                  Jakarta Cheese Factory
                </h1>
                <span className="rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-2 py-0.5 font-mono text-[10px] font-bold tracking-widest text-[#F3D77A]">
                  ERP · WMS
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Enterprise Warehouse, Production &amp; Multi-Branch Control
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
            Live Sync WIB
          </span>
        </div>

        {/* Center Hero Value Proposition */}
        <div className="relative z-10 my-auto py-8">
          <p className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <Building2 className="h-3.5 w-3.5 text-[#E8C55A]" />
            Unified Inventory &amp; Distribution Platform
          </p>

          <h2 className="mt-5 text-3xl font-extrabold leading-[1.18] tracking-tight text-white xl:text-4xl">
            Kendali Penuh Gudang Pusat, Produksi &amp; Seluruh Cabang dalam Satu ERP.
          </h2>
          <p className="mt-4 max-w-xl text-sm leading-relaxed text-slate-300">
            Pantau stok fisik <strong className="text-white">Gudang Pusat</strong>,{' '}
            <strong className="text-white">Stok In-Transit</strong> dalam perjalanan, hingga penerimaan GRN dan penjualan harian tiap{' '}
            <strong className="text-white">Gudang Cabang</strong> secara realtime dengan jejak audit PIC yang presisi.
          </p>

          {/* 3 Enterprise Modules */}
          <div className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[
              {
                icon: Boxes,
                title: 'Multi-Gudang & Safety Stock',
                desc: 'Ledger stok anti-minus, batas aman per barang, dan pelacakan In-Transit realtime.',
              },
              {
                icon: Clock,
                title: 'Produksi & Jam Batch',
                desc: 'Catat jam produksi, hasil bagus/reject QC, serta pemenuhan pesanan dari stok bebas.',
              },
              {
                icon: Truck,
                title: 'Distribusi & GRN Cabang',
                desc: 'Surat Jalan terverifikasi ACC cabang tujuan, laporan multi-sheet Excel, & chat tim.',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-2xl border border-slate-800/90 bg-slate-900/65 p-4 backdrop-blur-xs"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-800/90 text-[#E8C55A]">
                    <Icon className="h-4 w-4" />
                  </div>
                  <p className="mt-3 text-xs font-bold text-white">{item.title}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{item.desc}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bottom Enterprise Metrics & Security Strip */}
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4 border-t border-slate-800/90 pt-5 text-[11px] text-slate-400">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
              <ShieldCheck className="h-4 w-4 text-emerald-400" /> RBAC 4 Role Utama
            </span>
            <span className="text-slate-700">|</span>
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-slate-400" /> Audit Log Append-Only
            </span>
          </div>
          <span className="font-mono text-slate-500">CheeseOps ERP v2.4 · Asia/Jakarta</span>
        </div>
      </div>

      {/* RIGHT CORPORATE SIGN-IN SURFACE */}
      <div className="flex flex-1 flex-col justify-center bg-[#F8FAFC] px-5 py-8 sm:px-10">
        <div className="mx-auto w-full max-w-[440px]">
          {/* Mobile Brand Header */}
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <img
              src="/jcf-logo.png"
              alt="Jakarta Cheese Factory"
              className="h-12 w-12 rounded-xl border border-slate-200 bg-[#141414] object-cover shadow-sm"
            />
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-slate-900">
                Jakarta Cheese Factory
              </h1>
              <p className="text-xs text-slate-500">CheeseOps Enterprise ERP &amp; WMS</p>
            </div>
          </div>

          {/* Sign-In Card */}
          <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xl shadow-slate-900/5">
            <div className="h-1.5 w-full bg-gradient-to-r from-[#090F1D] via-[#D4AF37] to-[#090F1D]" />

            <div className="p-7 sm:p-8">
              <div className="mb-6">
                <p className="font-mono text-[11px] font-bold uppercase tracking-widest text-slate-400">
                  PORTAL OTENTIKASI INTERNAL
                </p>
                <h2 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-900">
                  Masuk ke Sistem ERP
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  Gunakan akun terdaftar (Master, Supervisor, Admin, atau Akun Cabang Daerah).
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-bold text-slate-700">
                    Email Perusahaan
                  </label>
                  <div className="relative mt-1.5">
                    <Mail className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                    <input
                      id="login-email"
                      type="email"
                      required
                      autoComplete="username"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="nama@jcf.internal"
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/50 py-2.5 pl-10 pr-3.5 text-sm font-medium text-slate-900 outline-none transition focus:border-slate-900 focus:bg-white focus:ring-2 focus:ring-slate-900/10"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="login-password" className="block text-xs font-bold text-slate-700">
                      Kata Sandi
                    </label>
                    <span className="text-[11px] text-slate-400">Sesi terenkripsi</span>
                  </div>
                  <div className="relative mt-1.5">
                    <Lock className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Masukkan kata sandi"
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/50 py-2.5 pl-10 pr-10 text-sm font-medium text-slate-900 outline-none transition focus:border-slate-900 focus:bg-white focus:ring-2 focus:ring-slate-900/10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-3 top-2.5 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      aria-label={showPassword ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-0.5 text-xs">
                  <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-slate-600">
                    <input
                      type="checkbox"
                      checked={rememberEmail}
                      onChange={(e) => setRememberEmail(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
                    />
                    Ingat email di perangkat ini
                  </label>
                  <span className="text-[11px] text-slate-400">Reset sandi via Master</span>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="group flex w-full items-center justify-center gap-2 rounded-xl bg-[#0B1220] px-4 py-3 text-sm font-bold text-white shadow-md shadow-slate-900/15 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span>{submitting ? 'Memverifikasi Kredensial...' : 'Masuk ke Portal ERP'}</span>
                  {!submitting && (
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  )}
                </button>
              </form>
            </div>
          </div>

          {/* Clean Collapsible 4-Role Quick Access Drawer */}
          {demoAccounts.length > 0 && (
            <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
              <button
                type="button"
                onClick={() => setDemoOpen((o) => !o)}
                className="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-slate-50"
              >
                <div>
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700">
                    Akses Cepat Uji Sistem (4 Role Utama)
                  </p>
                  <p className="text-[10px] text-slate-400">
                    Master · Supervisor · Admin · Masing-Masing Cabang
                  </p>
                </div>
                {demoOpen ? (
                  <ChevronUp className="h-4 w-4 text-slate-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400" />
                )}
              </button>

              {demoOpen && (
                <div className="space-y-3 border-t border-slate-100 p-4">
                  <div>
                    <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Gudang Pusat (Master, Supervisor, Admin)
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                      {centralAccounts.map((acc) => (
                        <button
                          key={acc.email}
                          type="button"
                          onClick={() => {
                            setEmail(acc.email);
                            setPassword('CheeseOps2026!');
                            setError(null);
                          }}
                          className="rounded-xl border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-left transition hover:border-slate-900 hover:bg-slate-100/80"
                        >
                          <p className="text-xs font-extrabold text-slate-900">
                            {acc.roles.map((r) => ROLE_LABELS[r]).join(', ')}
                          </p>
                          <p className="truncate font-mono text-[10px] text-slate-500">
                            {acc.email}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>

                  {branchAccounts.length > 0 && (
                    <div className="border-t border-slate-100 pt-2.5">
                      <p className="mb-1.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        <Store className="h-3 w-3" /> Portal Gudang Cabang / Daerah
                      </p>
                      <div className="grid grid-cols-2 gap-1.5">
                        {branchAccounts.map((acc) => (
                          <button
                            key={acc.email}
                            type="button"
                            onClick={() => {
                              setEmail(acc.email);
                              setPassword('CheeseOps2026!');
                              setError(null);
                            }}
                            className="rounded-xl border border-slate-200 bg-slate-50/60 px-2.5 py-2 text-left transition hover:border-slate-900 hover:bg-slate-100/70"
                          >
                            <p className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                              {acc.outlet_code && (
                                <span className="rounded bg-slate-900 px-1.5 py-0.2 font-mono text-[10px] font-bold text-white">
                                  {acc.outlet_code}
                                </span>
                              )}
                              <span className="truncate">
                                {acc.outlet_name?.replace(/^JCF\s+/i, '') ?? acc.full_name}
                              </span>
                            </p>
                            <p className="truncate font-mono text-[10px] text-slate-500">
                              {acc.email}
                            </p>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

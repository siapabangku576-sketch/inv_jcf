import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BarChart3,
  Boxes,
  Building2,
  ChefHat,
  ChevronRight,
  ClipboardList,
  Clock,
  Cookie,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  PackageCheck,
  Radio,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Store,
  Truck,
  UserCog,
  X,
} from 'lucide-react';
import {
  canAccessMenuRoute,
  ROLE_LABELS,
  type PermissionAction,
} from '@shared/types.ts';
import { formatJakartaDate, getJakartaDateParts } from '@shared/utils.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useRealtime } from '../context/RealtimeContext.tsx';
import { UserAvatar } from './UiPrimitives.tsx';

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  permission: PermissionAction;
  group: 'operasional' | 'master' | 'komunikasi';
  badgeCount?: number;
}

const ROUTE_TITLES: Record<string, { title: string; module: string }> = {
  '/': { title: 'Dashboard & Grafik Operasional', module: 'OVERVIEW' },
  '/outlet-portal': { title: 'Ringkasan Cabang / Toko Daerah', module: 'BRANCH PORTAL' },
  '/outlet-portal/receive': { title: 'Terima Barang Masuk (ACC Surat Jalan)', module: 'BRANCH PORTAL' },
  '/outlet-portal/request': { title: 'Minta Barang ke Pusat (PO)', module: 'BRANCH PORTAL' },
  '/outlet-portal/stock': { title: 'Stok Toko, Penjualan & Pengeluaran', module: 'BRANCH PORTAL' },
  '/branch-monitor': { title: 'Monitoring Gudang Besar & Toko Daerah', module: 'MULTI-BRANCH' },
  '/orders': { title: 'Pesanan Cabang & Pelacakan (PO)', module: 'FULFILLMENT' },
  '/production': { title: 'Batch Produksi & QC', module: 'PRODUCTION' },
  '/inventory': { title: 'Inventory & Ledger Gudang', module: 'WAREHOUSE' },
  '/shipments': { title: 'Surat Jalan & Dispatch (SJ)', module: 'LOGISTICS' },
  '/outlets': { title: 'Data Cabang / Outlet', module: 'MASTER DATA' },
  '/products': { title: 'Master SKU & Produk', module: 'MASTER DATA' },
  '/reports': { title: 'Laporan & Analitik Perusahaan', module: 'ANALYTICS' },
  '/chat': { title: 'Chat Internal Tim', module: 'COMMUNICATION' },
  '/profile': { title: 'Profil Akun Saya', module: 'ACCOUNT' },
  '/settings': { title: 'Pengaturan Role, Akun & Audit', module: 'ADMINISTRATION' },
};

function getWibClock(): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

export function Layout() {
  const { user, settings, logout, can } = useAuth();
  const { connected, onlineCount, unreadChatCount } = useRealtime();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [wibTime, setWibTime] = useState(getWibClock);
  const todayLabel = formatJakartaDate(getJakartaDateParts().isoDate);

  useEffect(() => {
    const id = setInterval(() => setWibTime(getWibClock()), 30_000);
    return () => clearInterval(id);
  }, []);

  const userRoles = user?.roles ?? [];
  const canOpenSettings =
    canAccessMenuRoute(userRoles, '/settings') &&
    (can('users:manage') || can('settings:manage'));
  const isMaster = userRoles.includes('master');
  const canEditProfile = can('profile:edit');

  const NAV_ITEMS: NavItem[] = [
    { to: '/outlet-portal', label: 'Ringkasan Cabang', icon: LayoutDashboard, permission: 'outlet:portal', group: 'operasional' },
    { to: '/outlet-portal/receive', label: 'Terima Barang', icon: PackageCheck, permission: 'outlet:portal', group: 'operasional' },
    { to: '/outlet-portal/request', label: 'Minta Barang (PO)', icon: ClipboardList, permission: 'outlet:portal', group: 'operasional' },
    { to: '/outlet-portal/stock', label: 'Penjualan & Pengeluaran', icon: ShoppingBag, permission: 'outlet:portal', group: 'operasional' },
    { to: '/', label: 'Dashboard Grafik', icon: LayoutDashboard, permission: 'dashboard:read', group: 'operasional' },
    { to: '/branch-monitor', label: 'Stok Gudang & Toko', icon: Building2, permission: 'branches:monitor', group: 'operasional' },
    { to: '/orders', label: 'Pesanan Cabang', icon: ClipboardList, permission: 'orders:read', group: 'operasional' },
    { to: '/production', label: 'Produksi & QC', icon: ChefHat, permission: 'production:read', group: 'operasional' },
    { to: '/inventory', label: 'Inventory Gudang', icon: Boxes, permission: 'inventory:read', group: 'operasional' },
    { to: '/shipments', label: 'Surat Jalan (SJ)', icon: Truck, permission: 'shipments:read', group: 'operasional' },
    { to: '/outlets', label: 'Data Outlet', icon: Store, permission: 'outlets:read_basic', group: 'master' },
    { to: '/products', label: 'Master SKU Produk', icon: Cookie, permission: 'products:read', group: 'master' },
    { to: '/reports', label: isMaster ? 'Laporan Master' : 'Laporan', icon: BarChart3, permission: 'reports:read', group: 'komunikasi' },
    { to: '/chat', label: 'Chat Tim', icon: MessageSquare, permission: 'chat:use', group: 'komunikasi', badgeCount: unreadChatCount },
  ];

  const visibleItems = NAV_ITEMS.filter(
    (item) => can(item.permission) && canAccessMenuRoute(userRoles, item.to)
  );
  const opItems = visibleItems.filter((i) => i.group === 'operasional');
  const masterItems = visibleItems.filter((i) => i.group === 'master');
  const commItems = visibleItems.filter((i) => i.group === 'komunikasi');

  const routeMeta = ROUTE_TITLES[location.pathname] ?? { title: 'CheeseOps WMS', module: 'SYSTEM' };

  const renderNavItem = (item: NavItem) => {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.to === '/' || item.to === '/outlet-portal'}
        onClick={() => setMobileOpen(false)}
        className={({ isActive }) =>
          `group relative flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-[13px] font-semibold transition ${
            isActive
              ? 'bg-blue-600/20 text-blue-300 ring-1 ring-blue-500/35 shadow-xs'
              : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
          }`
        }
      >
        {({ isActive }) => (
          <>
            {isActive && (
              <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-blue-400" />
            )}
            <span className="flex min-w-0 items-center gap-2.5">
              <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-blue-400' : 'text-slate-400 group-hover:text-slate-200'}`} />
              <span className="truncate">{item.label}</span>
            </span>
            {item.badgeCount && item.badgeCount > 0 ? (
              <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-emerald-500 px-1.5 font-mono text-[10px] font-bold text-slate-950">
                {item.badgeCount > 99 ? '99+' : item.badgeCount}
              </span>
            ) : null}
          </>
        )}
      </NavLink>
    );
  };

  const navContent = (
    <div className="flex h-full flex-col bg-[#0B1220] text-slate-100">
      {/* WMS Company Brand Header */}
      <div className="flex items-center gap-3 border-b border-slate-800/90 px-4 py-4">
        <img
          src="/jcf-logo.png"
          alt="Jakarta Cheese Factory"
          className="h-10 w-10 shrink-0 rounded-lg border border-slate-700/80 bg-[#141414] object-cover"
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-sm font-extrabold tracking-tight text-white">
              CheeseOps
            </p>
            <span className="rounded bg-slate-800 px-1.5 py-0.2 font-mono text-[9px] font-bold tracking-wider text-slate-300 ring-1 ring-slate-700">
              WMS
            </span>
          </div>
          <p className="truncate text-[11px] font-medium text-slate-400">
            {settings?.company_name || 'Jakarta Cheese Factory'}
          </p>
        </div>
      </div>

      {/* Site Identifier Pill */}
      <div className="mx-3 mt-3 flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-[10px]">
        <span className="flex items-center gap-1.5 font-semibold text-slate-400">
          {user?.outlet_code ? (
            <>
              <Store className="h-3 w-3 text-slate-400" /> CABANG: {user.outlet_code}
            </>
          ) : (
            <>
              <Building2 className="h-3 w-3 text-slate-400" /> SITE: CENTRAL-JKT
            </>
          )}
        </span>
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="Lokasi Aktif" />
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Menu utama WMS">
        {opItems.length > 0 && (
          <div className="space-y-1">
            <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Operasional WMS
            </p>
            {opItems.map(renderNavItem)}
          </div>
        )}

        {masterItems.length > 0 && (
          <div className="space-y-1">
            <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Data Master
            </p>
            {masterItems.map(renderNavItem)}
          </div>
        )}

        {commItems.length > 0 && (
          <div className="space-y-1">
            <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-slate-500">
              Laporan & Komunikasi
            </p>
            {commItems.map(renderNavItem)}
          </div>
        )}

        <div className="space-y-1 border-t border-slate-800/80 pt-3">
          <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-slate-500">
            Akun & Kontrol
          </p>
          <NavLink
            to="/profile"
            onClick={() => setMobileOpen(false)}
            className={({ isActive }) =>
              `group relative flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] font-semibold transition ${
                isActive
                  ? 'bg-blue-600/20 text-blue-300 ring-1 ring-blue-500/35'
                  : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
              }`
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-blue-400" />
                )}
                <UserCog
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-blue-400' : 'text-slate-400 group-hover:text-slate-200'
                  }`}
                />
                <span className="truncate">{canEditProfile ? 'Profil Saya' : 'Info Akun (Viewer)'}</span>
              </>
            )}
          </NavLink>

          {canOpenSettings && (
            <NavLink
              to="/settings"
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `group relative flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] font-semibold transition ${
                  isActive
                    ? 'bg-blue-600/20 text-blue-300 ring-1 ring-blue-500/35'
                    : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-blue-400" />
                  )}
                  {isMaster ? (
                    <ShieldCheck
                      className={`h-4 w-4 shrink-0 ${
                        isActive ? 'text-blue-400' : 'text-slate-400 group-hover:text-slate-200'
                      }`}
                    />
                  ) : (
                    <Settings
                      className={`h-4 w-4 shrink-0 ${
                        isActive ? 'text-blue-400' : 'text-slate-400 group-hover:text-slate-200'
                      }`}
                    />
                  )}
                  <span className="truncate">{isMaster ? 'Master & Role' : 'Pengaturan & Role'}</span>
                </>
              )}
            </NavLink>
          )}
        </div>
      </nav>

      {/* Sidebar User Card */}
      <div className="border-t border-slate-800/90 p-3.5">
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3">
          <Link
            to="/profile"
            onClick={() => setMobileOpen(false)}
            className="group flex items-center gap-2.5"
          >
            <UserAvatar
              name={user?.full_name ?? 'User'}
              avatarUrl={user?.avatar_url}
              size="sm"
              isOnline={connected}
              showPresence
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-bold text-slate-100 transition group-hover:text-blue-300">
                {user?.full_name}
              </p>
              <p className="truncate font-mono text-[10px] text-slate-400">{user?.email}</p>
            </div>
          </Link>
          <div className="mt-2 flex flex-wrap gap-1">
            {user?.roles.map((r) => (
              <span
                key={r}
                className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 ring-1 ring-slate-700/80"
              >
                {ROLE_LABELS[r]}
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/50 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" /> Keluar Sesi
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#F1F5F9]">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden w-64 shrink-0 bg-[#0B1220] shadow-xl lg:block">
        <div className="sticky top-0 h-screen">{navContent}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-64 bg-[#0B1220] shadow-2xl">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 rounded-lg p-1 text-slate-400 hover:text-white"
              aria-label="Tutup menu"
            >
              <X className="h-5 w-5" />
            </button>
            {navContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-slate-200/90 bg-white/95 px-4 py-3 shadow-2xs backdrop-blur-md lg:px-7">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-100 lg:hidden"
              aria-label="Buka menu navigasi"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <span className="text-blue-600">WMS</span>
                <ChevronRight className="h-3 w-3" />
                <span>{routeMeta.module}</span>
              </div>
              <p className="truncate text-sm font-extrabold text-slate-900">
                {routeMeta.title}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Live Jakarta WIB Clock */}
            <div className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 md:inline-flex">
              <Clock className="h-3.5 w-3.5 text-slate-500" />
              <span className="font-medium">{todayLabel}</span>
              <span className="text-slate-300">·</span>
              <span className="font-mono font-bold text-slate-900">{wibTime} WIB</span>
            </div>

            <Link
              to="/chat"
              className="relative inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
            >
              <MessageSquare className="h-3.5 w-3.5 text-slate-500" />
              <span className="hidden sm:inline">Chat</span>
              {unreadChatCount > 0 && (
                <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-600 px-1 font-mono text-[10px] font-bold text-white">
                  {unreadChatCount}
                </span>
              )}
            </Link>

            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold ${
                connected
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
              }`}
              title="Sinkronisasi realtime otomatis tanpa refresh antar akun"
            >
              <Radio className={`h-3.5 w-3.5 ${connected ? 'text-emerald-600 animate-pulse' : 'text-amber-600'}`} />
              <span className="hidden sm:inline">
                {connected ? `Live · ${onlineCount} Online` : 'Menghubungkan...'}
              </span>
              <span className="sm:hidden">{connected ? `${onlineCount} On` : '...'}</span>
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 lg:px-7">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

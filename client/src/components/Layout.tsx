import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BarChart3,
  Boxes,
  Building2,
  ChefHat,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Coins,
  Cookie,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  PackageCheck,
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
  '/outlet-portal/opname': { title: 'Stock Opname (SO) Cabang', module: 'BRANCH PORTAL' },
  '/branch-monitor': { title: 'Monitoring Gudang Besar & Toko Daerah', module: 'MULTI-BRANCH' },
  '/orders': { title: 'Pesanan Cabang & Pelacakan (PO)', module: 'FULFILLMENT' },
  '/production': { title: 'Batch Produksi & QC', module: 'PRODUCTION' },
  '/raw-materials': { title: 'Bahan Baku, Resep (BOM) & HPP Rupiah', module: 'RAW MATERIALS' },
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
  const { connected, unreadChatCount } = useRealtime();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [wibTime, setWibTime] = useState(getWibClock);
  const todayLabel = formatJakartaDate(getJakartaDateParts().isoDate);

  useEffect(() => {
    const id = setInterval(() => setWibTime(getWibClock()), 30_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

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
    { to: '/outlet-portal/opname', label: 'Stock Opname (SO)', icon: ClipboardCheck, permission: 'outlet:portal', group: 'operasional' },
    { to: '/', label: 'Dashboard Grafik', icon: LayoutDashboard, permission: 'dashboard:read', group: 'operasional' },
    { to: '/branch-monitor', label: 'Stok Gudang & Toko', icon: Building2, permission: 'branches:monitor', group: 'operasional' },
    { to: '/orders', label: 'Pesanan Cabang', icon: ClipboardList, permission: 'orders:read', group: 'operasional' },
    { to: '/production', label: 'Produksi & QC', icon: ChefHat, permission: 'production:read', group: 'operasional' },
    { to: '/raw-materials', label: 'Bahan Baku & HPP', icon: Coins, permission: 'inventory:read', group: 'operasional' },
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
          `group relative flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[13px] font-semibold transition-colors duration-150 ${
            isActive
              ? 'bg-[#2A211A] text-[#FAF7F2] ring-1 ring-[#3D332B]'
              : 'text-[#C8BEB3] hover:bg-[#231D18] hover:text-[#FAF7F2]'
          }`
        }
      >
        {({ isActive }) => (
          <>
            {isActive && (
              <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[#C9921A]" />
            )}
            <span className="flex min-w-0 items-center gap-2.5">
              <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#C9921A]' : 'text-[#9A8F82] group-hover:text-[#E2C27A]'}`} />
              <span className="truncate">{item.label}</span>
            </span>
            {item.badgeCount && item.badgeCount > 0 ? (
              <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[#C9921A] px-1.5 font-mono text-[10px] font-bold text-[#1A1613]">
                {item.badgeCount > 99 ? '99+' : item.badgeCount}
              </span>
            ) : null}
          </>
        )}
      </NavLink>
    );
  };

  const navContent = (
    <div className="flex h-full flex-col bg-[#1A1613] text-[#FAF7F2]">
      <div className="flex items-center gap-3 border-b border-[#2A211A] px-4 py-4">
        <img
          src="/jcf-logo.png"
          alt="Jakarta Cheese Factory"
          className="h-9 w-9 shrink-0 rounded-lg border border-[#3D332B] bg-[#14110F] object-cover"
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-sm font-bold tracking-tight text-[#FAF7F2]">
              CheeseOps
            </p>
            <span className="rounded bg-[#2A211A] px-1.5 py-0.2 font-mono text-[9px] font-semibold tracking-wider text-[#E2C27A] ring-1 ring-[#3D332B]">
              WMS
            </span>
          </div>
          <p className="truncate text-[11px] font-medium text-[#A69B8F]">
            {settings?.company_name || 'Jakarta Cheese Factory'}
          </p>
        </div>
      </div>

      <div className="mx-3 mt-3 flex items-center justify-between rounded-lg border border-[#2A211A] bg-[#231D18] px-3 py-1.5 text-[10px]">
        <span className="flex items-center gap-1.5 font-semibold text-[#D6CEC4]">
          {user?.outlet_code ? (
            <>
              <Store className="h-3 w-3 text-[#C9921A]" /> CABANG: {user.outlet_code}
            </>
          ) : (
            <>
              <Building2 className="h-3 w-3 text-[#C9921A]" /> SITE: CENTRAL-JKT
            </>
          )}
        </span>
        <span className="h-1.5 w-1.5 rounded-full bg-[#C9921A]" title="Lokasi Aktif" />
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Menu utama WMS">
        {opItems.length > 0 && (
          <div className="space-y-0.5">
            <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#8F8478]">
              Operasional WMS
            </p>
            {opItems.map(renderNavItem)}
          </div>
        )}

        {masterItems.length > 0 && (
          <div className="space-y-0.5">
            <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#8F8478]">
              Data Master
            </p>
            {masterItems.map(renderNavItem)}
          </div>
        )}

        {commItems.length > 0 && (
          <div className="space-y-0.5">
            <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#8F8478]">
              Laporan & Komunikasi
            </p>
            {commItems.map(renderNavItem)}
          </div>
        )}

        <div className="space-y-0.5 border-t border-[#2A211A] pt-3">
          <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#8F8478]">
            Akun & Kontrol
          </p>
          <NavLink
            to="/profile"
            onClick={() => setMobileOpen(false)}
            className={({ isActive }) =>
              `group relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-semibold transition-colors duration-150 ${
                isActive
                  ? 'bg-[#2A211A] text-[#FAF7F2] ring-1 ring-[#3D332B]'
                  : 'text-[#C8BEB3] hover:bg-[#231D18] hover:text-[#FAF7F2]'
              }`
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[#C9921A]" />
                )}
                <UserCog
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-[#C9921A]' : 'text-[#9A8F82] group-hover:text-[#E2C27A]'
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
                `group relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-semibold transition-colors duration-150 ${
                  isActive
                    ? 'bg-[#2A211A] text-[#FAF7F2] ring-1 ring-[#3D332B]'
                    : 'text-[#C8BEB3] hover:bg-[#231D18] hover:text-[#FAF7F2]'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[#C9921A]" />
                  )}
                  {isMaster ? (
                    <ShieldCheck
                      className={`h-4 w-4 shrink-0 ${
                        isActive ? 'text-[#C9921A]' : 'text-[#9A8F82] group-hover:text-[#E2C27A]'
                      }`}
                    />
                  ) : (
                    <Settings
                      className={`h-4 w-4 shrink-0 ${
                        isActive ? 'text-[#C9921A]' : 'text-[#9A8F82] group-hover:text-[#E2C27A]'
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

      <div className="border-t border-[#2A211A] p-3.5">
        <div className="rounded-lg border border-[#2A211A] bg-[#231D18] p-3">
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
              <p className="truncate text-xs font-bold text-[#FAF7F2] transition-colors group-hover:text-[#E2C27A]">
                {user?.full_name}
              </p>
              <p className="truncate font-mono text-[10px] text-[#A69B8F]">{user?.email}</p>
            </div>
          </Link>
          <div className="mt-2 flex flex-wrap gap-1">
            {user?.roles.map((r) => (
              <span
                key={r}
                className="inline-flex items-center gap-1 rounded bg-[#2A211A] px-1.5 py-0.5 text-[10px] font-semibold text-[#E2C27A] ring-1 ring-[#3D332B]"
              >
                {ROLE_LABELS[r]}
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#3D332B] bg-[#1A1613] px-2.5 py-1.5 text-xs font-semibold text-[#D6CEC4] transition-colors hover:border-[#C9921A] hover:text-[#FAF7F2]"
          >
            <LogOut className="h-3.5 w-3.5" /> Keluar Sesi
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-[#F4EFE8] print:h-auto print:overflow-visible">
      <aside className="no-print hidden h-screen w-64 shrink-0 border-r border-[#2A211A] bg-[#1A1613] lg:block">
        <div className="h-full">{navContent}</div>
      </aside>

      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div
            className="wms-backdrop-enter fixed inset-0 bg-[#1A1613]/65"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-64 bg-[#1A1613] border-r border-[#2A211A]">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 rounded-lg p-1 text-[#A69B8F] hover:text-[#FAF7F2]"
              aria-label="Tutup menu"
            >
              <X className="h-5 w-5" />
            </button>
            {navContent}
          </aside>
        </div>
      )}

      <div className="flex h-screen min-w-0 flex-1 flex-col overflow-hidden print:h-auto print:overflow-visible">
        <header className="no-print z-20 flex shrink-0 items-center justify-between gap-3 border-b border-[#DDD4C7] bg-[#FAF7F2] px-4 py-3 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-expanded={mobileOpen}
              className="rounded-lg border border-[#DDD4C7] bg-white p-2 text-[#1E1A16] transition-colors hover:bg-[#ECE5DC] lg:hidden"
              aria-label="Buka menu navigasi"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#7A7065]">
                <span className="text-[#8E640E]">JCF WMS</span>
                <ChevronRight className="h-3 w-3" />
                <span>{routeMeta.module}</span>
              </div>
              <p className="truncate text-[15px] font-bold tracking-tight text-[#1E1A16]">
                {routeMeta.title}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden items-center gap-1.5 rounded-lg border border-[#DDD4C7] bg-white px-3 py-1.5 text-xs text-[#5E564C] md:inline-flex">
              <Clock className="h-3.5 w-3.5 text-[#8E640E]" />
              <span className="font-medium">{todayLabel}</span>
              <span className="text-[#DDD4C7]">/</span>
              <span className="font-mono font-semibold text-[#1E1A16]">{wibTime} WIB</span>
            </div>

            <Link
              to="/chat"
              className="relative inline-flex items-center gap-1.5 rounded-lg border border-[#DDD4C7] bg-white px-3 py-1.5 text-xs font-semibold text-[#1E1A16] transition-colors hover:border-[#C9921A] hover:bg-[#FAF7F2]"
            >
              <MessageSquare className="h-3.5 w-3.5 text-[#8E640E]" />
              <span className="hidden sm:inline">Chat</span>
              {unreadChatCount > 0 && (
                <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#1E1A16] px-1 font-mono text-[10px] font-semibold text-[#F4D078]">
                  {unreadChatCount}
                </span>
              )}
            </Link>
          </div>
        </header>

        <div className="flex-1 overflow-y-scroll [scrollbar-gutter:stable] print:overflow-visible">
          <main
            key={location.pathname}
            className="mx-auto w-full max-w-[1400px] px-4 py-6 lg:px-8"
          >
            <Outlet />
          </main>
        </div>

        <footer className="no-print z-30 flex shrink-0 justify-center border-t border-[#DDD4C7] bg-[#FFFFFF] px-4 py-2.5">
          <a
            href="https://daysheet.id"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-full border border-[#DDD4C7] bg-[#FAF7F2] px-4 py-1.5 text-[11px] font-semibold text-[#5E564C] transition-colors hover:border-[#C9921A] hover:text-[#1E1A16]"
            title="Kunjungi website resmi DaySheet.id"
          >
            <img
              src="/daysheet-logo.png"
              alt="DaySheet.id"
              className="h-5 w-5 rounded-full border border-[#DDD4C7] bg-white object-contain p-0.5"
            />
            <span>
              Copyright &copy; {new Date().getFullYear()} by{' '}
              <strong className="font-bold text-teal-800 underline-offset-2 hover:underline">
                DaySheet.id
              </strong>
            </span>
          </a>
        </footer>
      </div>
    </div>
  );
}

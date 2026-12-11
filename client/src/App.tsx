import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { canAccessMenuRoute } from '@shared/types.ts';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { RealtimeProvider } from './context/RealtimeContext.tsx';
import { ToastProvider } from './components/UiPrimitives.tsx';
import { DaySheetLoader } from './components/DaySheetLoader.tsx';
import { Layout } from './components/Layout.tsx';
import { LoginPage } from './pages/LoginPage.tsx';

// Code-split route chunks for fast initial load & lightweight memory footprint
const DashboardPage = lazy(() => import('./pages/DashboardPage.tsx').then((m) => ({ default: m.DashboardPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage.tsx').then((m) => ({ default: m.OrdersPage })));
const ProductionPage = lazy(() => import('./pages/ProductionPage.tsx').then((m) => ({ default: m.ProductionPage })));
const InventoryPage = lazy(() => import('./pages/InventoryPage.tsx').then((m) => ({ default: m.InventoryPage })));
const ShipmentsPage = lazy(() => import('./pages/ShipmentsPage.tsx').then((m) => ({ default: m.ShipmentsPage })));
const OutletsPage = lazy(() => import('./pages/OutletsPage.tsx').then((m) => ({ default: m.OutletsPage })));
const ProductsPage = lazy(() => import('./pages/ProductsPage.tsx').then((m) => ({ default: m.ProductsPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage.tsx').then((m) => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })));
const ChatPage = lazy(() => import('./pages/ChatPage.tsx').then((m) => ({ default: m.ChatPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage.tsx').then((m) => ({ default: m.ProfilePage })));
const OutletPortalPage = lazy(() => import('./pages/OutletPortalPage.tsx').then((m) => ({ default: m.OutletPortalPage })));
const BranchMonitorPage = lazy(() => import('./pages/BranchMonitorPage.tsx').then((m) => ({ default: m.BranchMonitorPage })));
const RawMaterialsPage = lazy(() => import('./pages/RawMaterialsPage.tsx').then((m) => ({ default: m.RawMaterialsPage })));

function PageLoader() {
  return (
    <div className="flex min-h-[260px] items-center justify-center text-xs font-semibold text-zinc-400">
      Memuat modul CheeseOps...
    </div>
  );
}

function AuthenticatedRoutes() {
  const { user, loading, postLoginLoading, finishPostLoginLoading, can } = useAuth();

  if (loading) {
    return <DaySheetLoader indeterminate />;
  }

  if (!user) {
    return <LoginPage />;
  }

  const isOutletOnly = can('outlet:portal') && !can('dashboard:read');
  const homeRoute = isOutletOnly ? '/outlet-portal' : '/';

  const guard = (route: string, element: React.ReactElement) =>
    canAccessMenuRoute(user.roles, route) ? element : <Navigate to={homeRoute} replace />;

  return (
    <RealtimeProvider>
      {postLoginLoading && (
        <DaySheetLoader
          userName={user.full_name}
          onComplete={finishPostLoginLoading}
        />
      )}
      <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route element={<Layout />}>
          <Route
            path="/"
            element={isOutletOnly ? <Navigate to="/outlet-portal" replace /> : <DashboardPage />}
          />
          <Route
            path="/outlet-portal"
            element={
              can('outlet:portal') && canAccessMenuRoute(user.roles, '/outlet-portal') ? (
                <OutletPortalPage section="overview" />
              ) : (
                <Navigate to={homeRoute} replace />
              )
            }
          />
          <Route
            path="/outlet-portal/receive"
            element={
              can('outlet:portal') && canAccessMenuRoute(user.roles, '/outlet-portal/receive') ? (
                <OutletPortalPage section="receive" />
              ) : (
                <Navigate to={homeRoute} replace />
              )
            }
          />
          <Route
            path="/outlet-portal/request"
            element={
              can('outlet:portal') && canAccessMenuRoute(user.roles, '/outlet-portal/request') ? (
                <OutletPortalPage section="request" />
              ) : (
                <Navigate to={homeRoute} replace />
              )
            }
          />
          <Route
            path="/outlet-portal/stock"
            element={
              can('outlet:portal') && canAccessMenuRoute(user.roles, '/outlet-portal/stock') ? (
                <OutletPortalPage section="stock" />
              ) : (
                <Navigate to={homeRoute} replace />
              )
            }
          />
          <Route
            path="/outlet-portal/opname"
            element={
              can('outlet:portal') && canAccessMenuRoute(user.roles, '/outlet-portal/opname') ? (
                <OutletPortalPage section="opname" />
              ) : (
                <Navigate to={homeRoute} replace />
              )
            }
          />
          <Route
            path="/branch-monitor"
            element={
              can('branches:monitor') && canAccessMenuRoute(user.roles, '/branch-monitor') ? (
                <BranchMonitorPage />
              ) : (
                <Navigate to={homeRoute} replace />
              )
            }
          />
          <Route path="/orders" element={guard('/orders', <OrdersPage />)} />
          <Route path="/production" element={guard('/production', <ProductionPage />)} />
          <Route path="/raw-materials" element={guard('/raw-materials', <RawMaterialsPage />)} />
          <Route path="/inventory" element={guard('/inventory', <InventoryPage />)} />
          <Route path="/shipments" element={guard('/shipments', <ShipmentsPage />)} />
          <Route path="/outlets" element={guard('/outlets', <OutletsPage />)} />
          <Route path="/products" element={guard('/products', <ProductsPage />)} />
          <Route path="/reports" element={guard('/reports', <ReportsPage />)} />
          <Route path="/chat" element={guard('/chat', <ChatPage />)} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route
            path="/settings"
            element={
              canAccessMenuRoute(user.roles, '/settings') &&
              (can('users:manage') || can('settings:manage')) ? (
                <SettingsPage />
              ) : (
                <Navigate to={homeRoute} replace />
              )
            }
          />
          <Route path="*" element={<Navigate to={homeRoute} replace />} />
        </Route>
      </Routes>
      </Suspense>
    </RealtimeProvider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <AuthenticatedRoutes />
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

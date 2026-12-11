import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { canAccessMenuRoute } from '@shared/types.ts';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { RealtimeProvider } from './context/RealtimeContext.tsx';
import { ToastProvider } from './components/UiPrimitives.tsx';
import { Layout } from './components/Layout.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { OrdersPage } from './pages/OrdersPage.tsx';
import { ProductionPage } from './pages/ProductionPage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { ShipmentsPage } from './pages/ShipmentsPage.tsx';
import { OutletsPage } from './pages/OutletsPage.tsx';
import { ProductsPage } from './pages/ProductsPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { ChatPage } from './pages/ChatPage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';
import { OutletPortalPage } from './pages/OutletPortalPage.tsx';
import { BranchMonitorPage } from './pages/BranchMonitorPage.tsx';

function AuthenticatedRoutes() {
  const { user, loading, can } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F1F5F9] text-sm font-semibold text-slate-500">
        Memverifikasi sesi CheeseOps...
      </div>
    );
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

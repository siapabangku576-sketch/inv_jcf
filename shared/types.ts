// Shared domain types, enums, RBAC permissions, status calculation, and safe CSV/date utilities

export const APP_ROLES = [
  'master',
  'admin',
  'supervisor',
  'production',
  'warehouse',
  'shipping',
  'outlet',
  'viewer',
] as const;

export type AppRole = (typeof APP_ROLES)[number];

/**
 * 4 Core ERP/WMS Roles displayed across Login, Role Selector & Account Creation:
 * Master, Supervisor, Admin (Operasional Gudang Pusat), and Cabang / Toko Daerah.
 */
export const PRIMARY_ROLES = ['master', 'supervisor', 'admin', 'outlet'] as const;
export type PrimaryRole = (typeof PRIMARY_ROLES)[number];

export const ROLE_LABELS: Record<AppRole, string> = {
  master: 'Master',
  admin: 'Admin',
  supervisor: 'Supervisor',
  production: 'Produksi',
  warehouse: 'Gudang',
  shipping: 'Pengiriman',
  outlet: 'Cabang / Toko',
  viewer: 'Viewer',
};

export type DocumentType = 'PO' | 'SJ';

export type ShipmentStatus = 'draft' | 'dispatched' | 'delivered' | 'cancelled';

export type InventoryMovementType =
  | 'opening'
  | 'production_good'
  | 'shipment'
  | 'adjustment_in'
  | 'adjustment_out'
  | 'return_in'
  | 'return_out'
  | 'correction';

export type ProductionBatchStatus = 'draft' | 'posted' | 'voided';

export type OrderOperationalStatus =
  | 'Menunggu produksi'
  | 'Produksi'
  | 'Siap dikirim'
  | 'Parsial'
  | 'Terkirim'
  | 'Dibatalkan';

export type StockHealthStatus = 'AMAN' | 'MENIPIS' | 'HABIS';

export type PermissionAction =
  | 'dashboard:read'
  | 'outlets:read_basic'
  | 'outlets:read_contact'
  | 'outlets:write'
  | 'products:read'
  | 'products:write'
  | 'orders:read'
  | 'orders:write'
  | 'orders:cancel'
  | 'orders:fulfill_stock'
  | 'production:read'
  | 'production:write'
  | 'production:allocate'
  | 'inventory:read'
  | 'inventory:adjust'
  | 'inventory:approve_adjustment'
  | 'shipments:read'
  | 'shipments:write'
  | 'shipments:dispatch'
  | 'reports:read'
  | 'reports:export'
  | 'reports:database_export'
  | 'audit:read'
  | 'users:manage'
  | 'settings:manage'
  | 'profile:edit'
  | 'chat:use'
  | 'outlet:portal'
  | 'branches:monitor'
  | 'branch_accounts:create'
  | 'master:manage_users'
  | 'master:edit_any_data'
  | 'master:full_reports';

export const ROLE_PERMISSIONS: Record<AppRole, readonly PermissionAction[]> = {
  master: [
    'dashboard:read',
    'outlets:read_basic',
    'outlets:read_contact',
    'outlets:write',
    'products:read',
    'products:write',
    'orders:read',
    'orders:write',
    'orders:cancel',
    'orders:fulfill_stock',
    'production:read',
    'production:write',
    'production:allocate',
    'inventory:read',
    'inventory:adjust',
    'inventory:approve_adjustment',
    'shipments:read',
    'shipments:write',
    'shipments:dispatch',
    'reports:read',
    'reports:export',
    'reports:database_export',
    'audit:read',
    'users:manage',
    'settings:manage',
    'profile:edit',
    'chat:use',
    'branches:monitor',
    'branch_accounts:create',
    'master:manage_users',
    'master:edit_any_data',
    'master:full_reports',
  ],
  admin: [
    'dashboard:read',
    'outlets:read_basic',
    'outlets:read_contact',
    'outlets:write',
    'products:read',
    'products:write',
    'orders:read',
    'orders:write',
    'orders:cancel',
    'orders:fulfill_stock',
    'production:read',
    'production:write',
    'production:allocate',
    'inventory:read',
    'inventory:adjust',
    'inventory:approve_adjustment',
    'shipments:read',
    'shipments:write',
    'shipments:dispatch',
    'reports:read',
    'reports:export',
    'profile:edit',
    'chat:use',
  ],
  supervisor: [
    'dashboard:read',
    'outlets:read_basic',
    'outlets:read_contact',
    'outlets:write',
    'products:read',
    'products:write',
    'orders:read',
    'orders:write',
    'orders:cancel',
    'orders:fulfill_stock',
    'production:read',
    'production:write',
    'production:allocate',
    'inventory:read',
    'inventory:adjust',
    'inventory:approve_adjustment',
    'shipments:read',
    'shipments:write',
    'shipments:dispatch',
    'reports:read',
    'reports:export',
    'reports:database_export',
    'audit:read',
    'users:manage',
    'settings:manage',
    'branches:monitor',
    'branch_accounts:create',
    'profile:edit',
    'chat:use',
  ],
  production: [
    'dashboard:read',
    'outlets:read_basic',
    'products:read',
    'orders:read',
    'orders:fulfill_stock',
    'production:read',
    'production:write',
    'production:allocate',
    'inventory:read',
    'reports:read',
    'profile:edit',
    'chat:use',
  ],
  warehouse: [
    'dashboard:read',
    'outlets:read_basic',
    'products:read',
    'orders:read',
    'orders:fulfill_stock',
    'production:read',
    'production:allocate',
    'inventory:read',
    'inventory:adjust',
    'shipments:read',
    'shipments:write',
    'reports:read',
    'reports:export',
    'profile:edit',
    'chat:use',
  ],
  shipping: [
    'dashboard:read',
    'outlets:read_basic',
    'outlets:read_contact',
    'products:read',
    'orders:read',
    'inventory:read',
    'shipments:read',
    'shipments:write',
    'shipments:dispatch',
    'reports:read',
    'reports:export',
    'profile:edit',
    'chat:use',
  ],
  outlet: [
    'outlet:portal',
    'products:read',
    'outlets:read_basic',
    'profile:edit',
    'chat:use',
  ],
  viewer: [
    'dashboard:read',
    'outlets:read_basic',
    'products:read',
    'orders:read',
    'production:read',
    'inventory:read',
    'shipments:read',
    'reports:read',
    'chat:use',
  ],
};

export function hasPermission(roles: readonly AppRole[], action: PermissionAction): boolean {
  return roles.some((role) => ROLE_PERMISSIONS[role]?.includes(action));
}

/**
 * Focused sidebar/page menu routes per role so each account stays focused
 * on menus relevant to its operational duties. Role & Settings management
 * ('/settings') is strictly limited to 'master' and 'supervisor'.
 */
export const ROLE_MENU_ROUTES: Record<AppRole, readonly string[]> = {
  master: [
    '/',
    '/orders',
    '/production',
    '/raw-materials',
    '/inventory',
    '/shipments',
    '/branch-monitor',
    '/outlets',
    '/products',
    '/reports',
    '/chat',
    '/profile',
    '/settings',
  ],
  supervisor: [
    '/',
    '/orders',
    '/production',
    '/raw-materials',
    '/inventory',
    '/shipments',
    '/branch-monitor',
    '/outlets',
    '/products',
    '/reports',
    '/chat',
    '/profile',
    '/settings',
  ],
  admin: [
    '/',
    '/orders',
    '/production',
    '/raw-materials',
    '/inventory',
    '/shipments',
    '/outlets',
    '/products',
    '/reports',
    '/chat',
    '/profile',
  ],
  production: ['/', '/orders', '/production', '/raw-materials', '/inventory', '/chat', '/profile'],
  warehouse: ['/', '/orders', '/raw-materials', '/inventory', '/shipments', '/products', '/chat', '/profile'],
  shipping: ['/', '/orders', '/shipments', '/outlets', '/chat', '/profile'],
  outlet: [
    '/outlet-portal',
    '/outlet-portal/receive',
    '/outlet-portal/request',
    '/outlet-portal/stock',
    '/outlet-portal/opname',
    '/chat',
    '/profile',
  ],
  viewer: ['/', '/orders', '/raw-materials', '/inventory', '/reports', '/chat', '/profile'],
};

export function canAccessMenuRoute(roles: readonly AppRole[], route: string): boolean {
  return roles.some((role) => ROLE_MENU_ROUTES[role]?.includes(route));
}

export type AccountApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface UserProfile {
  user_id: string;
  email: string;
  full_name: string;
  phone: string | null;
  department: string | null;
  bio: string | null;
  avatar_url: string | null;
  outlet_id: string | null;
  outlet_code?: string | null;
  outlet_name?: string | null;
  is_active: boolean;
  approval_status?: AccountApprovalStatus;
  requested_role?: AppRole | null;
  rejection_reason?: string | null;
  roles: AppRole[];
  mfa_enabled: boolean;
  is_online?: boolean;
  last_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserDirectoryItem {
  user_id: string;
  full_name: string;
  email: string;
  roles: AppRole[];
  department: string | null;
  avatar_url: string | null;
  outlet_id: string | null;
  outlet_code?: string | null;
  outlet_name?: string | null;
  is_active: boolean;
  is_online: boolean;
  last_seen_at: string | null;
}

export interface Outlet {
  id: string;
  code: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  address: string | null;
  area: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  created_by: string;
  created_by_name?: string;
  created_by_role?: string;
  updated_by?: string | null;
  updated_by_name?: string | null;
  updated_at: string;
}

export interface ProductCategory {
  id: string;
  name: string;
  is_active: boolean;
  created_at: string;
}

export interface Product {
  id: string;
  sku: string | null;
  name: string;
  category_id: string | null;
  category_name?: string | null;
  base_unit: string;
  minimum_stock: number;
  branch_minimum_stock?: number;
  image_url?: string | null;
  sort_order: number;
  is_active: boolean;
  created_at: string;
  created_by: string;
  created_by_name?: string;
  created_by_role?: string;
  updated_by?: string | null;
  updated_by_name?: string | null;
  updated_at: string;
}

export interface OrderItemProgress {
  id: string;
  order_id: string;
  product_id: string;
  product_name: string;
  product_sku: string | null;
  ordered_qty: number;
  unit_snapshot: string;
  notes: string | null;
  allocated_good_qty: number;
  allocated_from_production_qty?: number;
  allocated_from_stock_qty?: number;
  available_free_stock?: number;
  shipped_qty: number;
  remaining_production: number;
  remaining_ship: number;
  created_at: string;
}

export interface StockOrderAllocation {
  id: string;
  product_id: string;
  product_name?: string;
  order_id: string;
  order_no?: string;
  order_item_id: string;
  qty: number;
  notes: string | null;
  created_at: string;
  created_by: string;
  created_by_name?: string;
}

export type OrderTimelineEventType =
  | 'order_created'
  | 'order_updated'
  | 'stock_allocated'
  | 'production_allocated'
  | 'shipment_created'
  | 'shipment_dispatched'
  | 'shipment_delivered'
  | 'shipment_cancelled'
  | 'order_cancelled';

export interface OrderTimelineEvent {
  id: string;
  type: OrderTimelineEventType;
  title: string;
  description: string;
  timestamp: string;
  actor_name: string;
  actor_role?: string;
  ref_no?: string | null;
}

export interface OrderWithProgress {
  id: string;
  order_no: string;
  outlet_id: string;
  outlet_code: string;
  outlet_name: string;
  order_date: string;
  requested_delivery_date: string | null;
  notes: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  created_at: string;
  created_by: string;
  created_by_name?: string;
  created_by_role?: string;
  order_source?: 'branch' | 'central';
  updated_by?: string | null;
  updated_by_name?: string | null;
  updated_at: string;
  status: OrderOperationalStatus;
  total_ordered_qty: number;
  total_allocated_qty: number;
  total_shipped_qty: number;
  total_remaining_production: number;
  total_remaining_ship: number;
  items: OrderItemProgress[];
  timeline?: OrderTimelineEvent[];
}

export interface ProductionBatchItem {
  id: string;
  batch_id: string;
  product_id: string;
  product_name?: string;
  good_qty: number;
  reject_qty: number;
  reject_reason: string | null;
  unit_snapshot: string;
  notes: string | null;
  allocated_qty?: number;
  unallocated_free_qty?: number;
}

export interface ProductionAllocation {
  id: string;
  batch_item_id: string;
  product_id: string;
  product_name?: string;
  order_item_id: string;
  order_id: string;
  order_no?: string;
  outlet_code?: string;
  qty: number;
  created_at: string;
  created_by: string;
}

export interface ProductionBatch {
  id: string;
  batch_no: string;
  production_date: string;
  production_time: string; // HH:mm (WIB)
  pic_user_id: string | null;
  pic_name_snapshot: string;
  status: ProductionBatchStatus;
  notes: string | null;
  posted_at: string | null;
  posted_by: string | null;
  created_at: string;
  created_by: string;
  created_by_name?: string;
  created_by_role?: string;
  updated_at?: string;
  updated_by?: string | null;
  updated_by_name?: string | null;
  items: ProductionBatchItem[];
  allocations: ProductionAllocation[];
  material_usage_cost_idr?: number;
  material_reject_cost_idr?: number;
  material_warnings?: string[];
}

export interface ShipmentItem {
  id: string;
  shipment_id: string;
  order_id: string;
  order_no?: string;
  order_item_id: string;
  product_id: string;
  product_name?: string;
  qty: number;
  unit_snapshot: string;
  created_at: string;
}

export interface Shipment {
  id: string;
  shipment_no: string;
  outlet_id: string;
  outlet_code?: string;
  outlet_name?: string;
  outlet_address?: string | null;
  outlet_contact_name?: string | null;
  outlet_phone?: string | null;
  shipment_date: string;
  status: ShipmentStatus;
  pic_user_id: string | null;
  pic_name_snapshot: string;
  additional_notes: string | null;
  dispatched_at: string | null;
  dispatched_by: string | null;
  delivered_at: string | null;
  received_by_name: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  created_at: string;
  created_by: string;
  created_by_name?: string;
  created_by_role?: string;
  updated_at?: string;
  updated_by?: string | null;
  updated_by_name?: string | null;
  order_ids: string[];
  order_nos: string[];
  items: ShipmentItem[];
}

export interface InventoryMovement {
  id: string;
  product_id: string;
  product_name?: string;
  movement_type: InventoryMovementType;
  qty_delta: number;
  unit_snapshot: string;
  business_date: string;
  source_table: string;
  source_id: string;
  source_ref?: string;
  reason: string | null;
  created_at: string;
  created_by: string;
  created_by_name?: string;
  created_by_role?: string;
  reverses_movement_id: string | null;
}

export interface InventoryBalance {
  product_id: string;
  sku: string | null;
  product_name: string;
  category_id: string | null;
  category_name: string | null;
  base_unit: string;
  minimum_stock: number;
  image_url?: string | null;
  is_active: boolean;
  on_hand: number;
  allocated_unshipped: number;
  free_stock: number;
  in_transit_qty: number;
  status: StockHealthStatus;
}

export interface AuditLog {
  id: number;
  actor_user_id: string | null;
  actor_name?: string | null;
  actor_role_snapshot: string | null;
  action: string;
  entity_table: string;
  entity_id: string;
  request_id: string | null;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
  reason: string | null;
  ip_hash: string | null;
  user_agent_summary: string | null;
  created_at: string;
}

export interface AppSettings {
  company_name: string;
  po_pattern: string;
  sj_pattern: string;
  adjustment_approval_threshold: number;
  allow_negative_stock: boolean;
  require_receiver_signature_on_print: boolean;
  business_timezone: string;
  raw_material_categories: string[];
  product_units: string[];
  reject_reasons: string[];
  outlet_areas: string[];
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface RecentActivityItem {
  id: string;
  type: 'order' | 'production' | 'shipment' | 'adjustment';
  ref_no: string;
  summary: string;
  actor_user_id: string;
  actor_name: string;
  actor_role: string;
  created_at: string;
}

export interface DashboardDailyPoint {
  date: string;
  label: string;
  ordered_qty: number;
  good_qty: number;
  reject_qty: number;
  shipped_qty: number;
}

export interface DashboardOutletBar {
  outlet_code: string;
  outlet_name: string;
  ordered_qty: number;
  allocated_qty: number;
  shipped_qty: number;
  fulfillment_pct: number;
}

export interface EditHistoryItem {
  id: number;
  edited_at: string;
  editor_name: string;
  editor_role: string;
  action: string;
  reason: string | null;
  summary: string;
}

export interface ProductionPlanItem {
  product_id: string;
  sku: string | null;
  product_name: string;
  image_url?: string | null;
  base_unit: string;
  ordered_qty: number;
  achieved_qty: number;
  remaining_qty: number;
  achievement_pct: number;
  po_count: number;
}

export interface DashboardProductStockBar {
  product_id: string;
  product_name: string;
  base_unit: string;
  on_hand: number;
  free_stock: number;
  allocated_unshipped: number;
  minimum_stock: number;
  status: StockHealthStatus;
}

export type LossEventSource =
  | 'production_reject'
  | 'raw_material_so_loss'
  | 'raw_material_waste'
  | 'branch_loss'
  | 'branch_waste'
  | 'warehouse_loss';

export interface DashboardLossEvent {
  id: string;
  event_date: string;
  event_time_wib: string;
  created_at: string;
  source: LossEventSource;
  source_label: string;
  location: string;
  ref_no: string;
  item_name: string;
  qty_lost: number;
  unit: string;
  hpp_unit_on_date_idr: number;
  hpp_basis: string;
  loss_value_idr: number;
  reason: string | null;
  pic_name: string;
}

export interface DashboardLossReport {
  total_loss_idr: number;
  total_events: number;
  production_reject_loss_idr: number;
  production_reject_count: number;
  raw_material_loss_idr: number;
  raw_material_loss_count: number;
  branch_and_warehouse_loss_idr: number;
  branch_and_warehouse_loss_count: number;
  events: DashboardLossEvent[];
}

export interface DashboardSummary {
  period_start: string;
  period_end: string;
  active_orders: number;
  waiting_production: number;
  in_production: number;
  ready_to_ship: number;
  partial_orders: number;
  shipped_today: number;
  low_stock_count: number;
  out_of_stock_count: number;
  healthy_stock_count: number;
  period_good_qty: number;
  period_reject_qty: number;
  reject_rate_pct: number;
  online_users_count: number;
  low_stock_items: InventoryBalance[];
  recent_shipments: Shipment[];
  recent_activity: RecentActivityItem[];
  orders_by_status: Record<OrderOperationalStatus, number>;
  daily_trend: DashboardDailyPoint[];
  outlet_bars: DashboardOutletBar[];
  product_stock_bars: DashboardProductStockBar[];
  production_plan: ProductionPlanItem[];
  ready_to_ship_orders: OrderWithProgress[];
  loss_report?: DashboardLossReport;
}

// =========================================================================
// WHATSAPP-STYLE INTERNAL CHAT & REALTIME TYPES
// =========================================================================
export type ChatMessageType = 'text' | 'image' | 'file' | 'voice';
export type ChatDeliveryStatus = 'sent' | 'delivered' | 'read';

export interface ChatAttachment {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  url: string;
  duration_sec?: number | null;
}

export interface ChatReaction {
  emoji: string;
  user_id: string;
  user_name: string;
}

export interface ChatMessage {
  id: string;
  sender_id: string;
  sender_name: string;
  sender_avatar: string | null;
  recipient_id: string;
  message_type: ChatMessageType;
  content: string;
  attachment: ChatAttachment | null;
  status: ChatDeliveryStatus;
  reactions: ChatReaction[];
  created_at: string;
  delivered_at: string | null;
  read_at: string | null;
}

export interface ChatContact {
  user_id: string;
  email: string;
  full_name: string;
  roles: AppRole[];
  department: string | null;
  bio: string | null;
  avatar_url: string | null;
  is_online: boolean;
  last_seen_at: string | null;
  unread_count: number;
  last_message: ChatMessage | null;
}

export type RealtimeEntity =
  | 'orders'
  | 'production'
  | 'inventory'
  | 'shipments'
  | 'outlets'
  | 'products'
  | 'users'
  | 'settings'
  | 'profile'
  | 'outlet_inventory'
  | 'raw_materials'
  | 'couriers';

export interface PresenceSnapshotItem {
  user_id: string;
  is_online: boolean;
  last_seen_at: string | null;
}

export type RealtimeEventPayload =
  | {
    type: 'connected';
    user_id: string;
    presence: PresenceSnapshotItem[];
    timestamp: string;
  }
  | {
    type: 'presence:update';
    user_id: string;
    is_online: boolean;
    last_seen_at: string | null;
  }
  | {
    type: 'data:changed';
    entity: RealtimeEntity;
    action: string;
    actor_user_id: string;
    actor_name: string;
    summary: string;
    timestamp: string;
  }
  | {
    type: 'chat:message';
    message: ChatMessage;
  }
  | {
    type: 'chat:typing';
    from_user_id: string;
    from_user_name: string;
    to_user_id: string;
    is_typing: boolean;
  }
  | {
    type: 'chat:status';
    message_ids: string[];
    status: ChatDeliveryStatus;
    by_user_id: string;
    peer_user_id: string;
    timestamp: string;
  }
  | {
    type: 'chat:reaction';
    message_id: string;
    reactions: ChatReaction[];
    sender_id: string;
    recipient_id: string;
  };

// =========================================================================
// MASTER COMPREHENSIVE REPORT TYPES
// =========================================================================
export interface MasterUserActivityRow {
  user_id: string;
  full_name: string;
  email: string;
  roles: AppRole[];
  department: string | null;
  is_active: boolean;
  is_online: boolean;
  last_seen_at: string | null;
  orders_created: number;
  orders_qty_total: number;
  batches_created: number;
  production_good_qty: number;
  production_reject_qty: number;
  shipments_created: number;
  shipments_qty_total: number;
  adjustments_created: number;
  audit_actions_count: number;
  total_inputs: number;
}

export interface MasterOutletSummaryRow {
  outlet_id: string;
  outlet_code: string;
  outlet_name: string;
  order_count: number;
  total_ordered: number;
  total_allocated: number;
  total_shipped: number;
  fulfillment_pct: number;
}

export interface MasterInputFeedRow {
  id: string;
  module: 'PO' | 'Produksi' | 'Surat Jalan' | 'Adjustment' | 'Outlet' | 'Produk';
  ref_no: string;
  business_date: string;
  summary: string;
  actor_user_id: string;
  actor_name: string;
  actor_role: string;
  updated_by_name: string | null;
  created_at: string;
}

// =========================================================================
// REGIONAL BRANCH / STORE INVENTORY & DAILY SALES PORTAL TYPES
// =========================================================================
export type OutletMovementType =
  | 'opening_store'
  | 'receive_shipment'
  | 'daily_sale'
  | 'waste_damage'
  | 'internal_use'
  | 'stock_loss'
  | 'other_out'
  | 'adjustment_in';

export const OUTLET_MOVEMENT_LABELS: Record<OutletMovementType, string> = {
  opening_store: 'Saldo Awal Toko',
  receive_shipment: 'Terima dari Pusat (SJ)',
  daily_sale: 'Penjualan Harian',
  waste_damage: 'Rusak / Basi / Expired',
  internal_use: 'Display / Tester / Internal',
  stock_loss: 'Selisih / Hilang Opname',
  other_out: 'Pengurangan Lainnya',
  adjustment_in: 'Koreksi Masuk Opname',
};

export interface OutletInventoryMovement {
  id: string;
  outlet_id: string;
  outlet_code?: string;
  outlet_name?: string;
  product_id: string;
  product_name?: string;
  product_sku?: string | null;
  movement_type: OutletMovementType;
  qty_delta: number; // positive = in, negative = out (sales/waste/loss)
  unit_snapshot: string;
  business_date: string;
  source_ref: string | null;
  reason: string | null;
  created_at: string;
  created_by: string;
  created_by_name?: string;
  created_by_role?: string;
}

export interface OutletInventoryBalance {
  outlet_id: string;
  outlet_code: string;
  outlet_name: string;
  product_id: string;
  sku: string | null;
  product_name: string;
  category_name: string | null;
  base_unit: string;
  image_url?: string | null;
  on_hand: number;
  in_transit_qty: number;
  store_min_stock: number;
  status: StockHealthStatus;
  sold_period: number;
  non_sale_out_period: number;
  received_period: number;
}

export interface OutletBranchSummary {
  outlet_id: string;
  outlet_code: string;
  outlet_name: string;
  area: string | null;
  is_active: boolean;
  total_on_hand: number;
  in_transit_qty: number;
  low_stock_skus: number;
  out_of_stock_skus: number;
  pending_incoming_shipments: number;
  active_orders_count: number;
  period_received_qty: number;
  period_daily_sales_qty: number;
  period_non_sale_out_qty: number;
  branch_users: Array<{
    user_id: string;
    full_name: string;
    email: string;
    is_online: boolean;
    last_seen_at: string | null;
  }>;
}

export interface WarehouseVsBranchMatrixRow {
  product_id: string;
  sku: string | null;
  product_name: string;
  category_name: string | null;
  base_unit: string;
  image_url?: string | null;
  central_on_hand: number;
  central_free_stock: number;
  central_status: StockHealthStatus;
  in_transit_qty: number;
  by_outlet: Record<string, number>; // outlet_id -> on_hand
  total_branches_on_hand: number;
  grand_total_on_hand: number;
}

export interface MasterBranchOverviewResponse {
  date_from: string;
  date_to: string;
  kpis: {
    central_warehouse_total: number;
    in_transit_total: number;
    all_branches_total: number;
    company_grand_total: number;
    period_total_sales: number;
    period_total_non_sale_out: number;
    period_total_received: number;
    active_branches_count: number;
    pending_incoming_total: number;
  };
  branches: OutletBranchSummary[];
  matrix: WarehouseVsBranchMatrixRow[];
}

// =========================================================================
// MULTI-DATASET DATABASE REPORT EXPORT (MASTER & SUPERVISOR)
// =========================================================================
export type DatabaseExportDataset =
  | 'orders'
  | 'production'
  | 'inventory_balances'
  | 'inventory_movements'
  | 'shipments'
  | 'branch_summary'
  | 'branch_movements'
  | 'raw_materials'
  | 'raw_material_usage'
  | 'products'
  | 'outlets'
  | 'users'
  | 'audit_logs';

export interface DatabaseExportCatalogItem {
  id: DatabaseExportDataset;
  label: string;
  sheetName: string;
  category: 'Operasional Pusat' | 'Gudang & Cabang' | 'Master Data & Audit';
  description: string;
}

export const DATABASE_EXPORT_CATALOG: readonly DatabaseExportCatalogItem[] = [
  {
    id: 'orders',
    label: 'Pesanan Cabang (PO)',
    sheetName: 'Pesanan_PO',
    category: 'Operasional Pusat',
    description: 'Semua PO cabang & manual Admin beserta status, pembuat, dan PIC edit terakhir.',
  },
  {
    id: 'production',
    label: 'Batch Produksi & Jam Produksi',
    sheetName: 'Produksi_Batch',
    category: 'Operasional Pusat',
    description: 'Hasil produksi bagus/reject lengkap tanggal, jam produksi (WIB), PIC, dan pengedit terakhir.',
  },
  {
    id: 'shipments',
    label: 'Surat Jalan & Pengiriman (SJ)',
    sheetName: 'Surat_Jalan_SJ',
    category: 'Operasional Pusat',
    description: 'Status SJ (Draft, In-Transit, Diterima Cabang), PIC pengiriman, penerima, & edit terakhir.',
  },
  {
    id: 'inventory_balances',
    label: 'Saldo Stok Gudang Pusat & In-Transit',
    sheetName: 'Saldo_Gudang_Pusat',
    category: 'Gudang & Cabang',
    description: 'Stok fisik gudang pusat, stok terpesan, stok bebas, stok in-transit, dan batas aman per barang.',
  },
  {
    id: 'inventory_movements',
    label: 'Mutasi Ledger Gudang Pusat',
    sheetName: 'Mutasi_Gudang_Pusat',
    category: 'Gudang & Cabang',
    description: 'Seluruh arus masuk/keluar stok gudang pusat (saldo awal, produksi, dispatch, opname) + PIC.',
  },
  {
    id: 'branch_summary',
    label: 'Ringkasan Stok Semua Gudang Cabang',
    sheetName: 'Ringkasan_Cabang',
    category: 'Gudang & Cabang',
    description: 'Posisi stok fisik, stok in-transit, penerimaan, penjualan harian & susut tiap cabang.',
  },
  {
    id: 'branch_movements',
    label: 'Detail Penjualan & Mutasi Gudang Cabang',
    sheetName: 'Mutasi_Gudang_Cabang',
    category: 'Gudang & Cabang',
    description: 'Rincian stok awal cabang, penerimaan GRN, penjualan harian, rusak/expired & PIC input.',
  },
  {
    id: 'products',
    label: 'Master Barang & Batas Aman (Safety Stock)',
    sheetName: 'Master_Barang',
    category: 'Master Data & Audit',
    description: 'Daftar SKU, satuan, batas aman gudang pusat & cabang, pembuat, serta PIC edit terakhir.',
  },
  {
    id: 'outlets',
    label: 'Master Cabang / Outlet Daerah',
    sheetName: 'Master_Outlet',
    category: 'Master Data & Audit',
    description: 'Kode cabang, area, kontak, status aktif, pembuat, serta PIC edit terakhir.',
  },
  {
    id: 'users',
    label: 'Daftar Akun & Kinerja Per PIC',
    sheetName: 'Akun_Kinerja_PIC',
    category: 'Master Data & Audit',
    description: 'Seluruh akun (Master, Supervisor, Admin, Cabang) beserta jumlah transaksi & status online.',
  },
  {
    id: 'raw_materials',
    label: 'Saldo Stok & Valuasi Bahan Baku (Rp)',
    sheetName: 'Stok_Bahan_Baku',
    category: 'Gudang & Cabang',
    description: 'Sisa stok per bahan baku, harga rata-rata (Rp/satuan), valuasi Rupiah, dan status batas aman.',
  },
  {
    id: 'raw_material_usage',
    label: 'Pemakaian & Biaya Bahan Baku Produksi (Rp)',
    sheetName: 'Pemakaian_Bahan_Baku',
    category: 'Operasional Pusat',
    description: 'Rincian bahan baku yang dipakai tiap batch produksi / manual beserta nominal Rupiah & loss reject.',
  },
  {
    id: 'audit_logs',
    label: 'Histori Audit & Jejak Edit PIC',
    sheetName: 'Histori_Audit_PIC',
    category: 'Master Data & Audit',
    description: 'Log append-only siapa yang membuat dan mengubah setiap data beserta waktu WIB & alasan.',
  },
];

export interface ReportDownloadHistoryItem {
  id: number;
  downloaded_at: string;
  pic_name: string;
  pic_role: string;
  report_type: string;
  datasets: string[];
  date_from: string;
  date_to: string;
  format: string;
}

// =========================================================================
// COURIER / PENGIRIM MASTER LIST (Dropdown di Surat Jalan, dikelola di Pengaturan)
// =========================================================================
export interface CourierSender {
  id: string;
  name: string;
  phone: string | null;
  vehicle: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

// =========================================================================
// RAW MATERIALS, FIFO LOT COSTING (IDR), STOCK OPNAME, RECIPES (BOM) & MATRIX
// =========================================================================
export type RawMaterialUnit = 'gram' | 'ml' | 'pcs' | 'butir' | 'kg' | 'liter';
export type RawMaterialHealthStatus = 'AMAN' | 'MENIPIS' | 'HABIS' | 'MINUS';
export type RawMaterialUsageType =
  | 'production_auto'
  | 'production_adjusted'
  | 'manual_out'
  | 'waste'
  | 'adjustment_in'
  | 'so_loss'
  | 'so_surplus';
export type RawMaterialReportGranularity = 'daily' | 'weekly' | 'monthly';

export interface RawMaterialFifoLot {
  purchase_id: string;
  purchase_no: string;
  purchase_date: string;
  supplier_name: string | null;
  unit_cost_idr: number;
  initial_qty: number;
  remaining_qty: number;
  remaining_value_idr: number;
}

export interface RawMaterial {
  id: string;
  code: string;
  name: string;
  category: string;
  unit: RawMaterialUnit;
  current_stock: number;
  minimum_stock: number;
  avg_unit_cost: number; // Effective FIFO valuation per 1 unit (or oldest active FIFO lot cost)
  fifo_next_unit_cost?: number; // Unit cost of the oldest active FIFO layer that will be consumed next
  stock_value_idr: number; // Exact sum of remaining FIFO lots in IDR
  fifo_lots?: RawMaterialFifoLot[];
  status: RawMaterialHealthStatus;
  is_active: boolean;
  created_by_name?: string;
  updated_by_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface RawMaterialPurchase {
  id: string;
  purchase_no: string;
  raw_material_id: string;
  raw_material_code: string;
  raw_material_name: string;
  unit: RawMaterialUnit;
  purchase_date: string;
  supplier_name: string | null;
  qty: number;
  remaining_qty?: number;
  total_cost_idr: number;
  unit_cost_idr: number;
  avg_cost_after_idr: number;
  notes: string | null;
  pic_name: string;
  created_by: string;
  created_by_name: string;
  created_at: string;
}

export interface ProductRecipeItem {
  id: string;
  product_id: string;
  product_name?: string;
  raw_material_id: string;
  raw_material_code?: string;
  raw_material_name?: string;
  unit?: RawMaterialUnit;
  qty_per_unit: number;
  avg_unit_cost?: number;
  cost_per_unit_idr?: number;
  current_stock?: number;
}

export interface ProductRecipeSummary {
  product_id: string;
  sku: string | null;
  product_name: string;
  category: string;
  base_unit: string;
  image_url?: string | null;
  items: ProductRecipeItem[];
  hpp_per_unit_idr: number;
}

export interface RawMaterialUsage {
  id: string;
  usage_date: string;
  usage_type: RawMaterialUsageType;
  production_batch_id: string | null;
  batch_no: string | null;
  product_id: string | null;
  product_name: string | null;
  raw_material_id: string;
  raw_material_code: string;
  raw_material_name: string;
  unit: RawMaterialUnit;
  qty_used: number; // positive = consumed/out/so_loss, negative = adjustment_in/so_surplus
  good_qty_share: number;
  reject_qty_share: number;
  unit_cost_idr: number;
  total_cost_idr: number;
  reject_cost_idr: number;
  so_variance_idr?: number; // negative = loss/shrinkage, positive = surplus
  so_system_qty?: number | null;
  so_physical_qty?: number | null;
  fifo_breakdown?: string | null;
  notes: string | null;
  created_by: string;
  created_by_name: string;
  created_at: string;
}

export interface RawMaterialTimelineMaterialRow {
  raw_material_id: string;
  raw_material_code: string;
  raw_material_name: string;
  unit: RawMaterialUnit;
  qty_used: number;
  cost_idr: number;
  reject_cost_idr: number;
}

export interface RawMaterialTimelineBucket {
  key: string;
  label: string;
  date_from: string;
  date_to: string;
  batch_count: number;
  purchase_idr: number;
  usage_cost_idr: number;
  reject_cost_idr: number;
  so_variance_idr: number;
  materials: RawMaterialTimelineMaterialRow[];
}

export interface RawMaterialPeriodSummaryRow {
  raw_material_id: string;
  code: string;
  name: string;
  category: string;
  unit: RawMaterialUnit;
  avg_unit_cost: number;
  fifo_next_unit_cost: number;
  purchased_qty: number;
  purchased_idr: number;
  used_qty: number;
  used_idr: number;
  reject_idr: number;
  so_diff_qty: number;
  so_variance_idr: number;
  remaining_stock: number;
  remaining_value_idr: number;
  minimum_stock: number;
  status: RawMaterialHealthStatus;
}

export interface RawMaterialMatrixColumn {
  key: string;
  label: string;
  short_label: string;
  day_num?: number;
  weekday_short?: string;
  has_activity?: boolean;
}

export interface RawMaterialMatrixCell {
  qty: number;
  cost_idr: number;
}

export interface RawMaterialMatrixRow {
  raw_material_id: string;
  code: string;
  name: string;
  unit: RawMaterialUnit;
  cells: Record<string, RawMaterialMatrixCell>;
  total_qty: number;
  total_cost_idr: number;
  so_variance_idr: number;
  remaining_stock: number;
  remaining_value_idr: number;
  status: RawMaterialHealthStatus;
}

export interface RawMaterialReportResponse {
  costing_method: 'FIFO';
  date_from: string;
  date_to: string;
  month: string | null;
  day_count: number;
  active_column_count: number;
  granularity: RawMaterialReportGranularity;
  kpis: {
    total_materials: number;
    low_or_minus_count: number;
    total_stock_value_idr: number;
    period_purchase_idr: number;
    period_usage_idr: number;
    period_reject_cost_idr: number;
    period_so_variance_idr: number;
  };
  materials_summary: RawMaterialPeriodSummaryRow[];
  matrix: {
    columns: RawMaterialMatrixColumn[];
    rows: RawMaterialMatrixRow[];
    col_totals: Record<string, number>;
  };
  timeline: RawMaterialTimelineBucket[];
  purchases: RawMaterialPurchase[];
  usages: RawMaterialUsage[];
}

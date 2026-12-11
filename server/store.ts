import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppRole,
  AppSettings,
  AuditLog,
  ChatAttachment,
  ChatContact,
  ChatMessage,
  ChatMessageType,
  CourierSender,
  DashboardDailyPoint,
  DashboardLossEvent,
  DashboardLossReport,
  DashboardOutletBar,
  DashboardProductStockBar,
  DashboardSummary,
  InventoryBalance,
  InventoryMovement,
  InventoryMovementType,
  MasterBranchOverviewResponse,
  MasterInputFeedRow,
  MasterOutletSummaryRow,
  MasterUserActivityRow,
  OrderItemProgress,
  OrderOperationalStatus,
  OrderTimelineEvent,
  OrderWithProgress,
  Outlet,
  OutletBranchSummary,
  OutletInventoryBalance,
  OutletInventoryMovement,
  OutletMovementType,
  PaginatedResponse,
  Product,
  ProductCategory,
  ProductRecipeItem,
  ProductRecipeSummary,
  ProductionAllocation,
  ProductionBatch,
  ProductionBatchItem,
  RawMaterial,
  RawMaterialFifoLot,
  RawMaterialMatrixCell,
  RawMaterialMatrixColumn,
  RawMaterialMatrixRow,
  RawMaterialPeriodSummaryRow,
  RawMaterialPurchase,
  RawMaterialReportGranularity,
  RawMaterialReportResponse,
  RawMaterialTimelineBucket,
  RawMaterialUnit,
  RawMaterialUsage,
  RecentActivityItem,
  Shipment,
  ShipmentItem,
  ShipmentStatus,
  StockOrderAllocation,
  UserDirectoryItem,
  UserProfile,
  WarehouseVsBranchMatrixRow,
} from '@shared/types.ts';
import {
  DATABASE_EXPORT_CATALOG,
  hasPermission,
  OUTLET_MOVEMENT_LABELS,
  PRIMARY_ROLES,
  ROLE_LABELS,
  type DatabaseExportDataset,
  type EditHistoryItem,
  type ProductionPlanItem,
  type ReportDownloadHistoryItem,
} from '@shared/types.ts';
import {
  computeOrderStatus,
  computeRawMaterialStatus,
  computeStockStatus,
  formatDocumentNumber,
  formatIdr,
  formatJakartaDate,
  formatJakartaDateTime,
  getJakartaDateParts,
  parseIsoDateParts,
  roundQty,
} from '@shared/utils.ts';
import { DEFAULT_APP_SETTINGS } from '@shared/defaults.ts';
import { hashPassword, verifyPassword, type AuthenticatedContext } from './auth.ts';
import type { ExportSheet, ExportWorkbookMeta } from './exportBuilder.ts';

export class DomainError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Deterministic key-ordered async lock manager simulating PostgreSQL SELECT ... FOR UPDATE.
 * Prevents deadlocks and race conditions across concurrent counter increments, allocations, and dispatches.
 */
class LockManager {
  private queues = new Map<string, Promise<void>>();

  async withLocks<T>(keys: string[], fn: () => Promise<T> | T): Promise<T> {
    const sortedUnique = Array.from(new Set(keys)).sort();
    const releases: Array<() => void> = [];

    for (const key of sortedUnique) {
      const prev = this.queues.get(key) ?? Promise.resolve();
      let release!: () => void;
      const next = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.queues.set(key, prev.then(() => next));
      await prev;
      releases.push(release);
    }

    try {
      return await fn();
    } finally {
      for (const release of releases.reverse()) {
        release();
      }
    }
  }
}

interface InternalUser extends UserProfile {
  password_salt: string;
  password_hash: string;
}

interface InternalOrder {
  id: string;
  order_no: string;
  outlet_id: string;
  order_date: string;
  requested_delivery_date: string | null;
  notes: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by?: string | null;
}

interface InternalOrderItem {
  id: string;
  order_id: string;
  product_id: string;
  ordered_qty: number;
  unit_snapshot: string;
  notes: string | null;
  created_at: string;
}

interface InternalBatch {
  id: string;
  batch_no: string;
  production_date: string;
  production_time: string;
  pic_user_id: string | null;
  pic_name_snapshot: string;
  status: 'draft' | 'posted' | 'voided';
  notes: string | null;
  posted_at: string | null;
  posted_by: string | null;
  created_at: string;
  created_by: string;
  updated_at?: string;
  updated_by?: string | null;
}

interface InternalShipment {
  id: string;
  shipment_no: string;
  outlet_id: string;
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
  updated_at?: string;
  updated_by?: string | null;
}

interface StoredChatFile {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  buffer: Buffer;
  uploaded_by: string;
  created_at: string;
}

interface IdempotencyEntry {
  operation: string;
  response: unknown;
  expires_at: number;
}

export class CheeseOpsStore {
  private readonly locks = new LockManager();

  private users = new Map<string, InternalUser>();
  private revokedTokens = new Set<string>();
  private settings: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    raw_material_categories: [...(DEFAULT_APP_SETTINGS.raw_material_categories ?? [])],
    product_units: [...(DEFAULT_APP_SETTINGS.product_units ?? [])],
    reject_reasons: [...(DEFAULT_APP_SETTINGS.reject_reasons ?? [])],
    outlet_areas: [...(DEFAULT_APP_SETTINGS.outlet_areas ?? [])],
  };

  private outlets = new Map<string, Outlet>();
  private categories = new Map<string, ProductCategory>();
  private products = new Map<string, Product>();
  private counters = new Map<string, number>();

  private orders = new Map<string, InternalOrder>();
  private orderItems = new Map<string, InternalOrderItem>();

  private batches = new Map<string, InternalBatch>();
  private batchItems = new Map<string, ProductionBatchItem>();
  private allocations = new Map<string, ProductionAllocation>();
  private stockAllocations = new Map<string, StockOrderAllocation>();

  private shipments = new Map<string, InternalShipment>();
  private shipmentOrders = new Map<string, Set<string>>(); // shipment_id -> Set<order_id>
  private shipmentItems = new Map<string, ShipmentItem>();

  // Append-only collections (never updated or deleted)
  private readonly movements: InventoryMovement[] = [];
  private readonly outletMovements: OutletInventoryMovement[] = [];
  private readonly auditLogs: AuditLog[] = [];
  private auditSeq = 1;

  // WhatsApp-style internal chat storage
  private readonly chatMessages: ChatMessage[] = [];
  private readonly chatFiles = new Map<string, StoredChatFile>();

  // Master Pengirim / Kurir & Raw Materials + BOM Recipes + Costing Ledger
  private couriers = new Map<string, CourierSender>();
  private rawMaterials = new Map<
    string,
    {
      id: string;
      code: string;
      name: string;
      category: string;
      unit: RawMaterialUnit;
      current_stock: number;
      minimum_stock: number;
      avg_unit_cost: number;
      is_active: boolean;
      created_by: string;
      updated_by?: string | null;
      created_at: string;
      updated_at: string;
    }
  >();
  private rawMaterialPurchases: RawMaterialPurchase[] = [];
  private productRecipes = new Map<string, Array<{ id: string; raw_material_id: string; qty_per_unit: number }>>();
  private rawMaterialUsages: RawMaterialUsage[] = [];
  private rawMaterialFifoLots = new Map<string, RawMaterialFifoLot[]>();
  private rawMaterialStockValue = new Map<string, number>();
  private rawMaterialFifoNextCost = new Map<string, number>();

  private idempotency = new Map<string, IdempotencyEntry>();
  private passwordResets = new Map<
    string,
    { user_id: string; email: string; code: string; expires_at: number; attempts: number }
  >();
  private readonly uploadsDir: string | null;

  constructor(options?: { uploadsDir?: string; seedDemoData?: boolean }) {
    this.uploadsDir = options?.uploadsDir ?? null;
    if (this.uploadsDir) {
      fs.mkdirSync(this.uploadsDir, { recursive: true });
    }
    const shouldSeed = options?.seedDemoData ?? process.env.SEED_DEMO_DATA !== 'false';
    if (shouldSeed) {
      this.seedSyntheticData();
    }
  }

  // =========================================================================
  // AUTHENTICATION & USER LOOKUP
  // =========================================================================
  authenticate(identifier: string, password: string): UserProfile | null {
    const normalized = identifier.trim().toLowerCase();
    for (const user of this.users.values()) {
      const emailLower = user.email.toLowerCase();
      const usernamePart = emailLower.split('@')[0];
      if (emailLower === normalized || usernamePart === normalized) {
        if (!user.is_active || user.approval_status === 'pending' || user.approval_status === 'rejected') {
          return null;
        }
        if (verifyPassword(password, user.password_salt, user.password_hash)) {
          return this.toPublicUser(user);
        }
        return null;
      }
    }
    return null;
  }

  checkBlockedLoginStatus(identifier: string, password: string): 'pending' | 'rejected' | 'inactive' | null {
    const normalized = identifier.trim().toLowerCase();
    for (const user of this.users.values()) {
      const emailLower = user.email.toLowerCase();
      const usernamePart = emailLower.split('@')[0];
      if (emailLower === normalized || usernamePart === normalized) {
        if (!verifyPassword(password, user.password_salt, user.password_hash)) return null;
        if (user.approval_status === 'pending') return 'pending';
        if (user.approval_status === 'rejected') return 'rejected';
        if (!user.is_active) return 'inactive';
        return null;
      }
    }
    return null;
  }

  requestPasswordReset(identifier: string): {
    user_id: string;
    email: string;
    full_name: string;
    code: string;
    expires_in_minutes: number;
  } {
    const normalized = identifier.trim().toLowerCase();
    if (!normalized) {
      throw new DomainError(400, 'EMAIL_REQUIRED', 'Email yang terdaftar wajib diisi');
    }

    let matched: InternalUser | null = null;
    for (const user of this.users.values()) {
      const emailLower = user.email.toLowerCase();
      const usernamePart = emailLower.split('@')[0];
      if (emailLower === normalized || usernamePart === normalized) {
        matched = user;
        break;
      }
    }

    if (!matched) {
      throw new DomainError(
        404,
        'EMAIL_NOT_FOUND',
        'Email tidak terdaftar di sistem CheeseOps. Periksa kembali penulisan email Anda.'
      );
    }

    if (matched.approval_status === 'pending') {
      throw new DomainError(
        403,
        'ACCOUNT_PENDING',
        'Akun Anda masih menunggu persetujuan Master / Supervisor sehingga belum dapat mereset kata sandi.'
      );
    }

    if (matched.approval_status === 'rejected' || !matched.is_active) {
      throw new DomainError(
        403,
        'ACCOUNT_INACTIVE',
        'Akun ini berstatus nonaktif. Silakan hubungi Master perusahaan.'
      );
    }

    const code = String(crypto.randomInt(100000, 999999));
    const expiresInMinutes = 15;
    const emailKey = matched.email.toLowerCase();
    this.passwordResets.set(emailKey, {
      user_id: matched.user_id,
      email: matched.email,
      code,
      expires_at: Date.now() + expiresInMinutes * 60 * 1000,
      attempts: 0,
    });

    this.appendAudit(
      {
        userId: matched.user_id,
        email: matched.email,
        fullName: matched.full_name,
        roles: matched.roles,
        requestId: crypto.randomUUID(),
        ipHash: 'self-service',
        userAgent: 'password-reset',
      },
      'PASSWORD_RESET_REQUESTED',
      'users',
      matched.user_id,
      null,
      { email: matched.email, expires_in_minutes: expiresInMinutes },
      'Permintaan kode verifikasi lupa kata sandi'
    );

    return {
      user_id: matched.user_id,
      email: matched.email,
      full_name: matched.full_name,
      code,
      expires_in_minutes: expiresInMinutes,
    };
  }

  async completePasswordReset(input: {
    email: string;
    code: string;
    new_password: string;
  }): Promise<{ user_id: string; email: string; full_name: string }> {
    return this.locks.withLocks(['users:roles'], () => {
      const emailKey = input.email.trim().toLowerCase();
      const codeClean = input.code.trim();
      const newPassword = input.new_password;

      if (!emailKey) {
        throw new DomainError(400, 'EMAIL_REQUIRED', 'Email wajib diisi');
      }
      if (!/^\d{6}$/.test(codeClean)) {
        throw new DomainError(400, 'INVALID_CODE_FORMAT', 'Kode verifikasi harus 6 digit angka');
      }
      if (newPassword.length < 8) {
        throw new DomainError(400, 'WEAK_PASSWORD', 'Kata sandi baru minimal 8 karakter');
      }

      const entry = this.passwordResets.get(emailKey);
      if (!entry) {
        throw new DomainError(
          400,
          'RESET_NOT_FOUND',
          'Belum ada kode verifikasi aktif untuk email ini. Minta kode verifikasi terlebih dahulu.'
        );
      }

      if (Date.now() > entry.expires_at) {
        this.passwordResets.delete(emailKey);
        throw new DomainError(
          400,
          'RESET_EXPIRED',
          'Kode verifikasi sudah kedaluwarsa. Silakan minta kode baru.'
        );
      }

      if (entry.attempts >= 5) {
        this.passwordResets.delete(emailKey);
        throw new DomainError(
          429,
          'TOO_MANY_ATTEMPTS',
          'Terlalu banyak percobaan salah. Silakan minta kode verifikasi baru.'
        );
      }

      if (entry.code !== codeClean) {
        entry.attempts += 1;
        throw new DomainError(
          400,
          'INVALID_CODE',
          `Kode verifikasi tidak cocok. Sisa percobaan: ${Math.max(5 - entry.attempts, 0)}x.`
        );
      }

      const user = this.users.get(entry.user_id);
      if (!user || !user.is_active) {
        this.passwordResets.delete(emailKey);
        throw new DomainError(404, 'USER_NOT_FOUND', 'Akun tidak ditemukan atau tidak aktif');
      }

      const newSalt = crypto.randomBytes(12).toString('hex');
      user.password_salt = newSalt;
      user.password_hash = hashPassword(newPassword, newSalt);
      user.updated_at = new Date().toISOString();
      this.passwordResets.delete(emailKey);

      this.appendAudit(
        {
          userId: user.user_id,
          email: user.email,
          fullName: user.full_name,
          roles: user.roles,
          requestId: crypto.randomUUID(),
          ipHash: 'self-service',
          userAgent: 'password-reset',
        },
        'PASSWORD_RESET_COMPLETED',
        'users',
        user.user_id,
        null,
        { email: user.email },
        'Reset kata sandi mandiri melalui kode verifikasi'
      );

      return {
        user_id: user.user_id,
        email: user.email,
        full_name: user.full_name,
      };
    });
  }

  listPublicOutlets(): Array<{ id: string; code: string; name: string; area: string | null }> {
    return Array.from(this.outlets.values())
      .filter((o) => o.is_active)
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((o) => ({ id: o.id, code: o.code, name: o.name, area: o.area }));
  }

  async registerAccount(input: {
    user_id?: string;
    email: string;
    full_name: string;
    password: string;
    role: 'supervisor' | 'admin' | 'outlet';
    outlet_id?: string | null;
    phone?: string | null;
    department?: string | null;
  }): Promise<UserProfile> {
    return this.locks.withLocks(['users:roles'], () => {
      const normalizedEmail = input.email.trim().toLowerCase();
      for (const existing of this.users.values()) {
        if (existing.email.toLowerCase() === normalizedEmail) {
          if (existing.approval_status === 'pending') {
            throw new DomainError(
              409,
              'PENDING_APPROVAL_EXISTS',
              'Email ini sudah terdaftar dan masih menunggu persetujuan Master / Supervisor.'
            );
          }
          throw new DomainError(409, 'EMAIL_EXISTS', `Email '${normalizedEmail}' sudah terdaftar di sistem.`);
        }
      }
      const outletId = input.role === 'outlet' ? (input.outlet_id ?? null) : null;
      if (input.role === 'outlet') {
        const targetOutlet = outletId ? this.outlets.get(outletId) : undefined;
        if (!targetOutlet || !targetOutlet.is_active) {
          throw new DomainError(400, 'OUTLET_REQUIRED', 'Pengajuan akun Cabang / Toko wajib memilih cabang daerah yang aktif');
        }
      }
      const outletInfo = outletId ? this.outlets.get(outletId) : undefined;
      const userId = input.user_id || crypto.randomUUID();
      const salt = crypto.randomBytes(12).toString('hex');
      const now = new Date().toISOString();
      const created: InternalUser = {
        user_id: userId,
        email: normalizedEmail,
        full_name: input.full_name.trim(),
        phone: input.phone?.trim() || null,
        department:
          input.department?.trim() ||
          (input.role === 'outlet' && outletInfo
            ? `Toko Daerah · ${outletInfo.area || outletInfo.name}`
            : input.role === 'supervisor'
              ? 'Supervisi & QC'
              : 'Admin Operasional'),
        bio: null,
        avatar_url: null,
        outlet_id: outletId,
        is_active: false,
        approval_status: 'pending',
        requested_role: input.role,
        rejection_reason: null,
        roles: [input.role],
        mfa_enabled: false,
        last_seen_at: null,
        password_salt: salt,
        password_hash: hashPassword(input.password, salt),
        created_at: now,
        updated_at: now,
      };
      this.users.set(userId, created);
      return this.toPublicUser(created);
    });
  }

  listPendingRegistrations(ctx: AuthenticatedContext): UserProfile[] {
    this.requirePerm(ctx, 'users:manage');
    return Array.from(this.users.values())
      .filter((u) => u.approval_status === 'pending')
      .map((u) => this.toPublicUser(u))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async approveRegistration(
    ctx: AuthenticatedContext,
    targetUserId: string,
    input: { role?: AppRole; outlet_id?: string | null }
  ): Promise<UserProfile> {
    this.requirePerm(ctx, 'users:manage');
    const isMasterActor = hasPermission(ctx.roles, 'master:manage_users');
    return this.locks.withLocks(['users:roles', `user:${targetUserId}`], () => {
      const target = this.users.get(targetUserId);
      if (!target) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengajuan akun tidak ditemukan');
      if (target.approval_status !== 'pending') {
        throw new DomainError(409, 'NOT_PENDING', 'Akun ini tidak dalam status menunggu persetujuan');
      }

      const finalRole: AppRole = input.role ?? target.requested_role ?? target.roles[0] ?? 'outlet';
      if (!isMasterActor && finalRole !== 'outlet') {
        throw new DomainError(
          403,
          'FORBIDDEN_ROLE_ESCALATION',
          'Supervisor hanya dapat menyetujui pengajuan akun untuk kelas Cabang / Toko'
        );
      }

      const finalOutletId =
        finalRole === 'outlet'
          ? (input.outlet_id !== undefined ? input.outlet_id : target.outlet_id)
          : null;

      if (finalRole === 'outlet') {
        const out = finalOutletId ? this.outlets.get(finalOutletId) : undefined;
        if (!out || !out.is_active) {
          throw new DomainError(400, 'OUTLET_REQUIRED', 'Pilih cabang daerah aktif sebelum menyetujui akun Cabang / Toko');
        }
        target.department = `Toko Daerah · ${out.area || out.name}`;
      }

      const before = { approval_status: target.approval_status, is_active: target.is_active, roles: [...target.roles], outlet_id: target.outlet_id };
      target.roles = [finalRole];
      target.outlet_id = finalOutletId;
      target.is_active = true;
      target.approval_status = 'approved';
      target.rejection_reason = null;
      target.updated_at = new Date().toISOString();

      this.appendAudit(
        ctx,
        'approve_user_registration',
        'profiles',
        targetUserId,
        before,
        { approval_status: 'approved', is_active: true, roles: target.roles, outlet_id: target.outlet_id },
        `Pengajuan akun disetujui oleh ${ctx.fullName} sebagai ${ROLE_LABELS[finalRole]}`
      );
      return this.toPublicUser(target);
    });
  }

  async rejectRegistration(
    ctx: AuthenticatedContext,
    targetUserId: string,
    reason?: string
  ): Promise<UserProfile> {
    this.requirePerm(ctx, 'users:manage');
    const isMasterActor = hasPermission(ctx.roles, 'master:manage_users');
    return this.locks.withLocks(['users:roles', `user:${targetUserId}`], () => {
      const target = this.users.get(targetUserId);
      if (!target) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengajuan akun tidak ditemukan');
      if (target.approval_status !== 'pending') {
        throw new DomainError(409, 'NOT_PENDING', 'Akun ini tidak dalam status menunggu persetujuan');
      }
      if (!isMasterActor && target.requested_role !== 'outlet' && !target.roles.includes('outlet')) {
        throw new DomainError(
          403,
          'FORBIDDEN_ROLE_ESCALATION',
          'Supervisor hanya dapat meninjau pengajuan akun kelas Cabang / Toko'
        );
      }

      target.is_active = false;
      target.approval_status = 'rejected';
      target.rejection_reason = reason?.trim() || 'Pengajuan ditolak oleh manajemen';
      target.updated_at = new Date().toISOString();

      this.appendAudit(
        ctx,
        'reject_user_registration',
        'profiles',
        targetUserId,
        { approval_status: 'pending' },
        { approval_status: 'rejected', rejection_reason: target.rejection_reason },
        target.rejection_reason
      );
      return this.toPublicUser(target);
    });
  }

  getActiveUserByEmail(email: string): UserProfile | null {
    const normalized = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email.toLowerCase() === normalized && user.is_active) {
        return this.toPublicUser(user);
      }
    }
    return null;
  }

  upsertUserFromSupabaseAuth(input: {
    user_id: string;
    email: string;
    full_name: string;
    roles: AppRole[];
    outlet_id?: string | null;
    phone?: string | null;
    department?: string | null;
    bio?: string | null;
    avatar_url?: string | null;
    is_active?: boolean;
  }): UserProfile {
    const normalizedEmail = input.email.trim().toLowerCase();
    const existingByEmail = Array.from(this.users.values()).find(
      (u) => u.email.toLowerCase() === normalizedEmail
    );
    const existing = this.users.get(input.user_id) ?? existingByEmail;
    const now = new Date().toISOString();
    const validRoles = input.roles.length > 0 ? Array.from(new Set(input.roles)) : (['admin'] as AppRole[]);

    if (existing) {
      existing.full_name = input.full_name.trim() || existing.full_name;
      existing.roles = validRoles;
      if (input.outlet_id !== undefined) existing.outlet_id = input.outlet_id;
      if (input.phone !== undefined) existing.phone = input.phone;
      if (input.department !== undefined) existing.department = input.department;
      if (input.bio !== undefined) existing.bio = input.bio;
      if (input.avatar_url !== undefined) existing.avatar_url = input.avatar_url;
      if (input.is_active !== undefined) existing.is_active = input.is_active;
      existing.updated_at = now;
      return this.toPublicUser(existing);
    }

    const salt = crypto.randomBytes(12).toString('hex');
    const created: InternalUser = {
      user_id: input.user_id,
      email: normalizedEmail,
      full_name: input.full_name.trim() || normalizedEmail.split('@')[0],
      phone: input.phone ?? null,
      department: input.department ?? null,
      bio: input.bio ?? null,
      avatar_url: input.avatar_url ?? null,
      outlet_id: input.outlet_id ?? null,
      is_active: input.is_active ?? true,
      roles: validRoles,
      mfa_enabled: validRoles.includes('master') || validRoles.includes('admin'),
      last_seen_at: now,
      password_salt: salt,
      password_hash: hashPassword(crypto.randomBytes(24).toString('hex'), salt),
      created_at: now,
      updated_at: now,
    };
    this.users.set(created.user_id, created);
    return this.toPublicUser(created);
  }

  getActiveUserById(userId: string): UserProfile | null {
    const u = this.users.get(userId);
    if (!u || !u.is_active) return null;
    return this.toPublicUser(u);
  }

  revokeToken(jti: string): void {
    this.revokedTokens.add(jti);
  }

  isTokenRevoked(jti: string): boolean {
    return this.revokedTokens.has(jti);
  }

  listDemoAccounts(): Array<{
    email: string;
    full_name: string;
    roles: AppRole[];
    outlet_code?: string | null;
    outlet_name?: string | null;
  }> {
    const primarySet = new Set<string>(PRIMARY_ROLES);
    return Array.from(this.users.values())
      .filter((u) => u.is_active && u.roles.some((r) => primarySet.has(r)))
      .map((u) => {
        const outlet = u.outlet_id ? this.outlets.get(u.outlet_id) : undefined;
        return {
          email: u.email,
          full_name: u.full_name,
          roles: [...u.roles],
          outlet_code: outlet?.code ?? null,
          outlet_name: outlet?.name ?? null,
        };
      });
  }

  getAllUserIds(): string[] {
    return Array.from(this.users.keys());
  }

  setUserLastSeen(userId: string, iso: string): void {
    const u = this.users.get(userId);
    if (u) u.last_seen_at = iso;
  }

  listUserDirectory(
    isOnlineFn?: (uid: string) => boolean,
    getLastSeenFn?: (uid: string) => string | null
  ): UserDirectoryItem[] {
    return Array.from(this.users.values())
      .filter((u) => u.approval_status !== 'pending' && u.approval_status !== 'rejected')
      .map((u) => {
        const outlet = u.outlet_id ? this.outlets.get(u.outlet_id) : undefined;
        return {
          user_id: u.user_id,
          full_name: u.full_name,
          email: u.email,
          roles: [...u.roles],
          department: u.department,
          avatar_url: u.avatar_url,
          outlet_id: u.outlet_id,
          outlet_code: outlet?.code ?? null,
          outlet_name: outlet?.name ?? null,
          is_active: u.is_active,
          is_online: isOnlineFn ? isOnlineFn(u.user_id) : false,
          last_seen_at: getLastSeenFn?.(u.user_id) ?? u.last_seen_at,
        };
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }

  listUsers(
    ctx: AuthenticatedContext,
    params?: { search?: string; role?: AppRole | ''; page?: number; pageSize?: number },
    isOnlineFn?: (uid: string) => boolean,
    getLastSeenFn?: (uid: string) => string | null
  ): UserProfile[] {
    this.requirePerm(ctx, 'users:manage');
    return Array.from(this.users.values()).map((u) =>
      this.toPublicUser(u, isOnlineFn?.(u.user_id), getLastSeenFn?.(u.user_id))
    );
  }

  listUsersPaginated(
    ctx: AuthenticatedContext,
    params: {
      search?: string;
      role?: AppRole | '';
      group?: 'all' | 'central' | 'branch';
      page?: number;
      pageSize?: number;
    },
    isOnlineFn?: (uid: string) => boolean,
    getLastSeenFn?: (uid: string) => string | null
  ): PaginatedResponse<UserProfile> {
    this.requirePerm(ctx, 'users:manage');
    const q = (params.search ?? '').trim().toLowerCase();
    let list = Array.from(this.users.values())
      .filter((u) => u.approval_status !== 'pending' && u.approval_status !== 'rejected')
      .map((u) =>
        this.toPublicUser(u, isOnlineFn?.(u.user_id), getLastSeenFn?.(u.user_id))
      );
    if (params.group === 'central') {
      list = list.filter((u) => !u.roles.includes('outlet'));
    } else if (params.group === 'branch') {
      list = list.filter((u) => u.roles.includes('outlet'));
    }
    if (params.role) {
      list = list.filter((u) => u.roles.includes(params.role as AppRole));
    }
    if (q) {
      list = list.filter(
        (u) =>
          u.full_name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          (u.department ?? '').toLowerCase().includes(q) ||
          (u.outlet_code ?? '').toLowerCase().includes(q) ||
          (u.outlet_name ?? '').toLowerCase().includes(q)
      );
    }
    // Sort cleanly by role hierarchy: Master -> Supervisor -> Admin -> Other Central -> Cabang/Toko (by outlet code)
    const roleRank = (u: UserProfile): number => {
      if (u.roles.includes('master')) return 0;
      if (u.roles.includes('supervisor')) return 1;
      if (u.roles.includes('admin')) return 2;
      if (!u.roles.includes('outlet')) return 3;
      return 4;
    };
    list.sort((a, b) => {
      const ra = roleRank(a);
      const rb = roleRank(b);
      if (ra !== rb) return ra - rb;
      if (ra === 4) {
        const oa = a.outlet_code ?? '';
        const ob = b.outlet_code ?? '';
        if (oa !== ob) return oa.localeCompare(ob);
      }
      return a.full_name.localeCompare(b.full_name);
    });
    return this.paginate(list, params.page, params.pageSize);
  }

  async updateOwnProfile(
    ctx: AuthenticatedContext,
    patch: {
      full_name?: string;
      phone?: string | null;
      department?: string | null;
      bio?: string | null;
      avatar_url?: string | null;
      current_password?: string;
      new_password?: string;
    }
  ): Promise<UserProfile> {
    this.requirePerm(ctx, 'profile:edit');
    return this.locks.withLocks([`user:${ctx.userId}`], () => {
      const target = this.users.get(ctx.userId);
      if (!target || !target.is_active) {
        throw new DomainError(404, 'USER_NOT_FOUND', 'Akun tidak ditemukan');
      }

      if (patch.avatar_url && patch.avatar_url.length > 0) {
        if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(patch.avatar_url)) {
          throw new DomainError(400, 'INVALID_AVATAR', 'Format foto profil harus PNG, JPG, WEBP, atau GIF');
        }
      }

      if (patch.new_password) {
        if (!patch.current_password) {
          throw new DomainError(400, 'CURRENT_PASSWORD_REQUIRED', 'Kata sandi saat ini wajib diisi untuk mengganti kata sandi');
        }
        if (!verifyPassword(patch.current_password, target.password_salt, target.password_hash)) {
          throw new DomainError(400, 'INVALID_CURRENT_PASSWORD', 'Kata sandi saat ini tidak sesuai');
        }
      }

      const before = {
        full_name: target.full_name,
        phone: target.phone,
        department: target.department,
        bio: target.bio,
      };

      if (patch.full_name !== undefined) target.full_name = patch.full_name.trim();
      if (patch.phone !== undefined) target.phone = patch.phone?.trim() || null;
      if (patch.department !== undefined) target.department = patch.department?.trim() || null;
      if (patch.bio !== undefined) target.bio = patch.bio?.trim() || null;
      if (patch.avatar_url !== undefined) target.avatar_url = patch.avatar_url || null;
      if (patch.new_password) {
        const newSalt = crypto.randomBytes(12).toString('hex');
        target.password_salt = newSalt;
        target.password_hash = hashPassword(patch.new_password, newSalt);
      }
      target.updated_at = new Date().toISOString();

      this.appendAudit(
        ctx,
        'update_own_profile',
        'profiles',
        target.user_id,
        before,
        {
          full_name: target.full_name,
          phone: target.phone,
          department: target.department,
          bio: target.bio,
          password_changed: Boolean(patch.new_password),
        },
        'Pembaruan profil mandiri'
      );
      return this.toPublicUser(target);
    });
  }

  async masterCreateUser(
    ctx: AuthenticatedContext,
    input: {
      email: string;
      full_name: string;
      password: string;
      roles: AppRole[];
      outlet_id?: string | null;
      phone?: string | null;
      department?: string | null;
      bio?: string | null;
      is_active?: boolean;
    }
  ): Promise<UserProfile> {
    const isMasterActor = hasPermission(ctx.roles, 'master:manage_users');
    const canCreateBranchOnly = hasPermission(ctx.roles, 'branch_accounts:create');
    if (!isMasterActor && !canCreateBranchOnly) {
      throw new DomainError(403, 'FORBIDDEN', 'Anda tidak memiliki izin menambahkan akun pengguna');
    }
    return this.locks.withLocks(['users:roles'], () => {
      const uniqueRoles = Array.from(new Set(input.roles));
      if (!isMasterActor) {
        // Supervisor is strictly scoped to creating regional Branch / Store ('outlet') accounts
        const onlyOutlet = uniqueRoles.length === 1 && uniqueRoles[0] === 'outlet';
        if (!onlyOutlet) {
          throw new DomainError(
            403,
            'FORBIDDEN_ROLE_ESCALATION',
            'Supervisor hanya dapat membuat akun untuk kelas Cabang / Toko'
          );
        }
      }
      const normalizedEmail = input.email.trim().toLowerCase();
      for (const existing of this.users.values()) {
        if (existing.email.toLowerCase() === normalizedEmail) {
          throw new DomainError(409, 'EMAIL_EXISTS', `Email '${normalizedEmail}' sudah terdaftar di sistem`);
        }
      }
      const outletId = input.outlet_id ?? null;
      if (uniqueRoles.includes('outlet')) {
        const targetOutlet = outletId ? this.outlets.get(outletId) : undefined;
        if (!targetOutlet) {
          throw new DomainError(400, 'OUTLET_REQUIRED', 'Akun dengan role Cabang/Toko wajib memilih cabang/daerah');
        }
        if (!targetOutlet.is_active) {
          throw new DomainError(400, 'OUTLET_INACTIVE', 'Cabang/outlet yang dipilih sedang nonaktif');
        }
      } else if (outletId && !this.outlets.has(outletId)) {
        throw new DomainError(400, 'OUTLET_NOT_FOUND', 'Outlet tidak ditemukan');
      }

      const outletInfo = outletId ? this.outlets.get(outletId) : undefined;
      const userId = crypto.randomUUID();
      const salt = crypto.randomBytes(12).toString('hex');
      const now = new Date().toISOString();
      const created: InternalUser = {
        user_id: userId,
        email: normalizedEmail,
        full_name: input.full_name.trim(),
        phone: input.phone?.trim() || null,
        department:
          input.department?.trim() ||
          (uniqueRoles.includes('outlet') && outletInfo
            ? `Toko Daerah · ${outletInfo.area || outletInfo.name}`
            : null),
        bio: input.bio?.trim() || null,
        avatar_url: null,
        outlet_id: outletId,
        is_active: input.is_active ?? true,
        roles: uniqueRoles,
        mfa_enabled: uniqueRoles.includes('master') || uniqueRoles.includes('admin'),
        last_seen_at: null,
        password_salt: salt,
        password_hash: hashPassword(input.password, salt),
        created_at: now,
        updated_at: now,
      };
      this.users.set(userId, created);
      this.appendAudit(
        ctx,
        isMasterActor ? 'master_create_user' : 'supervisor_create_branch_user',
        'profiles',
        userId,
        null,
        { email: created.email, full_name: created.full_name, roles: created.roles, outlet_id: created.outlet_id, is_active: created.is_active },
        isMasterActor ? 'Pembuatan akun baru oleh Master' : `Pembukaan akun cabang ${outletInfo?.code ?? ''} oleh Supervisor`
      );
      return this.toPublicUser(created);
    });
  }

  async masterUpdateUser(
    ctx: AuthenticatedContext,
    targetUserId: string,
    patch: {
      email?: string;
      full_name?: string;
      password?: string;
      roles?: AppRole[];
      outlet_id?: string | null;
      phone?: string | null;
      department?: string | null;
      bio?: string | null;
      avatar_url?: string | null;
      is_active?: boolean;
      reason?: string;
    }
  ): Promise<UserProfile> {
    this.requirePerm(ctx, 'master:manage_users');
    return this.locks.withLocks(['users:roles', `user:${targetUserId}`], () => {
      const target = this.users.get(targetUserId);
      if (!target) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan');

      if (patch.email !== undefined) {
        const normalizedEmail = patch.email.trim().toLowerCase();
        for (const existing of this.users.values()) {
          if (existing.user_id !== targetUserId && existing.email.toLowerCase() === normalizedEmail) {
            throw new DomainError(409, 'EMAIL_EXISTS', `Email '${normalizedEmail}' sudah digunakan akun lain`);
          }
        }
      }

      const nextRoles = patch.roles ? Array.from(new Set(patch.roles)) : target.roles;
      const nextOutletId = patch.outlet_id !== undefined ? patch.outlet_id : target.outlet_id;
      if (nextRoles.includes('outlet') && (!nextOutletId || !this.outlets.has(nextOutletId))) {
        throw new DomainError(400, 'OUTLET_REQUIRED', 'Akun dengan role Cabang/Toko wajib memilih outlet/daerah');
      }
      const nextActive = patch.is_active !== undefined ? patch.is_active : target.is_active;

      if (target.roles.includes('master') && (!nextRoles.includes('master') || !nextActive)) {
        const otherActiveMasters = Array.from(this.users.values()).filter(
          (u) => u.is_active && u.user_id !== targetUserId && u.roles.includes('master')
        );
        if (otherActiveMasters.length === 0) {
          throw new DomainError(
            409,
            'LAST_MASTER_PROTECTED',
            'Tidak dapat menonaktifkan atau mencabut role Master terakhir yang aktif'
          );
        }
      }

      const before = {
        email: target.email,
        full_name: target.full_name,
        roles: [...target.roles],
        outlet_id: target.outlet_id,
        phone: target.phone,
        department: target.department,
        is_active: target.is_active,
      };

      if (patch.email !== undefined) target.email = patch.email.trim().toLowerCase();
      if (patch.full_name !== undefined) target.full_name = patch.full_name.trim();
      if (patch.phone !== undefined) target.phone = patch.phone?.trim() || null;
      if (patch.department !== undefined) target.department = patch.department?.trim() || null;
      if (patch.bio !== undefined) target.bio = patch.bio?.trim() || null;
      if (patch.avatar_url !== undefined) target.avatar_url = patch.avatar_url || null;
      if (patch.roles !== undefined) target.roles = nextRoles;
      if (patch.outlet_id !== undefined) target.outlet_id = nextOutletId;
      if (patch.is_active !== undefined) target.is_active = nextActive;
      if (patch.password) {
        const newSalt = crypto.randomBytes(12).toString('hex');
        target.password_salt = newSalt;
        target.password_hash = hashPassword(patch.password, newSalt);
      }
      target.updated_at = new Date().toISOString();

      this.appendAudit(
        ctx,
        'master_update_user',
        'profiles',
        targetUserId,
        before,
        {
          email: target.email,
          full_name: target.full_name,
          roles: target.roles,
          outlet_id: target.outlet_id,
          phone: target.phone,
          department: target.department,
          is_active: target.is_active,
          password_reset: Boolean(patch.password),
        },
        patch.reason?.trim() || 'Pembaruan data akun oleh Master'
      );
      return this.toPublicUser(target);
    });
  }

  async masterDeleteUser(
    ctx: AuthenticatedContext,
    targetUserId: string,
    reason: string
  ): Promise<{ deleted: boolean; deactivated?: boolean; user_id: string }> {
    this.requirePerm(ctx, 'master:manage_users');
    return this.locks.withLocks(['users:roles', `user:${targetUserId}`], () => {
      const target = this.users.get(targetUserId);
      if (!target) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan');
      if (targetUserId === ctx.userId) {
        throw new DomainError(409, 'CANNOT_DELETE_SELF', 'Master tidak dapat menghapus akunnya sendiri');
      }
      if (target.roles.includes('master')) {
        const otherActiveMasters = Array.from(this.users.values()).filter(
          (u) => u.is_active && u.user_id !== targetUserId && u.roles.includes('master')
        );
        if (otherActiveMasters.length === 0) {
          throw new DomainError(409, 'LAST_MASTER_PROTECTED', 'Tidak dapat menghapus Master terakhir');
        }
      }

      const hasRecords =
        Array.from(this.orders.values()).some((o) => o.created_by === targetUserId) ||
        Array.from(this.batches.values()).some((b) => b.created_by === targetUserId) ||
        Array.from(this.shipments.values()).some((s) => s.created_by === targetUserId) ||
        this.movements.some((m) => m.created_by === targetUserId);

      if (hasRecords) {
        target.is_active = false;
        target.updated_at = new Date().toISOString();
        this.appendAudit(
          ctx,
          'master_deactivate_user',
          'profiles',
          targetUserId,
          { is_active: true },
          { is_active: false },
          `Dinonaktifkan (memiliki riwayat transaksi): ${reason}`
        );
        return { deleted: false, deactivated: true, user_id: targetUserId };
      }

      this.users.delete(targetUserId);
      this.appendAudit(
        ctx,
        'master_delete_user',
        'profiles',
        targetUserId,
        { email: target.email, full_name: target.full_name, roles: target.roles },
        null,
        reason
      );
      return { deleted: true, user_id: targetUserId };
    });
  }

  async grantRole(
    ctx: AuthenticatedContext,
    targetUserId: string,
    role: AppRole,
    reason: string
  ): Promise<UserProfile> {
    this.requirePerm(ctx, 'users:manage');
    return this.locks.withLocks(['users:roles'], () => {
      const target = this.users.get(targetUserId);
      if (!target) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan');
      if (role === 'master' && !hasPermission(ctx.roles, 'master:manage_users')) {
        throw new DomainError(403, 'MASTER_ONLY', 'Hanya Master yang dapat memberikan role Master');
      }
      if (target.roles.includes('master') && !hasPermission(ctx.roles, 'master:manage_users')) {
        throw new DomainError(403, 'MASTER_PROTECTED', 'Akun Master hanya dapat diubah oleh Master');
      }
      const before = { roles: [...target.roles] };
      if (!target.roles.includes(role)) {
        target.roles = [...target.roles, role];
        target.updated_at = new Date().toISOString();
      }
      this.appendAudit(ctx, 'grant_role', 'user_roles', targetUserId, before, { roles: target.roles }, reason);
      return this.toPublicUser(target);
    });
  }

  async revokeRole(
    ctx: AuthenticatedContext,
    targetUserId: string,
    role: AppRole,
    reason: string
  ): Promise<UserProfile> {
    this.requirePerm(ctx, 'users:manage');
    return this.locks.withLocks(['users:roles'], () => {
      const target = this.users.get(targetUserId);
      if (!target) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan');

      if ((role === 'master' || target.roles.includes('master')) && !hasPermission(ctx.roles, 'master:manage_users')) {
        throw new DomainError(403, 'MASTER_PROTECTED', 'Hanya Master yang dapat mengubah role akun Master');
      }

      if (role === 'master') {
        const otherActiveMasters = Array.from(this.users.values()).filter(
          (u) => u.is_active && u.user_id !== targetUserId && u.roles.includes('master')
        );
        if (otherActiveMasters.length === 0) {
          throw new DomainError(
            409,
            'LAST_MASTER_PROTECTED',
            'Tidak dapat mencabut role Master terakhir yang aktif'
          );
        }
      }

      if (role === 'admin') {
        const otherActiveAdmins = Array.from(this.users.values()).filter(
          (u) => u.is_active && u.user_id !== targetUserId && u.roles.includes('admin')
        );
        if (otherActiveAdmins.length === 0) {
          throw new DomainError(
            409,
            'LAST_ADMIN_PROTECTED',
            'Tidak dapat mencabut role admin terakhir tanpa pengganti aktif'
          );
        }
      }

      const before = { roles: [...target.roles] };
      target.roles = target.roles.filter((r) => r !== role);
      target.updated_at = new Date().toISOString();
      this.appendAudit(ctx, 'revoke_role', 'user_roles', targetUserId, before, { roles: target.roles }, reason);
      return this.toPublicUser(target);
    });
  }

  async setUserActive(
    ctx: AuthenticatedContext,
    targetUserId: string,
    isActive: boolean,
    reason: string
  ): Promise<UserProfile> {
    this.requirePerm(ctx, 'users:manage');
    return this.locks.withLocks(['users:roles'], () => {
      const target = this.users.get(targetUserId);
      if (!target) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengguna tidak ditemukan');
      if (target.roles.includes('master') && !hasPermission(ctx.roles, 'master:manage_users')) {
        throw new DomainError(403, 'MASTER_PROTECTED', 'Akun Master hanya dapat diubah oleh Master');
      }
      if (!isActive && target.roles.includes('master')) {
        const otherActiveMasters = Array.from(this.users.values()).filter(
          (u) => u.is_active && u.user_id !== targetUserId && u.roles.includes('master')
        );
        if (otherActiveMasters.length === 0) {
          throw new DomainError(409, 'LAST_MASTER_PROTECTED', 'Tidak dapat menonaktifkan Master terakhir yang aktif');
        }
      }
      if (!isActive && target.roles.includes('admin')) {
        const otherActiveAdmins = Array.from(this.users.values()).filter(
          (u) => u.is_active && u.user_id !== targetUserId && u.roles.includes('admin')
        );
        if (otherActiveAdmins.length === 0) {
          throw new DomainError(
            409,
            'LAST_ADMIN_PROTECTED',
            'Tidak dapat menonaktifkan admin terakhir yang aktif'
          );
        }
      }
      const before = { is_active: target.is_active };
      target.is_active = isActive;
      target.updated_at = new Date().toISOString();
      this.appendAudit(ctx, 'set_user_active', 'profiles', targetUserId, before, { is_active: isActive }, reason);
      return this.toPublicUser(target);
    });
  }

  // =========================================================================
  // SETTINGS
  // =========================================================================
  getSettings(): AppSettings {
    return { ...this.settings };
  }

  async updateSettings(
    ctx: AuthenticatedContext,
    patch: Partial<AppSettings>
  ): Promise<AppSettings> {
    this.requirePerm(ctx, 'settings:manage');
    return this.locks.withLocks(['app:settings'], () => {
      const before = { ...this.settings };
      this.settings = {
        ...this.settings,
        ...(patch.company_name !== undefined ? { company_name: patch.company_name } : {}),
        ...(patch.po_pattern !== undefined ? { po_pattern: patch.po_pattern } : {}),
        ...(patch.sj_pattern !== undefined ? { sj_pattern: patch.sj_pattern } : {}),
        ...(patch.adjustment_approval_threshold !== undefined
          ? { adjustment_approval_threshold: patch.adjustment_approval_threshold }
          : {}),
        ...(patch.require_receiver_signature_on_print !== undefined
          ? { require_receiver_signature_on_print: patch.require_receiver_signature_on_print }
          : {}),
        ...(patch.raw_material_categories !== undefined
          ? {
              raw_material_categories: Array.from(
                new Set(patch.raw_material_categories.map((x) => x.trim()).filter(Boolean))
              ),
            }
          : {}),
        ...(patch.product_units !== undefined
          ? {
              product_units: Array.from(
                new Set(patch.product_units.map((x) => x.trim()).filter(Boolean))
              ),
            }
          : {}),
        ...(patch.reject_reasons !== undefined
          ? {
              reject_reasons: Array.from(
                new Set(patch.reject_reasons.map((x) => x.trim()).filter(Boolean))
              ),
            }
          : {}),
        ...(patch.outlet_areas !== undefined
          ? {
              outlet_areas: Array.from(
                new Set(patch.outlet_areas.map((x) => x.trim()).filter(Boolean))
              ),
            }
          : {}),
      };
      this.appendAudit(ctx, 'update_app_settings', 'app_settings', '1', before as unknown as Record<string, unknown>, this.settings as unknown as Record<string, unknown>, 'Pembaruan pengaturan sistem');
      return { ...this.settings };
    });
  }

  // =========================================================================
  // OUTLETS (Role-scoped contact protection + immutable code)
  // =========================================================================
  private projectOutletForRole(ctx: AuthenticatedContext, outlet: Outlet): Outlet {
    const canSeeContact = hasPermission(ctx.roles, 'outlets:read_contact');
    const canSeeNotes = hasPermission(ctx.roles, 'outlets:write');
    const creator = this.users.get(outlet.created_by);
    const updater = outlet.updated_by ? this.users.get(outlet.updated_by) : undefined;
    return {
      ...outlet,
      contact_name: canSeeContact ? outlet.contact_name : null,
      phone: canSeeContact ? outlet.phone : null,
      address: canSeeContact ? outlet.address : null,
      notes: canSeeNotes ? outlet.notes : null,
      created_by_name: creator?.full_name ?? 'Sistem',
      created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
      updated_by: outlet.updated_by ?? null,
      updated_by_name: updater?.full_name ?? null,
    };
  }

  listOutlets(
    ctx: AuthenticatedContext,
    params: { search?: string; activeOnly?: boolean; page?: number; pageSize?: number }
  ): PaginatedResponse<Outlet> {
    this.requirePerm(ctx, 'outlets:read_basic');
    const q = (params.search ?? '').trim().toLowerCase();
    let list = Array.from(this.outlets.values());
    if (params.activeOnly) {
      list = list.filter((o) => o.is_active);
    }
    if (q) {
      list = list.filter(
        (o) =>
          o.code.toLowerCase().includes(q) ||
          o.name.toLowerCase().includes(q) ||
          (o.area ?? '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => a.code.localeCompare(b.code));
    const projected = list.map((o) => this.projectOutletForRole(ctx, o));
    return this.paginate(projected, params.page, params.pageSize);
  }

  async createOutlet(
    ctx: AuthenticatedContext,
    input: {
      code: string;
      name: string;
      contact_name?: string | null;
      phone?: string | null;
      address?: string | null;
      area?: string | null;
      notes?: string | null;
      is_active?: boolean;
    }
  ): Promise<Outlet> {
    this.requirePerm(ctx, 'outlets:write');
    return this.locks.withLocks(['outlets:write'], () => {
      const code = input.code.trim().toUpperCase();
      for (const existing of this.outlets.values()) {
        if (existing.code === code) {
          throw new DomainError(
            409,
            'OUTLET_CODE_EXISTS',
            `Kode outlet '${code}' sudah pernah digunakan dan tidak boleh dipakai ulang`
          );
        }
      }
      const now = new Date().toISOString();
      const outlet: Outlet = {
        id: crypto.randomUUID(),
        code,
        name: input.name.trim(),
        contact_name: input.contact_name?.trim() || null,
        phone: input.phone?.trim() || null,
        address: input.address?.trim() || null,
        area: input.area?.trim() || null,
        notes: input.notes?.trim() || null,
        is_active: input.is_active ?? true,
        created_at: now,
        created_by: ctx.userId,
        updated_at: now,
      };
      this.outlets.set(outlet.id, outlet);
      this.appendAudit(ctx, 'create_outlet', 'outlets', outlet.id, null, { code: outlet.code, name: outlet.name, is_active: outlet.is_active }, null);
      return this.projectOutletForRole(ctx, outlet);
    });
  }

  async updateOutlet(
    ctx: AuthenticatedContext,
    id: string,
    patch: Partial<Omit<Outlet, 'id' | 'code' | 'created_at' | 'created_by'>>
  ): Promise<Outlet> {
    this.requirePerm(ctx, 'outlets:write');
    return this.locks.withLocks([`outlet:${id}`], () => {
      const existing = this.outlets.get(id);
      if (!existing) throw new DomainError(404, 'OUTLET_NOT_FOUND', 'Outlet tidak ditemukan');
      const before = { name: existing.name, is_active: existing.is_active, area: existing.area };
      const updated: Outlet = {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.contact_name !== undefined ? { contact_name: patch.contact_name } : {}),
        ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
        ...(patch.address !== undefined ? { address: patch.address } : {}),
        ...(patch.area !== undefined ? { area: patch.area } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.is_active !== undefined ? { is_active: patch.is_active } : {}),
        updated_by: ctx.userId,
        updated_at: new Date().toISOString(),
      };
      this.outlets.set(id, updated);
      this.appendAudit(ctx, 'update_outlet', 'outlets', id, before, { name: updated.name, is_active: updated.is_active, area: updated.area }, null);
      return this.projectOutletForRole(ctx, updated);
    });
  }

  // =========================================================================
  // PRODUCTS & CATEGORIES
  // =========================================================================
  listCategories(ctx: AuthenticatedContext): ProductCategory[] {
    this.requirePerm(ctx, 'products:read');
    return Array.from(this.categories.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  async createCategory(ctx: AuthenticatedContext, name: string): Promise<ProductCategory> {
    this.requirePerm(ctx, 'products:write');
    const trimmed = name.trim();
    for (const c of this.categories.values()) {
      if (c.name.toLowerCase() === trimmed.toLowerCase()) {
        throw new DomainError(409, 'CATEGORY_EXISTS', `Kategori '${trimmed}' sudah ada`);
      }
    }
    const cat: ProductCategory = {
      id: crypto.randomUUID(),
      name: trimmed,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    this.categories.set(cat.id, cat);
    this.appendAudit(ctx, 'create_category', 'product_categories', cat.id, null, { name: cat.name }, null);
    return cat;
  }

  listProducts(
    ctx: AuthenticatedContext,
    params: { search?: string; categoryId?: string; activeOnly?: boolean; page?: number; pageSize?: number }
  ): PaginatedResponse<Product> {
    this.requirePerm(ctx, 'products:read');
    const q = (params.search ?? '').trim().toLowerCase();
    let list = Array.from(this.products.values()).map((p) => {
      const creator = this.users.get(p.created_by);
      const updater = p.updated_by ? this.users.get(p.updated_by) : undefined;
      return {
        ...p,
        category_name: p.category_id ? this.categories.get(p.category_id)?.name ?? null : null,
        created_by_name: creator?.full_name ?? 'Sistem',
        created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
        updated_by: p.updated_by ?? null,
        updated_by_name: updater?.full_name ?? null,
      };
    });
    if (params.activeOnly) list = list.filter((p) => p.is_active);
    if (params.categoryId) list = list.filter((p) => p.category_id === params.categoryId);
    if (q) {
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku ?? '').toLowerCase().includes(q) ||
          (p.category_name ?? '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    return this.paginate(list, params.page, params.pageSize);
  }

  async createProduct(
    ctx: AuthenticatedContext,
    input: {
      sku?: string | null;
      name: string;
      category_id?: string | null;
      base_unit: string;
      minimum_stock: number;
      branch_minimum_stock?: number;
      image_url?: string | null;
      sort_order?: number;
      is_active?: boolean;
    }
  ): Promise<Product> {
    this.requirePerm(ctx, 'products:write');
    return this.locks.withLocks(['products:write'], () => {
      const sku = input.sku?.trim().toUpperCase() || null;
      if (sku) {
        for (const p of this.products.values()) {
          if (p.sku?.toUpperCase() === sku) {
            throw new DomainError(409, 'SKU_EXISTS', `SKU '${sku}' sudah digunakan`);
          }
        }
      }
      if (input.category_id && !this.categories.has(input.category_id)) {
        throw new DomainError(400, 'INVALID_CATEGORY', 'Kategori produk tidak ditemukan');
      }
      if (input.image_url && !input.image_url.startsWith('data:image/')) {
        throw new DomainError(400, 'INVALID_PRODUCT_IMAGE', 'Gambar produk harus berformat PNG/JPG/WebP');
      }
      const now = new Date().toISOString();
      const minStock = roundQty(input.minimum_stock);
      const product: Product = {
        id: crypto.randomUUID(),
        sku,
        name: input.name.trim(),
        category_id: input.category_id ?? null,
        base_unit: input.base_unit.trim() || 'Pcs',
        minimum_stock: minStock,
        branch_minimum_stock:
          input.branch_minimum_stock !== undefined
            ? roundQty(input.branch_minimum_stock)
            : Math.max(Math.ceil(minStock / 4), 5),
        image_url: input.image_url ?? null,
        sort_order: input.sort_order ?? 100,
        is_active: input.is_active ?? true,
        created_at: now,
        created_by: ctx.userId,
        updated_by: null,
        updated_at: now,
      };
      this.products.set(product.id, product);
      this.appendAudit(ctx, 'create_product', 'products', product.id, null, { sku: product.sku, name: product.name, minimum_stock: product.minimum_stock, base_unit: product.base_unit }, null);
      return {
        ...product,
        category_name: product.category_id ? this.categories.get(product.category_id)?.name ?? null : null,
      };
    });
  }

  async updateProduct(
    ctx: AuthenticatedContext,
    id: string,
    patch: Partial<Omit<Product, 'id' | 'created_at' | 'created_by'>>
  ): Promise<Product> {
    this.requirePerm(ctx, 'products:write');
    return this.locks.withLocks([`product:${id}`], () => {
      const existing = this.products.get(id);
      if (!existing) throw new DomainError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan');
      if (patch.image_url && !patch.image_url.startsWith('data:image/')) {
        throw new DomainError(400, 'INVALID_PRODUCT_IMAGE', 'Gambar produk harus berformat PNG/JPG/WebP');
      }
      const before = {
        name: existing.name,
        minimum_stock: existing.minimum_stock,
        branch_minimum_stock: existing.branch_minimum_stock,
        is_active: existing.is_active,
      };
      const updated: Product = {
        ...existing,
        ...(patch.sku !== undefined ? { sku: patch.sku?.trim().toUpperCase() || null } : {}),
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.category_id !== undefined ? { category_id: patch.category_id } : {}),
        ...(patch.base_unit !== undefined ? { base_unit: patch.base_unit.trim() } : {}),
        ...(patch.minimum_stock !== undefined ? { minimum_stock: roundQty(patch.minimum_stock) } : {}),
        ...(patch.branch_minimum_stock !== undefined
          ? { branch_minimum_stock: roundQty(patch.branch_minimum_stock) }
          : {}),
        ...(patch.image_url !== undefined ? { image_url: patch.image_url } : {}),
        ...(patch.sort_order !== undefined ? { sort_order: patch.sort_order } : {}),
        ...(patch.is_active !== undefined ? { is_active: patch.is_active } : {}),
        updated_by: ctx.userId,
        updated_at: new Date().toISOString(),
      };
      this.products.set(id, updated);
      this.appendAudit(ctx, 'update_product', 'products', id, before, { name: updated.name, minimum_stock: updated.minimum_stock, branch_minimum_stock: updated.branch_minimum_stock, is_active: updated.is_active }, null);
      return {
        ...updated,
        category_name: updated.category_id ? this.categories.get(updated.category_id)?.name ?? null : null,
        updated_by_name: ctx.fullName,
      };
    });
  }

  // =========================================================================
  // ORDERS (PO) — Locked counters, Idempotent, Derived Status
  // =========================================================================
  private buildOrderWithProgress(order: InternalOrder): OrderWithProgress {
    const outlet = this.outlets.get(order.outlet_id);
    const creator = this.users.get(order.created_by);
    const itemsRaw = Array.from(this.orderItems.values())
      .filter((i) => i.order_id === order.id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));

    const allBalancesByProduct = new Map(
      this.computeAllBalances().map((b) => [b.product_id, b])
    );

    const items: OrderItemProgress[] = itemsRaw.map((oi) => {
      const product = this.products.get(oi.product_id);
      const allocatedFromProd = roundQty(
        Array.from(this.allocations.values())
          .filter((a) => {
            if (a.order_item_id !== oi.id) return false;
            const bi = this.batchItems.get(a.batch_item_id);
            if (!bi) return false;
            const batch = this.batches.get(bi.batch_id);
            return batch?.status === 'posted';
          })
          .reduce((sum, a) => sum + a.qty, 0)
      );
      const allocatedFromStock = roundQty(
        Array.from(this.stockAllocations.values())
          .filter((a) => a.order_item_id === oi.id)
          .reduce((sum, a) => sum + a.qty, 0)
      );
      const allocated = roundQty(allocatedFromProd + allocatedFromStock);
      const shipped = roundQty(
        Array.from(this.shipmentItems.values())
          .filter((si) => {
            if (si.order_item_id !== oi.id) return false;
            const sh = this.shipments.get(si.shipment_id);
            return sh?.status === 'dispatched' || sh?.status === 'delivered';
          })
          .reduce((sum, si) => sum + si.qty, 0)
      );
      const prodBalance = allBalancesByProduct.get(oi.product_id);

      return {
        id: oi.id,
        order_id: oi.order_id,
        product_id: oi.product_id,
        product_name: product?.name ?? 'Produk Tidak Dikenal',
        product_sku: product?.sku ?? null,
        ordered_qty: oi.ordered_qty,
        unit_snapshot: oi.unit_snapshot,
        notes: oi.notes,
        allocated_good_qty: allocated,
        allocated_from_production_qty: allocatedFromProd,
        allocated_from_stock_qty: allocatedFromStock,
        available_free_stock: prodBalance?.free_stock ?? 0,
        shipped_qty: shipped,
        remaining_production: roundQty(Math.max(oi.ordered_qty - allocated, 0)),
        remaining_ship: roundQty(Math.max(allocated - shipped, 0)),
        created_at: oi.created_at,
      };
    });

    const status = computeOrderStatus(items, order.cancelled_at);
    const updater = order.updated_by ? this.users.get(order.updated_by) : undefined;
    const timeline = this.buildOrderTimeline(order, outlet, items);
    return {
      ...order,
      outlet_code: outlet?.code ?? '???',
      outlet_name: outlet?.name ?? 'Outlet Tidak Dikenal',
      created_by_name: creator?.full_name ?? 'Sistem',
      created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
      order_source: creator?.roles.includes('outlet') ? 'branch' : 'central',
      updated_by: order.updated_by ?? null,
      updated_by_name: updater?.full_name ?? null,
      status,
      total_ordered_qty: roundQty(items.reduce((s, i) => s + i.ordered_qty, 0)),
      total_allocated_qty: roundQty(items.reduce((s, i) => s + i.allocated_good_qty, 0)),
      total_shipped_qty: roundQty(items.reduce((s, i) => s + i.shipped_qty, 0)),
      total_remaining_production: roundQty(items.reduce((s, i) => s + i.remaining_production, 0)),
      total_remaining_ship: roundQty(items.reduce((s, i) => s + i.remaining_ship, 0)),
      items,
      timeline,
    };
  }

  private buildOrderTimeline(
    order: InternalOrder,
    outlet: Outlet | undefined,
    items: OrderItemProgress[]
  ): OrderTimelineEvent[] {
    const events: OrderTimelineEvent[] = [];
    const getUserInfo = (uid: string | null | undefined) => {
      if (!uid) return { name: 'Sistem', role: 'Sistem' };
      const u = this.users.get(uid);
      return {
        name: u?.full_name ?? 'Sistem',
        role: u ? u.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
      };
    };

    const totalOrdered = roundQty(items.reduce((s, i) => s + i.ordered_qty, 0));
    const creatorInfo = getUserInfo(order.created_by);

    // 1. Order Created
    events.push({
      id: `evt-created-${order.id}`,
      type: 'order_created',
      title: 'Pesanan Cabang (PO) Dibuat',
      description: `Pesanan untuk [${outlet?.code ?? '???'}] ${outlet?.name ?? 'Outlet'} sebanyak ${items.length} jenis produk (${totalOrdered} unit) masuk ke sistem.${order.notes ? ` Catatan: "${order.notes}"` : ''}`,
      timestamp: order.created_at,
      actor_name: creatorInfo.name,
      actor_role: creatorInfo.role,
      ref_no: order.order_no,
    });

    // 2. Order Updates from Audit Logs
    for (const log of this.auditLogs) {
      if (log.entity_table === 'orders' && log.entity_id === order.id && log.action === 'update_order') {
        const actor = getUserInfo(log.actor_user_id);
        events.push({
          id: `evt-upd-${log.id}`,
          type: 'order_updated',
          title: 'Pesanan Diperbarui',
          description: log.reason ? `Revisi PO: ${log.reason}` : 'Rincian kuantitas atau catatan PO diperbarui.',
          timestamp: log.created_at,
          actor_name: actor.name,
          actor_role: actor.role,
          ref_no: order.order_no,
        });
      }
    }

    // 3. Direct Warehouse Free-Stock Allocations (grouped by timestamp + actor)
    const orderStockAllocs = Array.from(this.stockAllocations.values()).filter(
      (sa) => sa.order_id === order.id
    );
    const stockGroupMap = new Map<string, StockOrderAllocation[]>();
    for (const sa of orderStockAllocs) {
      const key = `${sa.created_at}|${sa.created_by}`;
      const arr = stockGroupMap.get(key) ?? [];
      arr.push(sa);
      stockGroupMap.set(key, arr);
    }
    for (const [key, grp] of stockGroupMap.entries()) {
      const first = grp[0];
      const actor = getUserInfo(first.created_by);
      const totalQty = roundQty(grp.reduce((s, g) => s + g.qty, 0));
      const detailText = grp
        .map((g) => `${this.products.get(g.product_id)?.name ?? g.product_name ?? 'Produk'} (${g.qty})`)
        .join(', ');
      events.push({
        id: `evt-stock-${key}`,
        type: 'stock_allocated',
        title: 'Pesanan Dipenuhi dari Stok Gudang',
        description: `${totalQty} unit dialokasikan langsung dari stok bebas gudang: ${detailText}.${first.notes ? ` (${first.notes})` : ''}`,
        timestamp: first.created_at,
        actor_name: actor.name,
        actor_role: actor.role,
        ref_no: 'STOK-GUDANG',
      });
    }

    // 4. Production Batch Allocations (grouped by batch_id)
    const orderProdAllocs = Array.from(this.allocations.values()).filter(
      (a) => a.order_id === order.id
    );
    const batchGroupMap = new Map<string, { batch: InternalBatch; allocs: ProductionAllocation[] }>();
    for (const a of orderProdAllocs) {
      const bi = this.batchItems.get(a.batch_item_id);
      const batch = bi ? this.batches.get(bi.batch_id) : undefined;
      if (!batch || batch.status !== 'posted') continue;
      const entry = batchGroupMap.get(batch.id) ?? { batch, allocs: [] };
      entry.allocs.push(a);
      batchGroupMap.set(batch.id, entry);
    }
    for (const { batch, allocs } of batchGroupMap.values()) {
      const actor = getUserInfo(batch.created_by);
      const totalQty = roundQty(allocs.reduce((s, a) => s + a.qty, 0));
      const detailText = allocs
        .map((a) => `${this.products.get(a.product_id)?.name ?? 'Produk'} (${a.qty})`)
        .join(', ');
      events.push({
        id: `evt-prod-${batch.id}`,
        type: 'production_allocated',
        title: 'Selesai Produksi & Dialokasikan ke PO',
        description: `Batch ${batch.batch_no} (PIC: ${batch.pic_name_snapshot}) mengalokasikan ${totalQty} unit hasil bagus: ${detailText}.`,
        timestamp: batch.posted_at ?? batch.created_at,
        actor_name: actor.name,
        actor_role: actor.role,
        ref_no: batch.batch_no,
      });
    }

    // 5. Shipments linked to this Order (Draft Created, Dispatched, Delivered, Cancelled)
    for (const sh of this.shipments.values()) {
      const linkedOrders = this.shipmentOrders.get(sh.id);
      if (!linkedOrders || !linkedOrders.has(order.id)) continue;
      const shItems = Array.from(this.shipmentItems.values()).filter(
        (si) => si.shipment_id === sh.id && si.order_id === order.id
      );
      const shQty = roundQty(shItems.reduce((s, si) => s + si.qty, 0));
      const detailText = shItems
        .map((si) => `${this.products.get(si.product_id)?.name ?? 'Produk'} (${si.qty})`)
        .join(', ');

      const shCreator = getUserInfo(sh.created_by);
      events.push({
        id: `evt-sj-create-${sh.id}`,
        type: 'shipment_created',
        title: 'Surat Jalan Disiapkan (Packing / QC)',
        description: `Surat Jalan ${sh.shipment_no} dibuat untuk ${shQty} unit: ${detailText}.`,
        timestamp: sh.created_at,
        actor_name: shCreator.name,
        actor_role: shCreator.role,
        ref_no: sh.shipment_no,
      });

      if (sh.dispatched_at) {
        const dispatcher = getUserInfo(sh.dispatched_by ?? sh.created_by);
        events.push({
          id: `evt-sj-dispatch-${sh.id}`,
          type: 'shipment_dispatched',
          title: 'Dalam Pengiriman ke Outlet (Dispatched)',
          description: `Pesanan (${shQty} unit) telah berangkat menuju ${outlet?.name ?? 'outlet'} bersama PIC Pengirim ${sh.pic_name_snapshot}.${sh.additional_notes ? ` Catatan: ${sh.additional_notes}` : ''}`,
          timestamp: sh.dispatched_at,
          actor_name: dispatcher.name,
          actor_role: dispatcher.role,
          ref_no: sh.shipment_no,
        });
      }

      if (sh.delivered_at) {
        events.push({
          id: `evt-sj-deliver-${sh.id}`,
          type: 'shipment_delivered',
          title: 'Pesanan Diterima oleh Cabang',
          description: `Surat Jalan ${sh.shipment_no} (${shQty} unit) telah diterima di ${outlet?.name ?? 'outlet'} oleh penerima: ${sh.received_by_name ?? 'Staf Outlet'}.`,
          timestamp: sh.delivered_at,
          actor_name: sh.received_by_name ?? 'Penerima Outlet',
          actor_role: 'Penerima Cabang',
          ref_no: sh.shipment_no,
        });
      }

      if (sh.cancelled_at) {
        const canceller = getUserInfo(sh.cancelled_by);
        events.push({
          id: `evt-sj-cancel-${sh.id}`,
          type: 'shipment_cancelled',
          title: 'Surat Jalan Dibatalkan',
          description: `${sh.shipment_no} dibatalkan. Alasan: ${sh.cancellation_reason ?? '—'}`,
          timestamp: sh.cancelled_at,
          actor_name: canceller.name,
          actor_role: canceller.role,
          ref_no: sh.shipment_no,
        });
      }
    }

    // 6. Order Cancelled
    if (order.cancelled_at) {
      const canceller = getUserInfo(order.cancelled_by);
      events.push({
        id: `evt-cancel-${order.id}`,
        type: 'order_cancelled',
        title: 'Pesanan Cabang Dibatalkan',
        description: `Alasan pembatalan: ${order.cancellation_reason ?? '—'}`,
        timestamp: order.cancelled_at,
        actor_name: canceller.name,
        actor_role: canceller.role,
        ref_no: order.order_no,
      });
    }

    // Sort newest event first (Shopee tracking order!)
    events.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    return events;
  }

  listOrders(
    ctx: AuthenticatedContext,
    params: {
      search?: string;
      outletId?: string;
      status?: OrderOperationalStatus | '';
      view?: 'active' | 'archived' | 'cancelled' | 'all';
      createdBy?: string;
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<OrderWithProgress> {
    this.requirePerm(ctx, 'orders:read');
    const q = (params.search ?? '').trim().toLowerCase();
    let list = Array.from(this.orders.values()).map((o) => this.buildOrderWithProgress(o));

    if (params.view === 'active') {
      list = list.filter((o) => o.status !== 'Terkirim' && o.status !== 'Dibatalkan');
    } else if (params.view === 'archived') {
      list = list.filter((o) => o.status === 'Terkirim');
    } else if (params.view === 'cancelled') {
      list = list.filter((o) => o.status === 'Dibatalkan');
    }

    if (params.outletId) list = list.filter((o) => o.outlet_id === params.outletId);
    if (params.status) list = list.filter((o) => o.status === params.status);
    if (params.createdBy) list = list.filter((o) => o.created_by === params.createdBy);
    if (params.dateFrom) list = list.filter((o) => o.order_date >= params.dateFrom!);
    if (params.dateTo) list = list.filter((o) => o.order_date <= params.dateTo!);
    if (q) {
      list = list.filter(
        (o) =>
          o.order_no.toLowerCase().includes(q) ||
          o.outlet_code.toLowerCase().includes(q) ||
          o.outlet_name.toLowerCase().includes(q) ||
          (o.created_by_name ?? '').toLowerCase().includes(q) ||
          o.items.some((i) => i.product_name.toLowerCase().includes(q))
      );
    }

    list.sort((a, b) => b.order_date.localeCompare(a.order_date) || b.created_at.localeCompare(a.created_at));
    return this.paginate(list, params.page, params.pageSize);
  }

  getOrderById(ctx: AuthenticatedContext, id: string): OrderWithProgress {
    this.requirePerm(ctx, 'orders:read');
    const order = this.orders.get(id);
    if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', 'Pesanan (PO) tidak ditemukan');
    return this.buildOrderWithProgress(order);
  }

  async createOrder(
    ctx: AuthenticatedContext,
    input: {
      outlet_id: string;
      order_date: string;
      requested_delivery_date?: string | null;
      notes?: string | null;
      items: Array<{ product_id: string; ordered_qty: number; notes?: string | null }>;
    },
    idempotencyKey?: string
  ): Promise<OrderWithProgress> {
    this.requirePerm(ctx, 'orders:write');

    const dateParts = parseIsoDateParts(input.order_date);
    const counterKey = `PO:${input.outlet_id}:${dateParts.periodMonth}`;
    const lockKeys = [`counter:${counterKey}`];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<OrderWithProgress>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const outlet = this.outlets.get(input.outlet_id);
      if (!outlet || !outlet.is_active) {
        throw new DomainError(400, 'OUTLET_INACTIVE', 'Outlet tidak ditemukan atau sudah nonaktif');
      }

      if (input.requested_delivery_date && input.requested_delivery_date < input.order_date) {
        throw new DomainError(
          400,
          'INVALID_DELIVERY_DATE',
          'Tanggal kirim yang diminta tidak boleh sebelum tanggal pesan'
        );
      }

      const seenProducts = new Set<string>();
      for (const item of input.items) {
        if (seenProducts.has(item.product_id)) {
          throw new DomainError(400, 'DUPLICATE_PRODUCT', 'Produk yang sama tidak boleh muncul dua kali dalam satu PO');
        }
        seenProducts.add(item.product_id);
        const prod = this.products.get(item.product_id);
        if (!prod || !prod.is_active) {
          throw new DomainError(400, 'PRODUCT_INACTIVE', 'Produk tidak ditemukan atau nonaktif');
        }
        if (item.ordered_qty <= 0) {
          throw new DomainError(400, 'INVALID_QTY', 'Kuantitas pesanan harus lebih dari 0');
        }
      }

      const nextVal = (this.counters.get(counterKey) ?? 0) + 1;
      this.counters.set(counterKey, nextVal);
      const orderNo = formatDocumentNumber(this.settings.po_pattern, {
        outletCode: outlet.code,
        seq: nextVal,
        month: dateParts.month,
        year: dateParts.year,
      });

      const now = new Date().toISOString();
      const orderId = crypto.randomUUID();
      const order: InternalOrder = {
        id: orderId,
        order_no: orderNo,
        outlet_id: outlet.id,
        order_date: input.order_date,
        requested_delivery_date: input.requested_delivery_date ?? null,
        notes: input.notes?.trim() || null,
        cancelled_at: null,
        cancelled_by: null,
        cancellation_reason: null,
        created_at: now,
        created_by: ctx.userId,
        updated_at: now,
      };
      this.orders.set(orderId, order);

      for (const item of input.items) {
        const prod = this.products.get(item.product_id)!;
        const oi: InternalOrderItem = {
          id: crypto.randomUUID(),
          order_id: orderId,
          product_id: prod.id,
          ordered_qty: roundQty(item.ordered_qty),
          unit_snapshot: prod.base_unit,
          notes: item.notes?.trim() || null,
          created_at: now,
        };
        this.orderItems.set(oi.id, oi);
      }

      const result = this.buildOrderWithProgress(order);
      this.appendAudit(
        ctx,
        'create_order',
        'orders',
        orderId,
        null,
        { order_no: orderNo, outlet_code: outlet.code, item_count: input.items.length },
        input.notes ?? null
      );
      this.saveIdempotency(ctx.userId, idempotencyKey, 'create_order', result);
      return result;
    });
  }

  async updateOrder(
    ctx: AuthenticatedContext,
    orderId: string,
    input: {
      requested_delivery_date?: string | null;
      notes?: string | null;
      reason: string;
      items: Array<{ product_id: string; ordered_qty: number; notes?: string | null }>;
    }
  ): Promise<OrderWithProgress> {
    this.requirePerm(ctx, 'orders:write');
    return this.locks.withLocks([`order:${orderId}`], () => {
      const order = this.orders.get(orderId);
      if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', 'PO tidak ditemukan');
      if (order.cancelled_at) {
        throw new DomainError(409, 'ORDER_CANCELLED', 'PO yang sudah dibatalkan tidak dapat diubah');
      }

      const current = this.buildOrderWithProgress(order);
      if (current.status === 'Terkirim') {
        throw new DomainError(409, 'ORDER_COMPLETED', 'PO yang sudah terkirim penuh tidak dapat diubah');
      }

      const existingByProduct = new Map(current.items.map((i) => [i.product_id, i]));
      const incomingProductIds = new Set(input.items.map((i) => i.product_id));

      // Prevent removing an item that already has production allocation or shipment
      for (const existingItem of current.items) {
        if (!incomingProductIds.has(existingItem.product_id)) {
          if (existingItem.allocated_good_qty > 0 || existingItem.shipped_qty > 0) {
            throw new DomainError(
              409,
              'ITEM_IN_PROGRESS',
              `Produk ${existingItem.product_name} sudah dialokasikan/dikirim dan tidak dapat dihapus dari PO`
            );
          }
        }
      }

      for (const inc of input.items) {
        const prod = this.products.get(inc.product_id);
        if (!prod || !prod.is_active) {
          throw new DomainError(400, 'PRODUCT_INACTIVE', 'Produk tidak ditemukan atau nonaktif');
        }
        const ex = existingByProduct.get(inc.product_id);
        if (ex) {
          const floor = Math.max(ex.allocated_good_qty, ex.shipped_qty);
          if (inc.ordered_qty < floor) {
            throw new DomainError(
              409,
              'QTY_BELOW_PROGRESS',
              `Qty baru untuk ${ex.product_name} (${inc.ordered_qty}) tidak boleh kurang dari qty yang sudah dialokasikan/dikirim (${floor})`
            );
          }
        }
      }

      const beforeSnapshot = {
        requested_delivery_date: order.requested_delivery_date,
        notes: order.notes,
        items: current.items.map((i) => ({ product_id: i.product_id, ordered_qty: i.ordered_qty })),
      };

      // Apply updates
      for (const existingItem of current.items) {
        if (!incomingProductIds.has(existingItem.product_id)) {
          this.orderItems.delete(existingItem.id);
        }
      }

      const now = new Date().toISOString();
      for (const inc of input.items) {
        const ex = existingByProduct.get(inc.product_id);
        if (ex) {
          const raw = this.orderItems.get(ex.id)!;
          raw.ordered_qty = roundQty(inc.ordered_qty);
          raw.notes = inc.notes?.trim() || null;
        } else {
          const prod = this.products.get(inc.product_id)!;
          const oi: InternalOrderItem = {
            id: crypto.randomUUID(),
            order_id: orderId,
            product_id: prod.id,
            ordered_qty: roundQty(inc.ordered_qty),
            unit_snapshot: prod.base_unit,
            notes: inc.notes?.trim() || null,
            created_at: now,
          };
          this.orderItems.set(oi.id, oi);
        }
      }

      order.requested_delivery_date = input.requested_delivery_date ?? order.requested_delivery_date;
      order.notes = input.notes !== undefined ? input.notes?.trim() || null : order.notes;
      order.updated_at = now;
      order.updated_by = ctx.userId;

      const updated = this.buildOrderWithProgress(order);
      this.appendAudit(
        ctx,
        'update_order',
        'orders',
        orderId,
        beforeSnapshot,
        {
          requested_delivery_date: order.requested_delivery_date,
          notes: order.notes,
          items: updated.items.map((i) => ({ product_id: i.product_id, ordered_qty: i.ordered_qty })),
        },
        input.reason.trim()
      );
      return updated;
    });
  }

  async cancelOrder(
    ctx: AuthenticatedContext,
    orderId: string,
    reason: string
  ): Promise<OrderWithProgress> {
    this.requirePerm(ctx, 'orders:cancel');
    return this.locks.withLocks([`order:${orderId}`], () => {
      const order = this.orders.get(orderId);
      if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', 'PO tidak ditemukan');
      if (order.cancelled_at) {
        throw new DomainError(409, 'ALREADY_CANCELLED', 'PO sudah dibatalkan sebelumnya');
      }
      const progress = this.buildOrderWithProgress(order);
      if (progress.total_shipped_qty > 0) {
        throw new DomainError(
          409,
          'ORDER_HAS_SHIPMENTS',
          'PO yang sudah memiliki pengiriman tidak dapat dibatalkan; gunakan proses retur/penyesuaian terpisah'
        );
      }

      const beforeAllocated = progress.total_allocated_qty;
      const now = new Date().toISOString();
      order.cancelled_at = now;
      order.cancelled_by = ctx.userId;
      order.cancellation_reason = reason.trim();
      order.updated_at = now;
      order.updated_by = ctx.userId;

      // Cancel any DRAFT shipments linked to this cancelled PO so reserved stock returns cleanly to Gudang Pusat
      for (const sh of this.shipments.values()) {
        if (sh.status === 'draft' && this.shipmentOrders.get(sh.id)?.has(orderId)) {
          sh.status = 'cancelled';
          sh.cancelled_at = now;
          sh.cancelled_by = ctx.userId;
          sh.cancellation_reason = `Otomatis dibatalkan karena ${order.order_no} dibatalkan`;
        }
      }

      const updated = this.buildOrderWithProgress(order);
      this.appendAudit(
        ctx,
        'cancel_order',
        'orders',
        orderId,
        { status: progress.status, cancelled_at: null, allocated_qty: beforeAllocated },
        { status: updated.status, cancelled_at: now, released_to_central_free_stock: beforeAllocated },
        reason.trim()
      );
      return updated;
    });
  }

  /**
   * Fulfill an order directly from existing available free stock in Gudang/Inventory
   * (without having to post a new production batch).
   */
  async fulfillOrderFromStock(
    ctx: AuthenticatedContext,
    orderId: string,
    input: {
      notes?: string | null;
      items: Array<{ order_item_id: string; qty: number }>;
    },
    idempotencyKey?: string
  ): Promise<OrderWithProgress> {
    this.requirePerm(ctx, 'orders:fulfill_stock');

    const orderPreview = this.orders.get(orderId);
    if (!orderPreview) throw new DomainError(404, 'ORDER_NOT_FOUND', 'PO tidak ditemukan');

    const lockKeys = [
      `order:${orderId}`,
      ...input.items.map((i) => `order_item:${i.order_item_id}`),
      ...input.items
        .map((i) => this.orderItems.get(i.order_item_id)?.product_id)
        .filter((pid): pid is string => Boolean(pid))
        .map((pid) => `product:${pid}`),
    ];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<OrderWithProgress>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const order = this.orders.get(orderId);
      if (!order) throw new DomainError(404, 'ORDER_NOT_FOUND', 'PO tidak ditemukan');
      if (order.cancelled_at) {
        throw new DomainError(409, 'ORDER_CANCELLED', 'PO yang sudah dibatalkan tidak dapat dipenuhi');
      }

      const current = this.buildOrderWithProgress(order);
      if (current.status === 'Terkirim') {
        throw new DomainError(409, 'ORDER_COMPLETED', 'PO sudah terkirim penuh');
      }

      const balancesByProduct = new Map(
        this.computeAllBalances().map((b) => [b.product_id, b])
      );
      const reqPerProduct = new Map<string, number>();
      const seenItemIds = new Set<string>();

      // Pre-validate all requested stock allocations
      for (const req of input.items) {
        if (seenItemIds.has(req.order_item_id)) {
          throw new DomainError(400, 'DUPLICATE_ITEM', 'Item PO duplikat pada pemenuhan stok');
        }
        seenItemIds.add(req.order_item_id);

        const itemProgress = current.items.find((i) => i.id === req.order_item_id);
        if (!itemProgress) {
          throw new DomainError(400, 'INVALID_ORDER_ITEM', 'Item tidak ditemukan pada PO ini');
        }
        const qty = roundQty(req.qty);
        if (qty <= 0) {
          throw new DomainError(400, 'INVALID_QTY', 'Jumlah pemenuhan harus lebih dari 0');
        }
        if (qty > itemProgress.remaining_production) {
          throw new DomainError(
            409,
            'EXCEEDS_ORDER_NEED',
            `Jumlah alokasi stok untuk ${itemProgress.product_name} (${qty}) melebihi sisa kebutuhan PO (${itemProgress.remaining_production})`
          );
        }

        const nextProdReq = roundQty((reqPerProduct.get(itemProgress.product_id) ?? 0) + qty);
        const freeStock = balancesByProduct.get(itemProgress.product_id)?.free_stock ?? 0;
        if (nextProdReq > freeStock) {
          throw new DomainError(
            409,
            'INSUFFICIENT_FREE_STOCK',
            `Stok bebas gudang untuk ${itemProgress.product_name} tidak mencukupi (tersedia bebas: ${freeStock} ${itemProgress.unit_snapshot}, diminta: ${nextProdReq})`,
            { product_id: itemProgress.product_id, available_free_stock: freeStock, requested: nextProdReq }
          );
        }
        reqPerProduct.set(itemProgress.product_id, nextProdReq);
      }

      const now = new Date().toISOString();
      const summaryItems: Array<{ product_name: string; qty: number }> = [];

      for (const req of input.items) {
        const itemProgress = current.items.find((i) => i.id === req.order_item_id)!;
        const alloc: StockOrderAllocation = {
          id: crypto.randomUUID(),
          product_id: itemProgress.product_id,
          product_name: itemProgress.product_name,
          order_id: order.id,
          order_no: order.order_no,
          order_item_id: itemProgress.id,
          qty: roundQty(req.qty),
          notes: input.notes?.trim() || 'Pemenuhan langsung dari stok bebas gudang',
          created_at: now,
          created_by: ctx.userId,
          created_by_name: ctx.fullName,
        };
        this.stockAllocations.set(alloc.id, alloc);
        summaryItems.push({ product_name: itemProgress.product_name, qty: alloc.qty });
      }

      order.updated_at = now;
      order.updated_by = ctx.userId;

      const updated = this.buildOrderWithProgress(order);
      this.appendAudit(
        ctx,
        'fulfill_order_from_stock',
        'orders',
        orderId,
        { status: current.status, total_allocated: current.total_allocated_qty },
        {
          order_no: order.order_no,
          status: updated.status,
          total_allocated: updated.total_allocated_qty,
          allocated_items: summaryItems,
        },
        input.notes?.trim() || 'Pemenuhan pesanan cabang langsung dari stok bebas gudang'
      );
      this.saveIdempotency(ctx.userId, idempotencyKey, 'fulfill_order_from_stock', updated);
      return updated;
    });
  }
  // =========================================================================
  private buildProductionBatch(batch: InternalBatch): ProductionBatch {
    const rawItems = Array.from(this.batchItems.values()).filter((i) => i.batch_id === batch.id);
    const batchItemIds = new Set(rawItems.map((i) => i.id));
    const batchAllocs = Array.from(this.allocations.values())
      .filter((a) => {
        if (!batchItemIds.has(a.batch_item_id)) return false;
        const ord = this.orders.get(a.order_id);
        return Boolean(ord && !ord.cancelled_at);
      })
      .map((a) => {
        const order = this.orders.get(a.order_id);
        const outlet = order ? this.outlets.get(order.outlet_id) : undefined;
        const product = this.products.get(a.product_id);
        return {
          ...a,
          product_name: product?.name ?? 'Produk',
          order_no: order?.order_no ?? 'PO',
          outlet_code: outlet?.code ?? '',
        };
      });

    const items: ProductionBatchItem[] = rawItems.map((item) => {
      const prod = this.products.get(item.product_id);
      const allocated = roundQty(
        batchAllocs.filter((a) => a.batch_item_id === item.id).reduce((s, a) => s + a.qty, 0)
      );
      return {
        ...item,
        product_name: prod?.name ?? 'Produk',
        allocated_qty: allocated,
        unallocated_free_qty: roundQty(Math.max(item.good_qty - allocated, 0)),
      };
    });

    const creator = this.users.get(batch.created_by);
    const updater = batch.updated_by ? this.users.get(batch.updated_by) : undefined;
    const batchUsages = this.rawMaterialUsages.filter((u) => u.production_batch_id === batch.id);
    const materialUsageCost = batchUsages.reduce((s, u) => s + u.total_cost_idr, 0);
    const materialRejectCost = batchUsages.reduce((s, u) => s + u.reject_cost_idr, 0);
    return {
      ...batch,
      created_by_name: creator?.full_name ?? 'Sistem',
      created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
      updated_by: batch.updated_by ?? null,
      updated_by_name: updater?.full_name ?? null,
      items,
      allocations: batchAllocs,
      material_usage_cost_idr: materialUsageCost,
      material_reject_cost_idr: materialRejectCost,
    };
  }

  private canViewFinancialCosts(roles: AppRole[]): boolean {
    return roles.includes('master') || roles.includes('supervisor');
  }

  private sanitizeProductionBatchForRole(
    ctx: AuthenticatedContext,
    batch: ProductionBatch
  ): ProductionBatch {
    if (this.canViewFinancialCosts(ctx.roles)) return batch;
    const { material_usage_cost_idr: _u, material_reject_cost_idr: _r, ...safe } = batch;
    return safe;
  }

  listProductionBatches(
    ctx: AuthenticatedContext,
    params: {
      search?: string;
      createdBy?: string;
      dateFrom?: string;
      dateTo?: string;
      qcFilter?: 'all' | 'good' | 'reject';
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<ProductionBatch> {
    this.requirePerm(ctx, 'production:read');
    const q = (params.search ?? '').trim().toLowerCase();
    let list = Array.from(this.batches.values()).map((b) =>
      this.sanitizeProductionBatchForRole(ctx, this.buildProductionBatch(b))
    );
    if (params.createdBy) list = list.filter((b) => b.created_by === params.createdBy);
    if (params.dateFrom) list = list.filter((b) => b.production_date >= params.dateFrom!);
    if (params.dateTo) list = list.filter((b) => b.production_date <= params.dateTo!);
    if (params.qcFilter === 'good') {
      list = list.filter((b) => b.items.some((i) => i.good_qty > 0));
    } else if (params.qcFilter === 'reject') {
      list = list.filter((b) => b.items.some((i) => i.reject_qty > 0));
    }
    if (q) {
      list = list.filter(
        (b) =>
          b.batch_no.toLowerCase().includes(q) ||
          b.pic_name_snapshot.toLowerCase().includes(q) ||
          (b.created_by_name ?? '').toLowerCase().includes(q) ||
          b.items.some((i) => (i.product_name ?? '').toLowerCase().includes(q))
      );
    }
    list = list.filter((b) => b.status !== 'voided');
    list.sort((a, b) => b.production_date.localeCompare(a.production_date) || b.created_at.localeCompare(a.created_at));
    return this.paginate(list, params.page, params.pageSize);
  }

  async masterUpdateProductionBatch(
    ctx: AuthenticatedContext,
    batchId: string,
    input: {
      production_date?: string;
      production_time?: string;
      pic_name_snapshot?: string;
      notes?: string | null;
      reason?: string;
      items?: Array<{
        item_id: string;
        good_qty: number;
        reject_qty: number;
        reject_reason?: string | null;
        notes?: string | null;
      }>;
    }
  ): Promise<ProductionBatch> {
    if (!hasPermission(ctx.roles, 'production:write') && !hasPermission(ctx.roles, 'master:edit_any_data')) {
      throw new DomainError(403, 'FORBIDDEN', 'Anda tidak memiliki izin mengubah batch produksi');
    }
    return this.locks.withLocks([`batch:${batchId}`], () => {
      const batch = this.batches.get(batchId);
      if (!batch || batch.status === 'voided') {
        throw new DomainError(404, 'BATCH_NOT_FOUND', 'Batch produksi tidak ditemukan');
      }

      const beforeBuilt = this.buildProductionBatch(batch);
      const now = new Date().toISOString();

      if (input.items) {
        for (const patchItem of input.items) {
          const bi = this.batchItems.get(patchItem.item_id);
          if (!bi || bi.batch_id !== batchId) {
            throw new DomainError(400, 'INVALID_BATCH_ITEM', 'Item batch tidak ditemukan');
          }
          if (patchItem.good_qty + patchItem.reject_qty <= 0) {
            throw new DomainError(400, 'ZERO_PRODUCTION', 'Hasil bagus + reject harus > 0');
          }
          if (patchItem.reject_qty > 0 && (!patchItem.reject_reason || patchItem.reject_reason.trim().length < 3)) {
            throw new DomainError(400, 'REJECT_REASON_REQUIRED', 'Alasan reject wajib diisi minimal 3 karakter');
          }
          const allocated = beforeBuilt.items.find((x) => x.id === bi.id)?.allocated_qty ?? 0;
          if (patchItem.good_qty < allocated) {
            throw new DomainError(
              409,
              'GOOD_QTY_BELOW_ALLOCATED',
              `Hasil bagus baru (${patchItem.good_qty}) tidak boleh kurang dari yang sudah dialokasikan ke PO (${allocated})`
            );
          }
          const delta = roundQty(patchItem.good_qty - bi.good_qty);
          if (delta !== 0) {
            const onHand = this.getProductOnHand(bi.product_id);
            if (!this.settings.allow_negative_stock && onHand + delta < 0) {
              throw new DomainError(409, 'NEGATIVE_STOCK_BLOCKED', 'Perubahan batch ditolak karena akan membuat stok negatif');
            }
            this.appendMovement({
              product_id: bi.product_id,
              movement_type: 'correction',
              qty_delta: delta,
              unit_snapshot: bi.unit_snapshot,
              business_date: input.production_date ?? batch.production_date,
              source_table: 'master_batch_edit',
              source_id: crypto.randomUUID(),
              source_ref: `${batch.batch_no} (Edit)`,
              reason: input.reason?.trim() || `Pembaruan batch ${batch.batch_no} oleh ${ctx.fullName}`,
              created_by: ctx.userId,
              reverses_movement_id: null,
            });
          }
          bi.good_qty = roundQty(patchItem.good_qty);
          bi.reject_qty = roundQty(patchItem.reject_qty);
          bi.reject_reason = patchItem.reject_qty > 0 ? patchItem.reject_reason!.trim() : null;
          if (patchItem.notes !== undefined) bi.notes = patchItem.notes?.trim() || null;
        }
      }

      if (input.production_date !== undefined) batch.production_date = input.production_date;
      if (input.production_time !== undefined) batch.production_time = input.production_time;
      if (input.pic_name_snapshot !== undefined) batch.pic_name_snapshot = input.pic_name_snapshot.trim();
      if (input.notes !== undefined) batch.notes = input.notes?.trim() || null;
      batch.updated_at = now;
      batch.updated_by = ctx.userId;

      // Resynchronize Raw Material consumption when batch quantities/date change
      this.reverseProductionMaterialConsumption(batchId);
      const updatedBatchItems = Array.from(this.batchItems.values()).filter((i) => i.batch_id === batchId);
      const warnings = this.applyProductionMaterialConsumption(ctx, batch, updatedBatchItems);

      const afterBuilt = this.buildProductionBatch(batch);
      if (warnings.length > 0) afterBuilt.material_warnings = warnings;
      this.appendAudit(
        ctx,
        'master_update_production_batch',
        'production_batches',
        batchId,
        {
          batch_no: beforeBuilt.batch_no,
          pic: beforeBuilt.pic_name_snapshot,
          notes: beforeBuilt.notes,
          items: beforeBuilt.items.map((i) => ({ id: i.id, good: i.good_qty, reject: i.reject_qty })),
        },
        {
          batch_no: afterBuilt.batch_no,
          pic: afterBuilt.pic_name_snapshot,
          notes: afterBuilt.notes,
          items: afterBuilt.items.map((i) => ({ id: i.id, good: i.good_qty, reject: i.reject_qty })),
        },
        input.reason?.trim() || `Pembaruan batch produksi oleh ${ctx.fullName}`
      );
      return this.sanitizeProductionBatchForRole(ctx, afterBuilt);
    });
  }

  async voidProductionBatch(
    ctx: AuthenticatedContext,
    batchId: string,
    reason?: string
  ): Promise<{ voided: boolean; batch_no: string }> {
    if (!hasPermission(ctx.roles, 'production:write') && !hasPermission(ctx.roles, 'master:edit_any_data')) {
      throw new DomainError(403, 'FORBIDDEN', 'Anda tidak memiliki izin menghapus/membatalkan batch produksi');
    }
    return this.locks.withLocks([`batch:${batchId}`], () => {
      const batch = this.batches.get(batchId);
      if (!batch || batch.status === 'voided') {
        throw new DomainError(404, 'BATCH_NOT_FOUND', 'Batch produksi tidak ditemukan');
      }
      const built = this.buildProductionBatch(batch);
      const totalAllocated = built.items.reduce((s, i) => s + (i.allocated_qty ?? 0), 0);
      if (totalAllocated > 0) {
        throw new DomainError(
          409,
          'BATCH_HAS_ALLOCATIONS',
          `Batch ${batch.batch_no} tidak dapat dihapus karena ${totalAllocated} unit sudah dialokasikan ke PO aktif.`
        );
      }

      for (const item of built.items) {
        if (item.good_qty > 0) {
          const onHand = this.getProductOnHand(item.product_id);
          if (!this.settings.allow_negative_stock && onHand < item.good_qty) {
            throw new DomainError(
              409,
              'INSUFFICIENT_STOCK_FOR_VOID',
              `Stok gudang ${item.product_name} (${onHand}) lebih kecil dari hasil batch (${item.good_qty}) sehingga tidak dapat dihapus`
            );
          }
        }
      }

      const today = getJakartaDateParts().isoDate;
      for (const item of built.items) {
        if (item.good_qty > 0) {
          this.appendMovement({
            product_id: item.product_id,
            movement_type: 'correction',
            qty_delta: -item.good_qty,
            unit_snapshot: item.unit_snapshot,
            business_date: today,
            source_table: 'production_batches',
            source_id: batch.id,
            source_ref: `${batch.batch_no} (Hapus)`,
            reason: reason?.trim() || `Pembatalan/hapus batch ${batch.batch_no} oleh ${ctx.fullName}`,
            created_by: ctx.userId,
            reverses_movement_id: null,
          });
        }
      }

      batch.status = 'voided';
      batch.updated_at = new Date().toISOString();
      batch.updated_by = ctx.userId;

      // Restore raw materials consumed by this voided production batch
      this.reverseProductionMaterialConsumption(batchId);

      this.appendAudit(
        ctx,
        'void_production_batch',
        'production_batches',
        batchId,
        { batch_no: batch.batch_no, status: 'posted' },
        { batch_no: batch.batch_no, status: 'voided' },
        reason?.trim() || `Batch dihapus oleh ${ctx.fullName}`
      );
      return { voided: true, batch_no: batch.batch_no };
    });
  }

  async postProductionBatch(
    ctx: AuthenticatedContext,
    input: {
      production_date: string;
      production_time?: string;
      pic_name_snapshot: string;
      notes?: string | null;
      items: Array<{
        product_id: string;
        good_qty: number;
        reject_qty: number;
        reject_reason?: string | null;
        notes?: string | null;
      }>;
      allocations?: Array<{
        product_id: string;
        order_id: string;
        order_item_id: string;
        qty: number;
      }>;
      material_overrides?: Array<{
        raw_material_id: string;
        qty_used: number;
        notes?: string | null;
      }>;
    },
    idempotencyKey?: string
  ): Promise<ProductionBatch> {
    this.requirePerm(ctx, 'production:write');
    if (input.allocations && input.allocations.length > 0) {
      this.requirePerm(ctx, 'production:allocate');
    }

    const lockKeys = [
      ...input.items.map((i) => `product:${i.product_id}`),
      ...(input.allocations ?? []).map((a) => `order_item:${a.order_item_id}`),
    ];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<ProductionBatch>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const itemsByProduct = new Map<string, (typeof input.items)[number]>();
      for (const item of input.items) {
        if (itemsByProduct.has(item.product_id)) {
          throw new DomainError(400, 'DUPLICATE_BATCH_PRODUCT', 'Produk duplikat dalam satu batch produksi');
        }
        const prod = this.products.get(item.product_id);
        if (!prod || !prod.is_active) {
          throw new DomainError(400, 'PRODUCT_INACTIVE', 'Produk tidak ditemukan atau nonaktif');
        }
        if (item.good_qty + item.reject_qty <= 0) {
          throw new DomainError(400, 'ZERO_PRODUCTION', 'Hasil bagus + reject harus lebih dari 0');
        }
        if (item.reject_qty > 0 && (!item.reject_reason || item.reject_reason.trim().length < 3)) {
          throw new DomainError(400, 'REJECT_REASON_REQUIRED', 'Alasan reject wajib diisi minimal 3 karakter');
        }
        itemsByProduct.set(item.product_id, item);
      }

      // Validate all allocations before writing anything
      const allocSumByProduct = new Map<string, number>();
      const allocSumByOrderItem = new Map<string, number>();

      for (const alloc of input.allocations ?? []) {
        const batchItem = itemsByProduct.get(alloc.product_id);
        if (!batchItem) {
          throw new DomainError(400, 'ALLOC_PRODUCT_NOT_IN_BATCH', 'Alokasi merujuk produk yang tidak ada di batch ini');
        }
        const oi = this.orderItems.get(alloc.order_item_id);
        if (!oi || oi.order_id !== alloc.order_id || oi.product_id !== alloc.product_id) {
          throw new DomainError(400, 'INVALID_ORDER_ITEM', 'Baris PO tidak sesuai dengan produk yang dialokasikan');
        }
        const order = this.orders.get(oi.order_id);
        if (!order || order.cancelled_at) {
          throw new DomainError(409, 'ORDER_CANCELLED', 'Tidak dapat mengalokasikan produksi ke PO yang dibatalkan');
        }

        const nextProdSum = roundQty((allocSumByProduct.get(alloc.product_id) ?? 0) + alloc.qty);
        if (nextProdSum > roundQty(batchItem.good_qty)) {
          throw new DomainError(
            409,
            'ALLOC_EXCEEDS_GOOD_QTY',
            `Total alokasi (${nextProdSum}) melebihi hasil produksi bagus (${batchItem.good_qty})`
          );
        }
        allocSumByProduct.set(alloc.product_id, nextProdSum);

        // Compute existing allocated for order_item (both production & free-stock allocations)
        const alreadyAllocated = this.getAllocatedForOrderItem(oi.id);
        const remainingNeed = roundQty(Math.max(oi.ordered_qty - alreadyAllocated, 0));
        const nextOrderItemAlloc = roundQty((allocSumByOrderItem.get(oi.id) ?? 0) + alloc.qty);
        if (nextOrderItemAlloc > remainingNeed) {
          throw new DomainError(
            409,
            'ALLOC_EXCEEDS_ORDER_NEED',
            `Alokasi (${nextOrderItemAlloc}) melebihi sisa kebutuhan produksi PO (${remainingNeed})`
          );
        }
        allocSumByOrderItem.set(oi.id, nextOrderItemAlloc);
      }

      // Commit batch + ledger movements (good_qty ONLY!) + allocations
      const now = new Date().toISOString();
      const batchId = crypto.randomUUID();
      const seq = (this.counters.get(`PRD:${input.production_date}`) ?? 0) + 1;
      this.counters.set(`PRD:${input.production_date}`, seq);
      const batchNo = `PRD/${input.production_date.replace(/-/g, '')}/${String(seq).padStart(3, '0')}`;

      const currentWibTime = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date());

      const batch: InternalBatch = {
        id: batchId,
        batch_no: batchNo,
        production_date: input.production_date,
        production_time: input.production_time?.trim() || currentWibTime,
        pic_user_id: ctx.userId,
        pic_name_snapshot: input.pic_name_snapshot.trim(),
        status: 'posted',
        notes: input.notes?.trim() || null,
        posted_at: now,
        posted_by: ctx.userId,
        created_at: now,
        created_by: ctx.userId,
      };
      this.batches.set(batchId, batch);

      const batchItemIdByProduct = new Map<string, string>();
      for (const item of input.items) {
        const prod = this.products.get(item.product_id)!;
        const biId = crypto.randomUUID();
        const bi: ProductionBatchItem = {
          id: biId,
          batch_id: batchId,
          product_id: prod.id,
          good_qty: roundQty(item.good_qty),
          reject_qty: roundQty(item.reject_qty),
          reject_reason: item.reject_qty > 0 ? item.reject_reason!.trim() : null,
          unit_snapshot: prod.base_unit,
          notes: item.notes?.trim() || null,
        };
        this.batchItems.set(biId, bi);
        batchItemIdByProduct.set(prod.id, biId);

        // CRITICAL RULE: ONLY good_qty enters inventory ledger. Reject NEVER increases stock.
        if (bi.good_qty > 0) {
          this.appendMovement({
            product_id: prod.id,
            movement_type: 'production_good',
            qty_delta: bi.good_qty,
            unit_snapshot: prod.base_unit,
            business_date: input.production_date,
            source_table: 'production_batches',
            source_id: batchId,
            source_ref: batchNo,
            reason: input.notes?.trim() || `Hasil produksi bagus ${batchNo}`,
            created_by: ctx.userId,
            reverses_movement_id: null,
          });
        }
      }

      for (const alloc of input.allocations ?? []) {
        const biId = batchItemIdByProduct.get(alloc.product_id)!;
        const pa: ProductionAllocation = {
          id: crypto.randomUUID(),
          batch_item_id: biId,
          product_id: alloc.product_id,
          order_item_id: alloc.order_item_id,
          order_id: alloc.order_id,
          qty: roundQty(alloc.qty),
          created_at: now,
          created_by: ctx.userId,
        };
        this.allocations.set(pa.id, pa);
      }

      // Automatically deduct raw materials from BOM recipes (or kitchen overrides) & compute Rupiah cost
      const createdBatchItems = Array.from(this.batchItems.values()).filter((i) => i.batch_id === batchId);
      const materialWarnings = this.applyProductionMaterialConsumption(
        ctx,
        batch,
        createdBatchItems,
        input.material_overrides
      );

      const result = this.buildProductionBatch(batch);
      if (materialWarnings.length > 0) {
        result.material_warnings = materialWarnings;
      }
      this.appendAudit(
        ctx,
        'post_production_batch',
        'production_batches',
        batchId,
        null,
        {
          batch_no: batchNo,
          total_good: input.items.reduce((s, i) => s + i.good_qty, 0),
          total_reject: input.items.reduce((s, i) => s + i.reject_qty, 0),
          allocation_count: (input.allocations ?? []).length,
        },
        input.notes ?? null
      );
      const safeResult = this.sanitizeProductionBatchForRole(ctx, result);
      this.saveIdempotency(ctx.userId, idempotencyKey, 'post_production_batch', safeResult);
      return safeResult;
    });
  }

  // =========================================================================
  // INVENTORY LEDGER & ADJUSTMENTS
  // =========================================================================
  getProductOnHand(productId: string): number {
    return roundQty(
      this.movements
        .filter((m) => m.product_id === productId)
        .reduce((sum, m) => sum + m.qty_delta, 0)
    );
  }

  getInventoryBalances(
    ctx: AuthenticatedContext,
    params?: { search?: string; categoryId?: string; status?: string; page?: number; pageSize?: number }
  ): PaginatedResponse<InventoryBalance> {
    this.requirePerm(ctx, 'inventory:read');
    const balances = this.computeAllBalances();
    let filtered = balances;
    const q = (params?.search ?? '').trim().toLowerCase();
    if (params?.categoryId) filtered = filtered.filter((b) => b.category_id === params.categoryId);
    if (params?.status) filtered = filtered.filter((b) => b.status === params.status);
    if (q) {
      filtered = filtered.filter(
        (b) =>
          b.product_name.toLowerCase().includes(q) ||
          (b.sku ?? '').toLowerCase().includes(q) ||
          (b.category_name ?? '').toLowerCase().includes(q)
      );
    }
    return this.paginate(filtered, params?.page, params?.pageSize);
  }

  private computeAllBalances(): InventoryBalance[] {
    const ledgerByProduct = new Map<string, number>();
    for (const m of this.movements) {
      ledgerByProduct.set(m.product_id, roundQty((ledgerByProduct.get(m.product_id) ?? 0) + m.qty_delta));
    }

    const allocByProduct = new Map<string, number>();
    for (const a of this.allocations.values()) {
      const bi = this.batchItems.get(a.batch_item_id);
      const batch = bi ? this.batches.get(bi.batch_id) : undefined;
      const order = this.orders.get(a.order_id);
      if (batch?.status === 'posted' && order && !order.cancelled_at) {
        allocByProduct.set(a.product_id, roundQty((allocByProduct.get(a.product_id) ?? 0) + a.qty));
      }
    }
    for (const sa of this.stockAllocations.values()) {
      const order = this.orders.get(sa.order_id);
      if (order && !order.cancelled_at) {
        allocByProduct.set(sa.product_id, roundQty((allocByProduct.get(sa.product_id) ?? 0) + sa.qty));
      }
    }

    const shippedByProduct = new Map<string, number>();
    const inTransitByProduct = new Map<string, number>();
    for (const si of this.shipmentItems.values()) {
      const sh = this.shipments.get(si.shipment_id);
      if (sh?.status === 'dispatched' || sh?.status === 'delivered') {
        shippedByProduct.set(si.product_id, roundQty((shippedByProduct.get(si.product_id) ?? 0) + si.qty));
      }
      if (sh?.status === 'dispatched') {
        inTransitByProduct.set(si.product_id, roundQty((inTransitByProduct.get(si.product_id) ?? 0) + si.qty));
      }
    }

    return Array.from(this.products.values())
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
      .map((p) => {
        const onHand = ledgerByProduct.get(p.id) ?? 0;
        const allocatedUnshipped = roundQty(
          Math.max((allocByProduct.get(p.id) ?? 0) - (shippedByProduct.get(p.id) ?? 0), 0)
        );
        const freeStock = roundQty(Math.max(onHand - allocatedUnshipped, 0));
        return {
          product_id: p.id,
          sku: p.sku,
          product_name: p.name,
          category_id: p.category_id,
          category_name: p.category_id ? this.categories.get(p.category_id)?.name ?? null : null,
          base_unit: p.base_unit,
          minimum_stock: p.minimum_stock,
          image_url: p.image_url ?? null,
          is_active: p.is_active,
          on_hand: onHand,
          allocated_unshipped: allocatedUnshipped,
          free_stock: freeStock,
          in_transit_qty: inTransitByProduct.get(p.id) ?? 0,
          status: computeStockStatus(onHand, p.minimum_stock),
        };
      });
  }

  listInventoryMovements(
    ctx: AuthenticatedContext,
    params: {
      productId?: string;
      movementType?: InventoryMovementType | '';
      createdBy?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<InventoryMovement> {
    this.requirePerm(ctx, 'inventory:read');
    const q = (params.search ?? '').trim().toLowerCase();
    let list = this.movements.map((m) => {
      const creator = this.users.get(m.created_by);
      return {
        ...m,
        product_name: this.products.get(m.product_id)?.name ?? 'Produk',
        created_by_name: creator?.full_name ?? 'Sistem',
        created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
      };
    });
    if (params.productId) list = list.filter((m) => m.product_id === params.productId);
    if (params.movementType) list = list.filter((m) => m.movement_type === params.movementType);
    if (params.createdBy) list = list.filter((m) => m.created_by === params.createdBy);
    if (params.dateFrom) list = list.filter((m) => m.business_date >= params.dateFrom!);
    if (params.dateTo) list = list.filter((m) => m.business_date <= params.dateTo!);
    if (q) {
      list = list.filter(
        (m) =>
          (m.product_name ?? '').toLowerCase().includes(q) ||
          (m.source_ref ?? '').toLowerCase().includes(q) ||
          (m.reason ?? '').toLowerCase().includes(q) ||
          (m.created_by_name ?? '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return this.paginate(list, params.page, params.pageSize);
  }

  async adjustInventory(
    ctx: AuthenticatedContext,
    input: {
      product_id: string;
      business_date: string;
      qty_delta: number;
      reason: string;
      reverses_movement_id?: string | null;
    },
    idempotencyKey?: string
  ): Promise<{ movement: InventoryMovement; before_balance: number; after_balance: number }> {
    this.requirePerm(ctx, 'inventory:adjust');

    if (
      Math.abs(input.qty_delta) > this.settings.adjustment_approval_threshold &&
      !hasPermission(ctx.roles, 'inventory:approve_adjustment')
    ) {
      throw new DomainError(
        403,
        'APPROVAL_REQUIRED',
        `Adjustment lebih dari ${this.settings.adjustment_approval_threshold} unit memerlukan persetujuan Supervisor atau Admin`
      );
    }

    const lockKeys = [`product:${input.product_id}`];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<{
        movement: InventoryMovement;
        before_balance: number;
        after_balance: number;
      }>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const product = this.products.get(input.product_id);
      if (!product) throw new DomainError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan');

      if (input.reverses_movement_id) {
        const refMov = this.movements.find((m) => m.id === input.reverses_movement_id);
        if (!refMov) {
          throw new DomainError(404, 'MOVEMENT_NOT_FOUND', 'Movement referensi tidak ditemukan');
        }
      }

      const beforeBalance = this.getProductOnHand(product.id);
      const delta = roundQty(input.qty_delta);
      const afterBalance = roundQty(beforeBalance + delta);

      if (!this.settings.allow_negative_stock && afterBalance < 0) {
        throw new DomainError(
          409,
          'NEGATIVE_STOCK_BLOCKED',
          `Adjustment ditolak: stok ${product.name} tidak boleh negatif (saldo saat ini: ${beforeBalance} ${product.base_unit}, perubahan: ${delta}, maksimum pengurangan: ${beforeBalance})`,
          { on_hand: beforeBalance, requested_delta: delta, max_deduction: beforeBalance }
        );
      }

      const movementType: InventoryMovementType = input.reverses_movement_id
        ? 'correction'
        : delta > 0
          ? 'adjustment_in'
          : 'adjustment_out';

      const mov = this.appendMovement({
        product_id: product.id,
        movement_type: movementType,
        qty_delta: delta,
        unit_snapshot: product.base_unit,
        business_date: input.business_date,
        source_table: 'manual_adjustment',
        source_id: crypto.randomUUID(),
        source_ref: input.reverses_movement_id ? 'KOREKSI' : 'ADJ',
        reason: input.reason.trim(),
        created_by: ctx.userId,
        reverses_movement_id: input.reverses_movement_id ?? null,
      });

      this.appendAudit(
        ctx,
        'adjust_inventory',
        'inventory_movements',
        mov.id,
        { product_id: product.id, on_hand: beforeBalance },
        { product_id: product.id, on_hand: afterBalance, qty_delta: delta, movement_type: movementType },
        input.reason.trim()
      );

      const response = {
        movement: {
          ...mov,
          product_name: product.name,
          created_by_name: ctx.fullName,
        },
        before_balance: beforeBalance,
        after_balance: afterBalance,
      };
      this.saveIdempotency(ctx.userId, idempotencyKey, 'adjust_inventory', response);
      return response;
    });
  }

  // =========================================================================
  // SHIPMENTS (SURAT JALAN / SJ)
  // =========================================================================
  private buildShipment(ctx: AuthenticatedContext, sh: InternalShipment): Shipment {
    const outlet = this.outlets.get(sh.outlet_id);
    const canSeeContact = hasPermission(ctx.roles, 'outlets:read_contact');
    const linkedOrderIds = Array.from(this.shipmentOrders.get(sh.id) ?? []);
    const orderNos = linkedOrderIds
      .map((oid) => this.orders.get(oid)?.order_no)
      .filter((x): x is string => Boolean(x))
      .sort();
    const items = Array.from(this.shipmentItems.values())
      .filter((i) => i.shipment_id === sh.id)
      .map((i) => ({
        ...i,
        order_no: this.orders.get(i.order_id)?.order_no ?? '',
        product_name: this.products.get(i.product_id)?.name ?? 'Produk',
      }));

    const creator = this.users.get(sh.created_by);
    const updater = sh.updated_by ? this.users.get(sh.updated_by) : undefined;
    return {
      ...sh,
      outlet_code: outlet?.code ?? '???',
      outlet_name: outlet?.name ?? 'Outlet',
      outlet_address: canSeeContact ? outlet?.address ?? null : null,
      outlet_contact_name: canSeeContact ? outlet?.contact_name ?? null : null,
      outlet_phone: canSeeContact ? outlet?.phone ?? null : null,
      created_by_name: creator?.full_name ?? 'Sistem',
      created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
      updated_by: sh.updated_by ?? null,
      updated_by_name: updater?.full_name ?? null,
      order_ids: linkedOrderIds,
      order_nos: orderNos,
      items,
    };
  }

  listShipments(
    ctx: AuthenticatedContext,
    params: {
      search?: string;
      outletId?: string;
      status?: ShipmentStatus | '';
      view?: 'active' | 'archived' | 'archived_delivered' | 'archived_cancelled' | 'all';
      createdBy?: string;
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<Shipment> {
    this.requirePerm(ctx, 'shipments:read');
    const q = (params.search ?? '').trim().toLowerCase();
    let list = Array.from(this.shipments.values()).map((s) => this.buildShipment(ctx, s));
    if (params.outletId) list = list.filter((s) => s.outlet_id === params.outletId);
    if (params.status) {
      list = list.filter((s) => s.status === params.status);
    } else if (params.view === 'active') {
      list = list.filter((s) => s.status === 'draft' || s.status === 'dispatched');
    } else if (params.view === 'archived') {
      list = list.filter((s) => s.status === 'delivered' || s.status === 'cancelled');
    } else if (params.view === 'archived_delivered') {
      list = list.filter((s) => s.status === 'delivered');
    } else if (params.view === 'archived_cancelled') {
      list = list.filter((s) => s.status === 'cancelled');
    }
    if (params.createdBy) list = list.filter((s) => s.created_by === params.createdBy);
    if (params.dateFrom) list = list.filter((s) => s.shipment_date >= params.dateFrom!);
    if (params.dateTo) list = list.filter((s) => s.shipment_date <= params.dateTo!);
    if (q) {
      list = list.filter(
        (s) =>
          s.shipment_no.toLowerCase().includes(q) ||
          (s.outlet_code ?? '').toLowerCase().includes(q) ||
          (s.outlet_name ?? '').toLowerCase().includes(q) ||
          (s.created_by_name ?? '').toLowerCase().includes(q) ||
          s.order_nos.some((no) => no.toLowerCase().includes(q))
      );
    }
    list.sort((a, b) => b.shipment_date.localeCompare(a.shipment_date) || b.created_at.localeCompare(a.created_at));
    return this.paginate(list, params.page, params.pageSize);
  }

  async masterUpdateShipment(
    ctx: AuthenticatedContext,
    shipmentId: string,
    input: {
      shipment_date?: string;
      pic_name_snapshot?: string;
      additional_notes?: string | null;
      received_by_name?: string | null;
      reason: string;
    }
  ): Promise<Shipment> {
    this.requirePerm(ctx, 'master:edit_any_data');
    return this.locks.withLocks([`shipment:${shipmentId}`], () => {
      const sh = this.shipments.get(shipmentId);
      if (!sh) throw new DomainError(404, 'SHIPMENT_NOT_FOUND', 'Surat Jalan tidak ditemukan');
      if (sh.status === 'cancelled') {
        throw new DomainError(409, 'SHIPMENT_CANCELLED', 'Surat Jalan yang sudah dibatalkan tidak dapat diubah');
      }

      const before = {
        shipment_date: sh.shipment_date,
        pic_name_snapshot: sh.pic_name_snapshot,
        additional_notes: sh.additional_notes,
        received_by_name: sh.received_by_name,
      };
      if (input.shipment_date !== undefined) sh.shipment_date = input.shipment_date;
      if (input.pic_name_snapshot !== undefined) sh.pic_name_snapshot = input.pic_name_snapshot.trim();
      if (input.additional_notes !== undefined) sh.additional_notes = input.additional_notes?.trim() || null;
      if (input.received_by_name !== undefined) sh.received_by_name = input.received_by_name?.trim() || null;
      sh.updated_at = new Date().toISOString();
      sh.updated_by = ctx.userId;

      this.appendAudit(
        ctx,
        'master_update_shipment',
        'shipments',
        shipmentId,
        before,
        {
          shipment_date: sh.shipment_date,
          pic_name_snapshot: sh.pic_name_snapshot,
          additional_notes: sh.additional_notes,
          received_by_name: sh.received_by_name,
        },
        input.reason?.trim() || `Pembaruan Surat Jalan oleh ${ctx.fullName}`
      );
      return this.buildShipment(ctx, sh);
    });
  }

  async updateDraftShipment(
    ctx: AuthenticatedContext,
    shipmentId: string,
    input: {
      shipment_date?: string;
      pic_name_snapshot?: string;
      additional_notes?: string | null;
      dispatch_immediately?: boolean;
      items?: Array<{ order_id: string; order_item_id: string; product_id: string; qty: number }>;
    }
  ): Promise<Shipment> {
    this.requirePerm(ctx, 'shipments:write');
    if (input.dispatch_immediately) {
      this.requirePerm(ctx, 'shipments:dispatch');
    }
    return this.locks.withLocks([`shipment:${shipmentId}`], () => {
      const sh = this.shipments.get(shipmentId);
      if (!sh) throw new DomainError(404, 'SHIPMENT_NOT_FOUND', 'Surat Jalan tidak ditemukan');
      if (sh.status !== 'draft') {
        throw new DomainError(
          409,
          'NOT_A_DRAFT',
          'Hanya Surat Jalan berstatus Draft yang dapat diedit item atau dilanjutkan dari draft'
        );
      }

      const before = {
        shipment_date: sh.shipment_date,
        pic_name_snapshot: sh.pic_name_snapshot,
        additional_notes: sh.additional_notes,
        item_count: Array.from(this.shipmentItems.values()).filter((i) => i.shipment_id === shipmentId).length,
      };

      if (input.items && input.items.length > 0) {
        const orderIds = new Set<string>();
        const seenOrderItems = new Set<string>();
        for (const item of input.items) {
          if (seenOrderItems.has(item.order_item_id)) {
            throw new DomainError(400, 'DUPLICATE_SHIPMENT_ITEM', 'Baris PO duplikat dalam satu Surat Jalan');
          }
          seenOrderItems.add(item.order_item_id);
          const order = this.orders.get(item.order_id);
          if (!order || order.cancelled_at) {
            throw new DomainError(400, 'INVALID_ORDER', 'PO tidak ditemukan atau sudah dibatalkan');
          }
          if (order.outlet_id !== sh.outlet_id) {
            throw new DomainError(400, 'CROSS_OUTLET_SHIPMENT', 'Semua PO dalam satu SJ harus milik outlet yang sama');
          }
          const oi = this.orderItems.get(item.order_item_id);
          if (!oi || oi.order_id !== item.order_id || oi.product_id !== item.product_id) {
            throw new DomainError(400, 'INVALID_ORDER_ITEM', 'Baris PO tidak valid');
          }
          const orderProg = this.buildOrderWithProgress(order);
          const itemProg = orderProg.items.find((i) => i.id === oi.id)!;
          if (roundQty(item.qty) > itemProg.remaining_ship) {
            throw new DomainError(
              409,
              'EXCEEDS_REMAINING_SHIP',
              `Qty kirim (${item.qty}) melebihi sisa siap kirim PO ${order.order_no} (${itemProg.remaining_ship})`
            );
          }
          orderIds.add(order.id);
        }

        for (const [key, existingItem] of this.shipmentItems.entries()) {
          if (existingItem.shipment_id === shipmentId) {
            this.shipmentItems.delete(key);
          }
        }
        const now = new Date().toISOString();
        for (const item of input.items) {
          const prod = this.products.get(item.product_id)!;
          const si: ShipmentItem = {
            id: crypto.randomUUID(),
            shipment_id: shipmentId,
            order_id: item.order_id,
            order_item_id: item.order_item_id,
            product_id: prod.id,
            qty: roundQty(item.qty),
            unit_snapshot: prod.base_unit,
            created_at: now,
          };
          this.shipmentItems.set(si.id, si);
        }
        this.shipmentOrders.set(shipmentId, orderIds);
      }

      if (input.shipment_date !== undefined) sh.shipment_date = input.shipment_date;
      if (input.pic_name_snapshot !== undefined) sh.pic_name_snapshot = input.pic_name_snapshot.trim();
      if (input.additional_notes !== undefined) sh.additional_notes = input.additional_notes?.trim() || null;
      sh.updated_at = new Date().toISOString();
      sh.updated_by = ctx.userId;

      if (input.dispatch_immediately) {
        this.executeDispatchLocked(ctx, sh);
      }

      this.appendAudit(
        ctx,
        'update_draft_shipment',
        'shipments',
        shipmentId,
        before,
        {
          shipment_date: sh.shipment_date,
          pic_name_snapshot: sh.pic_name_snapshot,
          additional_notes: sh.additional_notes,
          status: sh.status,
        },
        input.dispatch_immediately ? 'Edit Draft SJ & langsung Dispatch' : 'Pembaruan Draft SJ'
      );

      return this.buildShipment(ctx, sh);
    });
  }

  getShipmentById(ctx: AuthenticatedContext, id: string): Shipment {
    this.requirePerm(ctx, 'shipments:read');
    const sh = this.shipments.get(id);
    if (!sh) throw new DomainError(404, 'SHIPMENT_NOT_FOUND', 'Surat Jalan tidak ditemukan');
    return this.buildShipment(ctx, sh);
  }

  async createShipment(
    ctx: AuthenticatedContext,
    input: {
      outlet_id: string;
      shipment_date: string;
      pic_name_snapshot: string;
      additional_notes?: string | null;
      dispatch_immediately?: boolean;
      items: Array<{ order_id: string; order_item_id: string; product_id: string; qty: number }>;
    },
    idempotencyKey?: string
  ): Promise<Shipment> {
    this.requirePerm(ctx, 'shipments:write');
    if (input.dispatch_immediately) {
      this.requirePerm(ctx, 'shipments:dispatch');
    }

    const dateParts = parseIsoDateParts(input.shipment_date);
    const counterKey = `SJ:${dateParts.periodMonth}`;
    const lockKeys = [
      `counter:${counterKey}`,
      ...input.items.map((i) => `product:${i.product_id}`),
      ...input.items.map((i) => `order_item:${i.order_item_id}`),
    ];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<Shipment>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const outlet = this.outlets.get(input.outlet_id);
      if (!outlet) throw new DomainError(404, 'OUTLET_NOT_FOUND', 'Outlet tujuan tidak ditemukan');

      // Validate same outlet for ALL POs and items
      const orderIds = new Set<string>();
      const seenOrderItems = new Set<string>();
      for (const item of input.items) {
        if (seenOrderItems.has(item.order_item_id)) {
          throw new DomainError(400, 'DUPLICATE_SHIPMENT_ITEM', 'Baris PO duplikat dalam satu Surat Jalan');
        }
        seenOrderItems.add(item.order_item_id);

        const order = this.orders.get(item.order_id);
        if (!order || order.cancelled_at) {
          throw new DomainError(400, 'INVALID_ORDER', 'PO tidak ditemukan atau sudah dibatalkan');
        }
        if (order.outlet_id !== input.outlet_id) {
          throw new DomainError(
            400,
            'MIXED_OUTLET_FORBIDDEN',
            `PO ${order.order_no} bukan milik outlet ${outlet.code}. Surat Jalan hanya boleh menggabungkan PO dari outlet yang sama.`
          );
        }
        const oi = this.orderItems.get(item.order_item_id);
        if (!oi || oi.order_id !== order.id || oi.product_id !== item.product_id) {
          throw new DomainError(400, 'INVALID_ORDER_ITEM', 'Baris item PO tidak valid');
        }
        orderIds.add(order.id);
      }

      // If dispatching immediately, pre-validate allocations & stock before burning counter
      if (input.dispatch_immediately) {
        this.validateDispatchQuantities(input.items);
      } else {
        // Even for drafts, verify against remaining order allocation so user gets immediate feedback
        this.validateDraftQuantities(input.items);
      }

      const nextVal = (this.counters.get(counterKey) ?? 0) + 1;
      this.counters.set(counterKey, nextVal);
      const shipmentNo = formatDocumentNumber(this.settings.sj_pattern, {
        seq: nextVal,
        month: dateParts.month,
        year: dateParts.year,
      });

      const now = new Date().toISOString();
      const shId = crypto.randomUUID();
      const shipment: InternalShipment = {
        id: shId,
        shipment_no: shipmentNo,
        outlet_id: outlet.id,
        shipment_date: input.shipment_date,
        status: 'draft',
        pic_user_id: ctx.userId,
        pic_name_snapshot: input.pic_name_snapshot.trim(),
        additional_notes: input.additional_notes?.trim() || null,
        dispatched_at: null,
        dispatched_by: null,
        delivered_at: null,
        received_by_name: null,
        cancelled_at: null,
        cancelled_by: null,
        cancellation_reason: null,
        created_at: now,
        created_by: ctx.userId,
      };
      this.shipments.set(shId, shipment);
      this.shipmentOrders.set(shId, orderIds);

      for (const item of input.items) {
        const oi = this.orderItems.get(item.order_item_id)!;
        const si: ShipmentItem = {
          id: crypto.randomUUID(),
          shipment_id: shId,
          order_id: item.order_id,
          order_item_id: item.order_item_id,
          product_id: item.product_id,
          qty: roundQty(item.qty),
          unit_snapshot: oi.unit_snapshot,
          created_at: now,
        };
        this.shipmentItems.set(si.id, si);
      }

      this.appendAudit(
        ctx,
        'create_shipment_draft',
        'shipments',
        shId,
        null,
        { shipment_no: shipmentNo, outlet_code: outlet.code, order_count: orderIds.size, status: 'draft' },
        input.additional_notes ?? null
      );

      if (input.dispatch_immediately) {
        this.executeDispatchLocked(ctx, shipment);
      }

      const result = this.buildShipment(ctx, shipment);
      this.saveIdempotency(ctx.userId, idempotencyKey, 'create_shipment', result);
      return result;
    });
  }

  async dispatchShipment(
    ctx: AuthenticatedContext,
    shipmentId: string,
    idempotencyKey?: string
  ): Promise<Shipment> {
    this.requirePerm(ctx, 'shipments:dispatch');
    const shPreview = this.shipments.get(shipmentId);
    if (!shPreview) throw new DomainError(404, 'SHIPMENT_NOT_FOUND', 'Surat Jalan tidak ditemukan');

    const itemsPreview = Array.from(this.shipmentItems.values()).filter((i) => i.shipment_id === shipmentId);
    const lockKeys = [
      `shipment:${shipmentId}`,
      ...itemsPreview.map((i) => `product:${i.product_id}`),
      ...itemsPreview.map((i) => `order_item:${i.order_item_id}`),
    ];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<Shipment>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const shipment = this.shipments.get(shipmentId);
      if (!shipment) throw new DomainError(404, 'SHIPMENT_NOT_FOUND', 'Surat Jalan tidak ditemukan');
      if (shipment.status !== 'draft') {
        throw new DomainError(
          409,
          'INVALID_SHIPMENT_STATUS',
          `Surat Jalan berstatus '${shipment.status}' tidak dapat di-dispatch ulang`
        );
      }

      const items = Array.from(this.shipmentItems.values()).filter((i) => i.shipment_id === shipmentId);
      this.validateDispatchQuantities(items);
      this.executeDispatchLocked(ctx, shipment);

      const result = this.buildShipment(ctx, shipment);
      this.saveIdempotency(ctx.userId, idempotencyKey, 'dispatch_shipment', result);
      return result;
    });
  }

  private validateDraftQuantities(
    items: Array<{ order_item_id: string; product_id: string; qty: number }>
  ): void {
    for (const item of items) {
      const oi = this.orderItems.get(item.order_item_id)!;
      const product = this.products.get(item.product_id)!;
      const allocated = this.getAllocatedForOrderItem(oi.id);
      const shipped = this.getShippedForOrderItem(oi.id);
      const remainingShip = roundQty(Math.max(allocated - shipped, 0));
      if (roundQty(item.qty) > remainingShip) {
        throw new DomainError(
          409,
          'EXCEEDS_ALLOCATION',
          `Qty kirim ${product.name} (${item.qty}) melebihi sisa hasil produksi yang dialokasikan (${remainingShip} ${product.base_unit})`,
          { product_id: product.id, requested_qty: item.qty, max_shippable: remainingShip }
        );
      }
    }
  }

  private validateDispatchQuantities(
    items: Array<{ order_item_id: string; product_id: string; qty: number }>
  ): void {
    // 1. Validate against order_item allocated remaining
    this.validateDraftQuantities(items);

    // 2. Aggregate requested qty per product and validate against ledger on_hand
    const reqByProduct = new Map<string, number>();
    for (const item of items) {
      reqByProduct.set(item.product_id, roundQty((reqByProduct.get(item.product_id) ?? 0) + item.qty));
    }

    for (const [productId, reqQty] of reqByProduct.entries()) {
      const product = this.products.get(productId)!;
      const onHand = this.getProductOnHand(productId);
      if (!this.settings.allow_negative_stock && onHand < reqQty) {
        throw new DomainError(
          409,
          'INSUFFICIENT_STOCK',
          `Stok ${product.name} tidak mencukupi untuk dispatch (saldo: ${onHand} ${product.base_unit}, diminta: ${reqQty}, maksimum dapat dikirim: ${onHand})`,
          { product_id: productId, on_hand: onHand, requested_qty: reqQty, max_shippable: onHand }
        );
      }
    }
  }

  private executeDispatchLocked(ctx: AuthenticatedContext, shipment: InternalShipment): void {
    const items = Array.from(this.shipmentItems.values()).filter((i) => i.shipment_id === shipment.id);
    const reqByProduct = new Map<string, { qty: number; unit: string }>();
    for (const item of items) {
      const prev = reqByProduct.get(item.product_id);
      reqByProduct.set(item.product_id, {
        qty: roundQty((prev?.qty ?? 0) + item.qty),
        unit: item.unit_snapshot,
      });
    }

    const now = new Date().toISOString();
    shipment.status = 'dispatched';
    shipment.dispatched_at = now;
    shipment.dispatched_by = ctx.userId;

    // Insert EXACTLY ONE negative inventory movement per product for this shipment
    for (const [productId, info] of reqByProduct.entries()) {
      this.appendMovement({
        product_id: productId,
        movement_type: 'shipment',
        qty_delta: -info.qty,
        unit_snapshot: info.unit,
        business_date: shipment.shipment_date,
        source_table: 'shipments',
        source_id: shipment.id,
        source_ref: shipment.shipment_no,
        reason: `Dispatch ${shipment.shipment_no}`,
        created_by: ctx.userId,
        reverses_movement_id: null,
      });
    }

    this.appendAudit(
      ctx,
      'dispatch_shipment',
      'shipments',
      shipment.id,
      { status: 'draft' },
      { status: 'dispatched', shipment_no: shipment.shipment_no, dispatched_at: now },
      null
    );
  }

  async markShipmentDelivered(
    ctx: AuthenticatedContext,
    shipmentId: string,
    receivedByName: string
  ): Promise<Shipment> {
    if (!hasPermission(ctx.roles, 'outlet:portal')) {
      throw new DomainError(
        403,
        'BRANCH_RECEIPT_REQUIRED',
        'Konfirmasi barang sampai (ACC Terima) hanya dapat dilakukan oleh akun cabang tujuan di Portal Cabang agar stok transit (ngambang) dan stok toko tercatat realtime.'
      );
    }
    return this.outletReceiveShipment(ctx, shipmentId, receivedByName, null);
  }

  private creditOutletFromShipmentLocked(
    ctx: AuthenticatedContext,
    shipment: InternalShipment,
    timestampIso: string
  ): void {
    const alreadyCredited = this.outletMovements.some(
      (m) => m.movement_type === 'receive_shipment' && m.source_ref === shipment.shipment_no
    );
    if (alreadyCredited) return;

    const shItems = Array.from(this.shipmentItems.values()).filter(
      (i) => i.shipment_id === shipment.id
    );
    const aggByProduct = new Map<string, { qty: number; unit: string }>();
    for (const item of shItems) {
      const prev = aggByProduct.get(item.product_id);
      aggByProduct.set(item.product_id, {
        qty: roundQty((prev?.qty ?? 0) + item.qty),
        unit: item.unit_snapshot,
      });
    }

    const today = getJakartaDateParts().isoDate;
    for (const [productId, info] of aggByProduct.entries()) {
      this.outletMovements.push(
        Object.freeze({
          id: crypto.randomUUID(),
          outlet_id: shipment.outlet_id,
          product_id: productId,
          movement_type: 'receive_shipment',
          qty_delta: info.qty,
          unit_snapshot: info.unit,
          business_date: today,
          source_ref: shipment.shipment_no,
          reason: `Diterima oleh ${shipment.received_by_name ?? ctx.fullName} dari Gudang Pusat (${shipment.shipment_no})`,
          created_at: timestampIso,
          created_by: ctx.userId,
        })
      );
    }
  }

  async cancelShipment(
    ctx: AuthenticatedContext,
    shipmentId: string,
    reason: string
  ): Promise<Shipment> {
    this.requirePerm(ctx, 'shipments:write');
    return this.locks.withLocks([`shipment:${shipmentId}`], () => {
      const shipment = this.shipments.get(shipmentId);
      if (!shipment) throw new DomainError(404, 'SHIPMENT_NOT_FOUND', 'Surat Jalan tidak ditemukan');
      if (shipment.status === 'cancelled') {
        throw new DomainError(409, 'ALREADY_CANCELLED', 'Surat Jalan sudah dibatalkan');
      }
      if (shipment.status === 'delivered') {
        throw new DomainError(
          409,
          'DELIVERED_CANNOT_CANCEL',
          'Surat Jalan yang sudah diterima tidak dapat dibatalkan langsung; catat penyesuaian/retur terpisah'
        );
      }

      const prevStatus = shipment.status;
      if (prevStatus === 'dispatched') {
        if (!hasPermission(ctx.roles, 'orders:cancel')) {
          throw new DomainError(
            403,
            'SUPERVISOR_REQUIRED',
            'Pembatalan SJ yang sudah dispatched memerlukan izin Admin atau Supervisor untuk proses pembalik stok'
          );
        }
        // Append reversing return_in movements; NEVER delete original shipment movement
        const origMovs = this.movements.filter(
          (m) => m.source_table === 'shipments' && m.source_id === shipmentId && m.movement_type === 'shipment'
        );
        const today = getJakartaDateParts().isoDate;
        for (const orig of origMovs) {
          this.appendMovement({
            product_id: orig.product_id,
            movement_type: 'return_in',
            qty_delta: Math.abs(orig.qty_delta),
            unit_snapshot: orig.unit_snapshot,
            business_date: today,
            source_table: 'shipments',
            source_id: shipmentId,
            source_ref: shipment.shipment_no,
            reason: `Pembalik pembatalan ${shipment.shipment_no}: ${reason.trim()}`,
            created_by: ctx.userId,
            reverses_movement_id: orig.id,
          });
        }
      }

      const now = new Date().toISOString();
      shipment.status = 'cancelled';
      shipment.cancelled_at = now;
      shipment.cancelled_by = ctx.userId;
      shipment.cancellation_reason = reason.trim();

      this.appendAudit(
        ctx,
        'cancel_shipment',
        'shipments',
        shipmentId,
        { status: prevStatus },
        { status: 'cancelled', cancelled_at: now },
        reason.trim()
      );
      return this.buildShipment(ctx, shipment);
    });
  }

  // =========================================================================
  // DASHBOARD, REPORTS & AUDIT LOGS
  // =========================================================================
  getDashboardSummary(
    ctx: AuthenticatedContext,
    params?: { dateFrom?: string; dateTo?: string; onlineUsersCount?: number }
  ): DashboardSummary {
    this.requirePerm(ctx, 'dashboard:read');
    const today = getJakartaDateParts().isoDate;
    const periodEnd = params?.dateTo || today;
    const periodStart =
      params?.dateFrom || `${periodEnd.slice(0, 7)}-01`;

    const allOrders = Array.from(this.orders.values()).map((o) => this.buildOrderWithProgress(o));
    const ordersByStatus: Record<OrderOperationalStatus, number> = {
      'Menunggu produksi': 0,
      Produksi: 0,
      'Siap dikirim': 0,
      Parsial: 0,
      Terkirim: 0,
      Dibatalkan: 0,
    };
    for (const o of allOrders) {
      ordersByStatus[o.status] += 1;
    }

    const activeOrders =
      ordersByStatus['Menunggu produksi'] +
      ordersByStatus['Produksi'] +
      ordersByStatus['Siap dikirim'] +
      ordersByStatus['Parsial'];

    const allShipments = Array.from(this.shipments.values()).map((s) => this.buildShipment(ctx, s));
    const shippedToday = allShipments.filter(
      (s) =>
        (s.status === 'dispatched' || s.status === 'delivered') &&
        s.shipment_date === today
    ).length;

    const balances = this.computeAllBalances().filter((b) => b.is_active);
    const lowStockItems = balances.filter((b) => b.status === 'MENIPIS' || b.status === 'HABIS');
    const healthyStockCount = balances.filter((b) => b.status === 'AMAN').length;
    const lowStockCount = balances.filter((b) => b.status === 'MENIPIS').length;
    const outOfStockCount = balances.filter((b) => b.status === 'HABIS').length;

    const allBatches = Array.from(this.batches.values()).map((b) => this.buildProductionBatch(b));
    const periodBatches = allBatches.filter(
      (b) =>
        b.status === 'posted' &&
        b.production_date >= periodStart &&
        b.production_date <= periodEnd
    );

    const periodGood = roundQty(
      periodBatches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.good_qty, 0), 0)
    );
    const periodReject = roundQty(
      periodBatches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.reject_qty, 0), 0)
    );
    const totalProd = periodGood + periodReject;
    const rejectRatePct = totalProd > 0 ? Math.round((periodReject / totalProd) * 1000) / 10 : 0;

    const recentShipments = allShipments
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 20);

    // Unified cross-user recent input activity feed
    const recentActivity: RecentActivityItem[] = [
      ...allOrders.map((o) => ({
        id: `ord-${o.id}`,
        type: 'order' as const,
        ref_no: o.order_no,
        summary: `PO ${o.outlet_code} (${o.total_ordered_qty} unit · ${o.status})`,
        actor_user_id: o.created_by,
        actor_name: o.created_by_name ?? 'Sistem',
        actor_role: o.created_by_role ?? 'Staf',
        created_at: o.created_at,
      })),
      ...allBatches.map((b) => ({
        id: `prd-${b.id}`,
        type: 'production' as const,
        ref_no: b.batch_no,
        summary: `Batch ${b.items.reduce((s, i) => s + i.good_qty, 0)} bagus / ${b.items.reduce((s, i) => s + i.reject_qty, 0)} reject`,
        actor_user_id: b.created_by,
        actor_name: b.created_by_name ?? 'Sistem',
        actor_role: b.created_by_role ?? 'Produksi',
        created_at: b.created_at,
      })),
      ...allShipments.map((s) => ({
        id: `sj-${s.id}`,
        type: 'shipment' as const,
        ref_no: s.shipment_no,
        summary: `SJ ${s.outlet_code ?? ''} (${s.items.reduce((sum, i) => sum + i.qty, 0)} unit · ${s.status})`,
        actor_user_id: s.created_by,
        actor_name: s.created_by_name ?? 'Sistem',
        actor_role: s.created_by_role ?? 'Pengiriman',
        created_at: s.created_at,
      })),
      ...this.movements
        .filter((m) => m.source_table === 'manual_adjustment' || m.source_table === 'master_batch_edit')
        .map((m) => {
          const creator = this.users.get(m.created_by);
          return {
            id: `adj-${m.id}`,
            type: 'adjustment' as const,
            ref_no: m.source_ref || 'ADJ',
            summary: `${this.products.get(m.product_id)?.name ?? 'Produk'} (${m.qty_delta > 0 ? '+' : ''}${m.qty_delta} ${m.unit_snapshot})`,
            actor_user_id: m.created_by,
            actor_name: creator?.full_name ?? 'Sistem',
            actor_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
            created_at: m.created_at,
          };
        }),
    ]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 30);

    // Daily Trend Chart Series (up to 14 days ending at periodEnd)
    const endDateObj = new Date(`${periodEnd}T05:00:00Z`);
    const startDateObj = new Date(`${periodStart}T05:00:00Z`);
    const daySpan = Math.max(
      1,
      Math.min(14, Math.round((endDateObj.getTime() - startDateObj.getTime()) / 86400_000) + 1)
    );
    const dailyTrend: DashboardDailyPoint[] = [];
    for (let i = daySpan - 1; i >= 0; i--) {
      const d = new Date(endDateObj.getTime() - i * 86400_000);
      const iso = getJakartaDateParts(d).isoDate;
      const label = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
      }).format(d);

      const orderedDay = roundQty(
        allOrders
          .filter((o) => !o.cancelled_at && o.order_date === iso)
          .reduce((s, o) => s + o.total_ordered_qty, 0)
      );
      const batchesDay = allBatches.filter((b) => b.status === 'posted' && b.production_date === iso);
      const goodDay = roundQty(
        batchesDay.reduce((s, b) => s + b.items.reduce((is, it) => is + it.good_qty, 0), 0)
      );
      const rejectDay = roundQty(
        batchesDay.reduce((s, b) => s + b.items.reduce((is, it) => is + it.reject_qty, 0), 0)
      );
      const shippedDay = roundQty(
        allShipments
          .filter(
            (sh) =>
              (sh.status === 'dispatched' || sh.status === 'delivered') &&
              sh.shipment_date === iso
          )
          .reduce((s, sh) => s + sh.items.reduce((is, it) => is + it.qty, 0), 0)
      );

      dailyTrend.push({
        date: iso,
        label,
        ordered_qty: orderedDay,
        good_qty: goodDay,
        reject_qty: rejectDay,
        shipped_qty: shippedDay,
      });
    }

    // Outlet Demand & Fulfillment Comparison Bars
    const outletAgg = new Map<string, DashboardOutletBar>();
    for (const o of allOrders) {
      if (o.cancelled_at) continue;
      if (o.order_date < periodStart || o.order_date > periodEnd) continue;
      const existing = outletAgg.get(o.outlet_id) ?? {
        outlet_code: o.outlet_code,
        outlet_name: o.outlet_name,
        ordered_qty: 0,
        allocated_qty: 0,
        shipped_qty: 0,
        fulfillment_pct: 0,
      };
      existing.ordered_qty = roundQty(existing.ordered_qty + o.total_ordered_qty);
      existing.allocated_qty = roundQty(existing.allocated_qty + o.total_allocated_qty);
      existing.shipped_qty = roundQty(existing.shipped_qty + o.total_shipped_qty);
      outletAgg.set(o.outlet_id, existing);
    }
    const outletBars: DashboardOutletBar[] = Array.from(outletAgg.values())
      .map((ob) => ({
        ...ob,
        fulfillment_pct:
          ob.ordered_qty > 0 ? Math.round((ob.shipped_qty / ob.ordered_qty) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.ordered_qty - a.ordered_qty)
      .slice(0, 8);

    // Product Stock Chart Bars (Free vs Allocated vs Minimum)
    const productStockBars: DashboardProductStockBar[] = balances
      .map((b) => ({
        product_id: b.product_id,
        product_name: b.product_name,
        base_unit: b.base_unit,
        on_hand: b.on_hand,
        free_stock: b.free_stock,
        allocated_unshipped: b.allocated_unshipped,
        minimum_stock: b.minimum_stock,
        status: b.status,
      }))
      .slice(0, 10);

    // Production Plan based on active POs (% achieved per SKU for Admin & Production planning)
    const planMap = new Map<
      string,
      {
        product_id: string;
        sku: string | null;
        product_name: string;
        image_url?: string | null;
        base_unit: string;
        ordered_qty: number;
        achieved_qty: number;
        remaining_qty: number;
        po_ids: Set<string>;
      }
    >();
    for (const o of allOrders) {
      if (o.status === 'Terkirim' || o.status === 'Dibatalkan') continue;
      for (const it of o.items) {
        const prod = this.products.get(it.product_id);
        const entry = planMap.get(it.product_id) ?? {
          product_id: it.product_id,
          sku: it.product_sku ?? prod?.sku ?? null,
          product_name: it.product_name,
          image_url: prod?.image_url ?? null,
          base_unit: it.unit_snapshot,
          ordered_qty: 0,
          achieved_qty: 0,
          remaining_qty: 0,
          po_ids: new Set<string>(),
        };
        entry.ordered_qty = roundQty(entry.ordered_qty + it.ordered_qty);
        entry.achieved_qty = roundQty(entry.achieved_qty + it.allocated_good_qty);
        entry.remaining_qty = roundQty(entry.remaining_qty + it.remaining_production);
        entry.po_ids.add(o.id);
        planMap.set(it.product_id, entry);
      }
    }
    const productionPlan: ProductionPlanItem[] = Array.from(planMap.values())
      .map((p) => ({
        product_id: p.product_id,
        sku: p.sku,
        product_name: p.product_name,
        image_url: p.image_url,
        base_unit: p.base_unit,
        ordered_qty: p.ordered_qty,
        achieved_qty: p.achieved_qty,
        remaining_qty: p.remaining_qty,
        achievement_pct:
          p.ordered_qty > 0 ? Math.min(100, Math.round((p.achieved_qty / p.ordered_qty) * 1000) / 10) : 100,
        po_count: p.po_ids.size,
      }))
      .sort((a, b) => b.remaining_qty - a.remaining_qty || a.achievement_pct - b.achievement_pct);

    const readyToShipOrders = allOrders
      .filter((o) => o.status === 'Siap dikirim' || o.status === 'Parsial')
      .sort((a, b) => a.order_date.localeCompare(b.order_date));

    const lossReport = this.canViewFinancialCosts(ctx.roles)
      ? this.buildDashboardLossReport(periodStart, periodEnd)
      : undefined;

    return {
      period_start: periodStart,
      period_end: periodEnd,
      active_orders: activeOrders,
      waiting_production: ordersByStatus['Menunggu produksi'],
      in_production: ordersByStatus['Produksi'],
      ready_to_ship: ordersByStatus['Siap dikirim'],
      partial_orders: ordersByStatus['Parsial'],
      shipped_today: shippedToday,
      low_stock_count: lowStockCount,
      out_of_stock_count: outOfStockCount,
      healthy_stock_count: healthyStockCount,
      period_good_qty: periodGood,
      period_reject_qty: periodReject,
      reject_rate_pct: rejectRatePct,
      online_users_count: params?.onlineUsersCount ?? 0,
      low_stock_items: lowStockItems,
      recent_shipments: recentShipments,
      recent_activity: recentActivity,
      orders_by_status: ordersByStatus,
      daily_trend: dailyTrend,
      outlet_bars: outletBars,
      product_stock_bars: productStockBars,
      production_plan: productionPlan,
      ready_to_ship_orders: readyToShipOrders,
      ...(lossReport ? { loss_report: lossReport } : {}),
    };
  }

  /**
   * Computes exact historical FIFO unit cost (Rp/unit) for a raw material AS OF a specific date.
   * Replays purchases & usages chronologically up to targetDate so losses on past dates
   * are strictly valued using the FIFO price active on THAT exact day!
   */
  private getRawMaterialUnitCostOnDate(rawMaterialId: string, targetDate: string): number {
    const mat = this.rawMaterials.get(rawMaterialId);
    if (!mat) return 0;

    type ReplayEv =
      | { kind: 'buy'; date: string; createdAt: string; qty: number; unitCost: number }
      | { kind: 'use'; date: string; createdAt: string; qty: number };

    const events: ReplayEv[] = [];
    for (const p of this.rawMaterialPurchases) {
      if (p.raw_material_id === rawMaterialId && p.purchase_date <= targetDate) {
        events.push({
          kind: 'buy',
          date: p.purchase_date,
          createdAt: p.created_at,
          qty: roundQty(p.qty),
          unitCost: p.unit_cost_idr,
        });
      }
    }
    for (const u of this.rawMaterialUsages) {
      if (u.raw_material_id === rawMaterialId && u.usage_date <= targetDate) {
        events.push({
          kind: 'use',
          date: u.usage_date,
          createdAt: u.created_at,
          qty: roundQty(u.qty_used),
        });
      }
    }
    events.sort((a, b) => {
      const dc = a.date.localeCompare(b.date);
      if (dc !== 0) return dc;
      if (a.kind !== b.kind) return a.kind === 'buy' ? -1 : 1;
      return a.createdAt.localeCompare(b.createdAt);
    });

    const lots: Array<{ rem: number; unitCost: number }> = [];
    let lastKnownCost = 0;

    for (const ev of events) {
      if (ev.kind === 'buy') {
        lots.push({ rem: ev.qty, unitCost: ev.unitCost });
        lastKnownCost = ev.unitCost;
      } else if (ev.qty < 0) {
        const addQty = roundQty(-ev.qty);
        const refCost = lots.find((l) => l.rem > 0)?.unitCost ?? lastKnownCost;
        lots.push({ rem: addQty, unitCost: refCost });
      } else {
        let need = ev.qty;
        for (const lot of lots) {
          if (need <= 0.0001) break;
          if (lot.rem <= 0.0001) continue;
          const take = Math.min(lot.rem, need);
          lot.rem = roundQty(lot.rem - take);
          need = roundQty(need - take);
          lastKnownCost = lot.unitCost;
        }
      }
    }

    const activeLot = lots.find((l) => l.rem > 0.0001);
    if (activeLot) return activeLot.unitCost;
    if (lastKnownCost > 0) return lastKnownCost;
    return mat.avg_unit_cost ?? 0;
  }

  /**
   * Computes exact HPP (Rp per 1 pcs/unit) for a finished cake product AS OF a specific event date!
   * Priority 1: Actual FIFO production cost for that product on that exact date.
   * Priority 2: BOM recipe quantities x historical FIFO raw material prices on that exact date.
   */
  private getProductHppOnDate(
    productId: string,
    targetDate: string
  ): { hpp_unit_idr: number; basis: string } {
    // 1. Check if there was a posted production batch for this product on targetDate
    const sameDayBatchIds = new Set<string>();
    let sameDayProducedQty = 0;
    for (const batch of this.batches.values()) {
      if (batch.status !== 'posted' || batch.production_date !== targetDate) continue;
      const built = this.buildProductionBatch(batch);
      const hitItem = built.items.find((it) => it.product_id === productId);
      if (hitItem && hitItem.good_qty + hitItem.reject_qty > 0) {
        // Use exact same-day FIFO batch cost when the batch only produced this product or usages carry product_id
        const sameDayProdUsages = this.rawMaterialUsages.filter(
          (u) => u.production_batch_id === batch.id && u.product_id === productId
        );
        if (sameDayProdUsages.length > 0 || built.items.length === 1) {
          sameDayBatchIds.add(batch.id);
          sameDayProducedQty += hitItem.good_qty + hitItem.reject_qty;
        }
      }
    }
    if (sameDayBatchIds.size > 0 && sameDayProducedQty > 0) {
      let totalCost = 0;
      for (const u of this.rawMaterialUsages) {
        if (!u.production_batch_id || !sameDayBatchIds.has(u.production_batch_id)) continue;
        if (u.product_id && u.product_id !== productId) continue;
        totalCost += u.total_cost_idr;
      }
      if (totalCost > 0) {
        return {
          hpp_unit_idr: Math.round(totalCost / sameDayProducedQty),
          basis: `FIFO Produksi ${formatJakartaDate(targetDate)}`,
        };
      }
    }

    // 2. Compute exact BOM recipe x historical FIFO unit costs on targetDate
    const recipeItems = this.productRecipes.get(productId) ?? [];
    if (recipeItems.length > 0) {
      const bomHpp = recipeItems.reduce((sum, ri) => {
        const unitCostOnDate = this.getRawMaterialUnitCostOnDate(ri.raw_material_id, targetDate);
        return sum + Math.round(ri.qty_per_unit * unitCostOnDate);
      }, 0);
      if (bomHpp > 0) {
        return {
          hpp_unit_idr: bomHpp,
          basis: `BOM × Harga FIFO ${formatJakartaDate(targetDate)}`,
        };
      }
    }

    return { hpp_unit_idr: 0, basis: 'Belum ada resep BOM' };
  }

  /**
   * Builds the Master & Supervisor Executive Loss Report across:
   *  1. Reject QC Produksi (FIFO cost on production date)
   *  2. Susut SO & Waste Bahan Baku (FIFO cost on occurrence date)
   *  3. Hilang / Rusak / Expired Cabang & Koreksi Kurang Gudang (HPP on occurrence date!)
   */
  private buildDashboardLossReport(periodStart: string, periodEnd: string): DashboardLossReport {
    const events: DashboardLossEvent[] = [];
    const formatWibTime = (iso: string): string => {
      try {
        const t = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Jakarta',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(new Date(iso));
        return `${t} WIB`;
      } catch {
        return '—';
      }
    };

    // 1. Production QC Rejects
    for (const batch of this.batches.values()) {
      if (batch.status !== 'posted') continue;
      if (batch.production_date < periodStart || batch.production_date > periodEnd) continue;
      const built = this.buildProductionBatch(batch);
      const rejectItems = built.items.filter((i) => i.reject_qty > 0);
      if (rejectItems.length === 0) continue;

      const batchRejectCost = built.material_reject_cost_idr ?? 0;
      // Weight each rejected product by its BOM HPP on that date so multi-SKU batches allocate exact Rp!
      const weighted = rejectItems.map((it) => {
        const hppInfo = this.getProductHppOnDate(it.product_id, batch.production_date);
        const est = Math.round(it.reject_qty * hppInfo.hpp_unit_idr);
        return { it, hppInfo, est };
      });
      const sumEst = weighted.reduce((s, w) => s + w.est, 0);

      for (const { it, hppInfo, est } of weighted) {
        const lossVal =
          batchRejectCost > 0
            ? sumEst > 0
              ? Math.round((est / sumEst) * batchRejectCost)
              : Math.round(batchRejectCost / weighted.length)
            : est;
        const hppUnit =
          it.reject_qty > 0 && lossVal > 0
            ? Math.round(lossVal / it.reject_qty)
            : hppInfo.hpp_unit_idr;

        events.push({
          id: `loss-prd-${it.id}`,
          event_date: batch.production_date,
          event_time_wib: `${batch.production_time || '07:00'} WIB`,
          created_at: batch.created_at,
          source: 'production_reject',
          source_label: 'Reject QC Produksi',
          location: 'Dapur Produksi Pusat',
          ref_no: batch.batch_no,
          item_name: it.product_name ?? 'Produk Kue',
          qty_lost: it.reject_qty,
          unit: it.unit_snapshot,
          hpp_unit_on_date_idr: hppUnit,
          hpp_basis: `FIFO Batch ${formatJakartaDate(batch.production_date)}`,
          loss_value_idr: lossVal,
          reason: it.reject_reason || 'Reject QC',
          pic_name: batch.pic_name_snapshot || built.created_by_name || 'Produksi',
        });
      }
    }

    // 2. Raw Material SO Shrinkage (so_loss) & Waste/Expired (waste)
    for (const u of this.rawMaterialUsages) {
      if (u.usage_date < periodStart || u.usage_date > periodEnd) continue;
      if (u.usage_type !== 'so_loss' && u.usage_type !== 'waste') continue;
      const lossVal =
        u.usage_type === 'so_loss' ? Math.abs(u.so_variance_idr ?? 0) : Math.abs(u.total_cost_idr);
      const qtyLost = Math.abs(u.qty_used);
      const hppUnit = qtyLost > 0 ? Math.round((lossVal / qtyLost) * 100) / 100 : u.unit_cost_idr;
      events.push({
        id: `loss-rm-${u.id}`,
        event_date: u.usage_date,
        event_time_wib: formatWibTime(u.created_at),
        created_at: u.created_at,
        source: u.usage_type === 'so_loss' ? 'raw_material_so_loss' : 'raw_material_waste',
        source_label: u.usage_type === 'so_loss' ? 'Susut SO Bahan Baku' : 'Bahan Baku Rusak / Waste',
        location: 'Gudang Bahan Baku Pusat',
        ref_no: u.batch_no || (u.usage_type === 'so_loss' ? 'SO-BB' : 'WASTE-BB'),
        item_name: u.raw_material_name,
        qty_lost: qtyLost,
        unit: u.unit,
        hpp_unit_on_date_idr: hppUnit,
        hpp_basis: u.fifo_breakdown || `FIFO Lot ${formatJakartaDate(u.usage_date)}`,
        loss_value_idr: lossVal,
        reason: u.notes || (u.usage_type === 'so_loss' ? 'Selisih kurang Stock Opname' : 'Bahan rusak/basi'),
        pic_name: u.created_by_name,
      });
    }

    // 3. Branch Losses & Damage (stock_loss, waste_damage, other_out) valued at HPP on THAT day!
    for (const m of this.outletMovements) {
      if (m.business_date < periodStart || m.business_date > periodEnd) continue;
      if (m.movement_type !== 'stock_loss' && m.movement_type !== 'waste_damage' && m.movement_type !== 'other_out') {
        continue;
      }
      const qtyLost = roundQty(Math.abs(m.qty_delta));
      if (qtyLost <= 0) continue;
      const prod = this.products.get(m.product_id);
      const outlet = this.outlets.get(m.outlet_id);
      const actor = this.users.get(m.created_by);
      const hppInfo = this.getProductHppOnDate(m.product_id, m.business_date);
      const lossVal = Math.round(qtyLost * hppInfo.hpp_unit_idr);
      const isWaste = m.movement_type === 'waste_damage';

      events.push({
        id: `loss-br-${m.id}`,
        event_date: m.business_date,
        event_time_wib: formatWibTime(m.created_at),
        created_at: m.created_at,
        source: isWaste ? 'branch_waste' : 'branch_loss',
        source_label: isWaste
          ? 'Rusak / Basi / Expired Cabang'
          : m.movement_type === 'stock_loss'
            ? 'Hilang / Selisih SO Cabang'
            : 'Keluar Lainnya Cabang',
        location: outlet ? `${outlet.name} (${outlet.code})` : 'Outlet Cabang',
        ref_no: m.source_ref || 'OUT-LOSS',
        item_name: prod?.name ?? 'Produk Kue',
        qty_lost: qtyLost,
        unit: m.unit_snapshot,
        hpp_unit_on_date_idr: hppInfo.hpp_unit_idr,
        hpp_basis: hppInfo.basis,
        loss_value_idr: lossVal,
        reason: m.reason || 'Kehilangan / kerusakan stok cabang',
        pic_name: actor?.full_name ?? 'Admin Cabang',
      });
    }

    // 4. Central Warehouse Manual Shrinkage / Loss (adjustment_out) valued at HPP on THAT day!
    for (const m of this.movements) {
      if (m.business_date < periodStart || m.business_date > periodEnd) continue;
      if (m.movement_type !== 'adjustment_out' || m.source_table !== 'manual_adjustment') continue;
      const qtyLost = roundQty(Math.abs(m.qty_delta));
      if (qtyLost <= 0) continue;
      const prod = this.products.get(m.product_id);
      const actor = this.users.get(m.created_by);
      const hppInfo = this.getProductHppOnDate(m.product_id, m.business_date);
      const lossVal = Math.round(qtyLost * hppInfo.hpp_unit_idr);

      events.push({
        id: `loss-wh-${m.id}`,
        event_date: m.business_date,
        event_time_wib: formatWibTime(m.created_at),
        created_at: m.created_at,
        source: 'warehouse_loss',
        source_label: 'Koreksi Kurang / Hilang Gudang',
        location: 'Gudang Besar Pusat',
        ref_no: m.source_ref || 'ADJ-OUT',
        item_name: prod?.name ?? 'Produk Kue',
        qty_lost: qtyLost,
        unit: m.unit_snapshot,
        hpp_unit_on_date_idr: hppInfo.hpp_unit_idr,
        hpp_basis: hppInfo.basis,
        loss_value_idr: lossVal,
        reason: m.reason || 'Koreksi pengurangan stok gudang',
        pic_name: actor?.full_name ?? 'Admin Gudang',
      });
    }

    events.sort((a, b) => b.event_date.localeCompare(a.event_date) || b.created_at.localeCompare(a.created_at));

    const prodRej = events.filter((e) => e.source === 'production_reject');
    const rmLoss = events.filter(
      (e) => e.source === 'raw_material_so_loss' || e.source === 'raw_material_waste'
    );
    const brWhLoss = events.filter(
      (e) => e.source === 'branch_loss' || e.source === 'branch_waste' || e.source === 'warehouse_loss'
    );

    const productionRejectLossIdr = prodRej.reduce((s, e) => s + e.loss_value_idr, 0);
    const rawMaterialLossIdr = rmLoss.reduce((s, e) => s + e.loss_value_idr, 0);
    const branchAndWarehouseLossIdr = brWhLoss.reduce((s, e) => s + e.loss_value_idr, 0);

    return {
      total_loss_idr: productionRejectLossIdr + rawMaterialLossIdr + branchAndWarehouseLossIdr,
      total_events: events.length,
      production_reject_loss_idr: productionRejectLossIdr,
      production_reject_count: prodRej.length,
      raw_material_loss_idr: rawMaterialLossIdr,
      raw_material_loss_count: rmLoss.length,
      branch_and_warehouse_loss_idr: branchAndWarehouseLossIdr,
      branch_and_warehouse_loss_count: brWhLoss.length,
      events,
    };
  }

  getReportData(
    ctx: AuthenticatedContext,
    params: {
      type: 'orders' | 'production' | 'inventory' | 'shipments';
      dateFrom: string;
      dateTo: string;
      timeFrom?: string;
      timeTo?: string;
    }
  ) {
    this.requirePerm(ctx, 'reports:read');
    if (params.type === 'orders') {
      const rows = Array.from(this.orders.values())
        .filter((o) => o.order_date >= params.dateFrom && o.order_date <= params.dateTo)
        .map((o) => this.buildOrderWithProgress(o))
        .sort((a, b) => b.order_date.localeCompare(a.order_date));
      return {
        type: 'orders',
        date_from: params.dateFrom,
        date_to: params.dateTo,
        totals: {
          order_count: rows.length,
          total_ordered: roundQty(rows.reduce((s, r) => s + r.total_ordered_qty, 0)),
          total_allocated: roundQty(rows.reduce((s, r) => s + r.total_allocated_qty, 0)),
          total_shipped: roundQty(rows.reduce((s, r) => s + r.total_shipped_qty, 0)),
        },
        rows,
      };
    }

    if (params.type === 'production') {
      const batches = Array.from(this.batches.values())
        .filter((b) => {
          if (b.status === 'voided') return false;
          if (b.production_date < params.dateFrom || b.production_date > params.dateTo) return false;
          if (params.timeFrom && b.production_time < params.timeFrom) return false;
          if (params.timeTo && b.production_time > params.timeTo) return false;
          return true;
        })
        .map((b) => this.buildProductionBatch(b))
        .sort((a, b) => b.production_date.localeCompare(a.production_date) || b.production_time.localeCompare(a.production_time));
      const flatRows = batches.flatMap((b) =>
        b.items.map((item) => ({
          batch_id: b.id,
          batch_no: b.batch_no,
          production_date: b.production_date,
          production_time: b.production_time,
          pic_name: b.pic_name_snapshot,
          created_by: b.created_by,
          created_by_name: b.created_by_name ?? 'Sistem',
          created_by_role: b.created_by_role ?? 'Produksi',
          updated_by_name: b.updated_by_name ?? null,
          status: b.status,
          product_id: item.product_id,
          product_name: item.product_name ?? 'Produk',
          unit: item.unit_snapshot,
          good_qty: item.good_qty,
          reject_qty: item.reject_qty,
          reject_reason: item.reject_reason ?? '',
          allocated_qty: item.allocated_qty ?? 0,
          free_stock_qty: item.unallocated_free_qty ?? 0,
          notes: item.notes ?? b.notes ?? '',
        }))
      );
      const totalGood = roundQty(flatRows.reduce((s, r) => s + r.good_qty, 0));
      const totalReject = roundQty(flatRows.reduce((s, r) => s + r.reject_qty, 0));
      const rejectPct =
        totalGood + totalReject > 0
          ? Math.round((totalReject / (totalGood + totalReject)) * 1000) / 10
          : 0;
      return {
        type: 'production',
        date_from: params.dateFrom,
        date_to: params.dateTo,
        totals: {
          batch_count: batches.length,
          total_good: totalGood,
          total_reject: totalReject,
          reject_rate_pct: rejectPct,
          total_allocated: roundQty(flatRows.reduce((s, r) => s + r.allocated_qty, 0)),
        },
        rows: flatRows,
      };
    }

    if (params.type === 'inventory') {
      const balances = this.computeAllBalances();
      const periodMovements = this.movements.filter(
        (m) => m.business_date >= params.dateFrom && m.business_date <= params.dateTo
      );
      const rows = balances.map((b) => {
        const movs = periodMovements.filter((m) => m.product_id === b.product_id);
        const opening = roundQty(movs.filter((m) => m.movement_type === 'opening').reduce((s, m) => s + m.qty_delta, 0));
        const prodGood = roundQty(movs.filter((m) => m.movement_type === 'production_good').reduce((s, m) => s + m.qty_delta, 0));
        const adjIn = roundQty(movs.filter((m) => m.movement_type === 'adjustment_in' || m.movement_type === 'return_in' || (m.movement_type === 'correction' && m.qty_delta > 0)).reduce((s, m) => s + m.qty_delta, 0));
        const dispatched = roundQty(Math.abs(movs.filter((m) => m.movement_type === 'shipment').reduce((s, m) => s + m.qty_delta, 0)));
        const adjOut = roundQty(Math.abs(movs.filter((m) => m.movement_type === 'adjustment_out' || m.movement_type === 'return_out' || (m.movement_type === 'correction' && m.qty_delta < 0)).reduce((s, m) => s + m.qty_delta, 0)));
        return {
          ...b,
          period_opening: opening,
          period_production_good: prodGood,
          period_adjustment_in: adjIn,
          period_dispatched: dispatched,
          period_adjustment_out: adjOut,
        };
      });
      return {
        type: 'inventory',
        date_from: params.dateFrom,
        date_to: params.dateTo,
        totals: {
          product_count: rows.length,
          total_on_hand: roundQty(rows.reduce((s, r) => s + r.on_hand, 0)),
          total_period_good: roundQty(rows.reduce((s, r) => s + r.period_production_good, 0)),
          total_period_dispatched: roundQty(rows.reduce((s, r) => s + r.period_dispatched, 0)),
        },
        rows,
      };
    }

    // shipments
    const rows = Array.from(this.shipments.values())
      .filter((s) => s.shipment_date >= params.dateFrom && s.shipment_date <= params.dateTo)
      .map((s) => this.buildShipment(ctx, s))
      .sort((a, b) => b.shipment_date.localeCompare(a.shipment_date));
    return {
      type: 'shipments',
      date_from: params.dateFrom,
      date_to: params.dateTo,
      totals: {
        shipment_count: rows.length,
        dispatched_or_delivered: rows.filter((r) => r.status === 'dispatched' || r.status === 'delivered').length,
        total_qty: roundQty(rows.reduce((s, r) => s + r.items.reduce((is, i) => is + i.qty, 0), 0)),
      },
      rows,
    };
  }

  getMasterReportData(
    ctx: AuthenticatedContext,
    params: {
      type: 'master_executive' | 'master_users' | 'master_feed' | 'master_branches';
      dateFrom: string;
      dateTo: string;
      createdBy?: string;
    },
    isOnlineFn?: (uid: string) => boolean,
    getLastSeenFn?: (uid: string) => string | null
  ) {
    this.requirePerm(ctx, 'master:full_reports');

    if (params.type === 'master_branches') {
      const overview = this.getMasterBranchOverview(ctx, {
        dateFrom: params.dateFrom,
        dateTo: params.dateTo,
      }, isOnlineFn, getLastSeenFn);
      return {
        type: 'master_branches',
        date_from: params.dateFrom,
        date_to: params.dateTo,
        totals: {
          stok_gudang_besar: overview.kpis.central_warehouse_total,
          stok_dalam_pengiriman: overview.kpis.in_transit_total,
          stok_semua_toko: overview.kpis.all_branches_total,
          penjualan_harian_toko: overview.kpis.period_total_sales,
          kurang_non_penjualan: overview.kpis.period_total_non_sale_out,
        },
        rows: overview.branches,
      };
    }

    const periodOrders = Array.from(this.orders.values())
      .filter((o) => o.order_date >= params.dateFrom && o.order_date <= params.dateTo)
      .map((o) => this.buildOrderWithProgress(o));

    const periodBatches = Array.from(this.batches.values())
      .filter((b) => b.production_date >= params.dateFrom && b.production_date <= params.dateTo)
      .map((b) => this.buildProductionBatch(b));

    const periodShipments = Array.from(this.shipments.values())
      .filter((s) => s.shipment_date >= params.dateFrom && s.shipment_date <= params.dateTo)
      .map((s) => this.buildShipment(ctx, s));

    const periodAdjustments = this.movements.filter(
      (m) =>
        m.business_date >= params.dateFrom &&
        m.business_date <= params.dateTo &&
        (m.source_table === 'manual_adjustment' || m.source_table === 'master_batch_edit')
    );

    if (params.type === 'master_executive') {
      const outletMap = new Map<string, MasterOutletSummaryRow>();
      for (const outlet of this.outlets.values()) {
        outletMap.set(outlet.id, {
          outlet_id: outlet.id,
          outlet_code: outlet.code,
          outlet_name: outlet.name,
          order_count: 0,
          total_ordered: 0,
          total_allocated: 0,
          total_shipped: 0,
          fulfillment_pct: 0,
        });
      }
      for (const o of periodOrders) {
        if (o.status === 'Dibatalkan') continue;
        const row = outletMap.get(o.outlet_id);
        if (!row) continue;
        row.order_count += 1;
        row.total_ordered = roundQty(row.total_ordered + o.total_ordered_qty);
        row.total_allocated = roundQty(row.total_allocated + o.total_allocated_qty);
        row.total_shipped = roundQty(row.total_shipped + o.total_shipped_qty);
      }
      const rows = Array.from(outletMap.values())
        .map((r) => ({
          ...r,
          fulfillment_pct: r.total_ordered > 0 ? Math.round((r.total_shipped / r.total_ordered) * 1000) / 10 : 0,
        }))
        .sort((a, b) => b.total_ordered - a.total_ordered);

      const totalOrdered = roundQty(rows.reduce((s, r) => s + r.total_ordered, 0));
      const totalShipped = roundQty(rows.reduce((s, r) => s + r.total_shipped, 0));
      const totalGood = roundQty(
        periodBatches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.good_qty, 0), 0)
      );
      const totalReject = roundQty(
        periodBatches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.reject_qty, 0), 0)
      );
      const rejectRate = totalGood + totalReject > 0 ? Math.round((totalReject / (totalGood + totalReject)) * 1000) / 10 : 0;
      const fulfillmentRate = totalOrdered > 0 ? Math.round((totalShipped / totalOrdered) * 1000) / 10 : 0;

      return {
        type: 'master_executive',
        date_from: params.dateFrom,
        date_to: params.dateTo,
        totals: {
          total_po: periodOrders.length,
          rasio_terkirim_pct: fulfillmentRate,
          produksi_bagus: totalGood,
          rasio_reject_pct: rejectRate,
          total_sj: periodShipments.length,
          total_adjustment: periodAdjustments.length,
          total_akun_aktif: Array.from(this.users.values()).filter((u) => u.is_active).length,
          total_pesan_chat: this.chatMessages.length,
        },
        rows,
      };
    }

    if (params.type === 'master_users') {
      const rows: MasterUserActivityRow[] = Array.from(this.users.values()).map((u) => {
        const uOrders = periodOrders.filter((o) => o.created_by === u.user_id);
        const uBatches = periodBatches.filter((b) => b.created_by === u.user_id);
        const uShipments = periodShipments.filter((s) => s.created_by === u.user_id);
        const uAdjustments = periodAdjustments.filter((m) => m.created_by === u.user_id);
        const uAudit = this.auditLogs.filter((a) => a.actor_user_id === u.user_id);

        const ordersQty = roundQty(uOrders.reduce((s, o) => s + o.total_ordered_qty, 0));
        const prodGood = roundQty(
          uBatches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.good_qty, 0), 0)
        );
        const prodReject = roundQty(
          uBatches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.reject_qty, 0), 0)
        );
        const shipQty = roundQty(
          uShipments.reduce((s, sh) => s + sh.items.reduce((is, i) => is + i.qty, 0), 0)
        );

        return {
          user_id: u.user_id,
          full_name: u.full_name,
          email: u.email,
          roles: [...u.roles],
          department: u.department,
          is_active: u.is_active,
          is_online: isOnlineFn ? isOnlineFn(u.user_id) : false,
          last_seen_at: getLastSeenFn?.(u.user_id) ?? u.last_seen_at,
          orders_created: uOrders.length,
          orders_qty_total: ordersQty,
          batches_created: uBatches.length,
          production_good_qty: prodGood,
          production_reject_qty: prodReject,
          shipments_created: uShipments.length,
          shipments_qty_total: shipQty,
          adjustments_created: uAdjustments.length,
          audit_actions_count: uAudit.length,
          total_inputs: uOrders.length + uBatches.length + uShipments.length + uAdjustments.length,
        };
      });

      rows.sort((a, b) => b.total_inputs - a.total_inputs || a.full_name.localeCompare(b.full_name));

      return {
        type: 'master_users',
        date_from: params.dateFrom,
        date_to: params.dateTo,
        totals: {
          total_user: rows.length,
          user_online: rows.filter((r) => r.is_online).length,
          total_input_periode: rows.reduce((s, r) => s + r.total_inputs, 0),
          total_jejak_audit: rows.reduce((s, r) => s + r.audit_actions_count, 0),
        },
        rows,
      };
    }

    // master_feed: unified per-input ledger across all users & modules
    let feed: MasterInputFeedRow[] = [
      ...periodOrders.map((o) => ({
        id: `po-${o.id}`,
        module: 'PO' as const,
        ref_no: o.order_no,
        business_date: o.order_date,
        summary: `${o.outlet_code} (${o.outlet_name}) · ${o.total_ordered_qty} unit · ${o.status}`,
        actor_user_id: o.created_by,
        actor_name: o.created_by_name ?? 'Sistem',
        actor_role: o.created_by_role ?? 'Staf',
        updated_by_name: o.updated_by_name ?? null,
        created_at: o.created_at,
      })),
      ...periodBatches.map((b) => ({
        id: `prd-${b.id}`,
        module: 'Produksi' as const,
        ref_no: b.batch_no,
        business_date: b.production_date,
        summary: `PIC ${b.pic_name_snapshot} · +${b.items.reduce((s, i) => s + i.good_qty, 0)} bagus, ${b.items.reduce((s, i) => s + i.reject_qty, 0)} reject`,
        actor_user_id: b.created_by,
        actor_name: b.created_by_name ?? 'Sistem',
        actor_role: b.created_by_role ?? 'Produksi',
        updated_by_name: b.updated_by_name ?? null,
        created_at: b.created_at,
      })),
      ...periodShipments.map((s) => ({
        id: `sj-${s.id}`,
        module: 'Surat Jalan' as const,
        ref_no: s.shipment_no,
        business_date: s.shipment_date,
        summary: `${s.outlet_code ?? ''} · ${s.items.reduce((sum, i) => sum + i.qty, 0)} unit · ${s.status.toUpperCase()}`,
        actor_user_id: s.created_by,
        actor_name: s.created_by_name ?? 'Sistem',
        actor_role: s.created_by_role ?? 'Pengiriman',
        updated_by_name: s.updated_by_name ?? null,
        created_at: s.created_at,
      })),
      ...periodAdjustments.map((m) => {
        const creator = this.users.get(m.created_by);
        return {
          id: `adj-${m.id}`,
          module: 'Adjustment' as const,
          ref_no: m.source_ref || 'ADJ',
          business_date: m.business_date,
          summary: `${this.products.get(m.product_id)?.name ?? 'Produk'} (${m.qty_delta > 0 ? '+' : ''}${m.qty_delta} ${m.unit_snapshot}) · ${m.reason ?? ''}`,
          actor_user_id: m.created_by,
          actor_name: creator?.full_name ?? 'Sistem',
          actor_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
          updated_by_name: null,
          created_at: m.created_at,
        };
      }),
    ];

    if (params.createdBy) {
      feed = feed.filter((f) => f.actor_user_id === params.createdBy);
    }
    feed.sort((a, b) => b.created_at.localeCompare(a.created_at));

    return {
      type: 'master_feed',
      date_from: params.dateFrom,
      date_to: params.dateTo,
      totals: {
        total_inputan: feed.length,
        po_count: feed.filter((f) => f.module === 'PO').length,
        produksi_count: feed.filter((f) => f.module === 'Produksi').length,
        sj_count: feed.filter((f) => f.module === 'Surat Jalan').length,
      },
      rows: feed,
    };
  }

  listAuditLogs(
    ctx: AuthenticatedContext,
    params: { entityTable?: string; action?: string; actorUserId?: string; page?: number; pageSize?: number }
  ): PaginatedResponse<AuditLog> {
    this.requirePerm(ctx, 'audit:read');
    let list = this.auditLogs.map((a) => ({
      ...a,
      actor_name: a.actor_user_id ? this.users.get(a.actor_user_id)?.full_name ?? 'Sistem' : 'Sistem',
    }));
    if (params.entityTable) list = list.filter((a) => a.entity_table === params.entityTable);
    if (params.action) list = list.filter((a) => a.action === params.action);
    if (params.actorUserId) list = list.filter((a) => a.actor_user_id === params.actorUserId);
    list.sort((a, b) => b.id - a.id);
    return this.paginate(list, params.page, params.pageSize);
  }

  getEntityEditHistory(
    _ctx: AuthenticatedContext,
    entityTable: string,
    entityId: string
  ): EditHistoryItem[] {
    return this.auditLogs
      .filter((a) => a.entity_table === entityTable && a.entity_id === entityId)
      .sort((a, b) => b.id - a.id)
      .map((a) => {
        const actor = a.actor_user_id ? this.users.get(a.actor_user_id) : undefined;
        const summaryParts: string[] = [];
        if (a.after_data) {
          for (const [k, v] of Object.entries(a.after_data)) {
            if (v !== null && v !== undefined && typeof v !== 'object') {
              summaryParts.push(`${k}: ${String(v)}`);
            }
          }
        }
        return {
          id: a.id,
          edited_at: a.created_at,
          editor_name: actor?.full_name ?? 'Sistem',
          editor_role: a.actor_role_snapshot ?? (actor ? actor.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem'),
          action: a.action,
          reason: a.reason,
          summary: summaryParts.slice(0, 4).join(' · ') || a.action,
        };
      });
  }

  // =========================================================================
  // ENTERPRISE MULTI-DATASET DATABASE REPORT EXPORT (MASTER & SUPERVISOR)
  // =========================================================================
  generateDatabaseExportBundle(
    ctx: AuthenticatedContext,
    params: {
      datasets: DatabaseExportDataset[];
      dateFrom: string;
      dateTo: string;
      timeFrom?: string;
      timeTo?: string;
      format: 'excel' | 'pdf' | 'csv';
      reportTitle?: string;
    },
    isOnlineFn?: (uid: string) => boolean,
    getLastSeenFn?: (uid: string) => string | null
  ): { meta: ExportWorkbookMeta & { timeRangeLabel?: string }; sheets: ExportSheet[] } {
    this.requirePerm(ctx, 'reports:database_export');

    const nowIso = new Date().toISOString();
    const generatedAtWib = formatJakartaDateTime(nowIso);
    const timeRangeLabel =
      params.timeFrom || params.timeTo
        ? `${params.timeFrom || '00:00'} s/d ${params.timeTo || '23:59'} WIB`
        : undefined;
    const meta: ExportWorkbookMeta & { timeRangeLabel?: string } = {
      companyName: this.settings.company_name || 'Jakarta Cheese Factory',
      reportTitle:
        params.reportTitle?.trim() ||
        `Laporan Database Lengkap ${this.settings.company_name || 'CheeseOps WMS'}`,
      generatedAtWib,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
      timeRangeLabel,
      picName: ctx.fullName,
      picEmail: ctx.email,
      picRoles: ctx.roles.map((r) => ROLE_LABELS[r]).join(', '),
    };

    const selected = new Set<DatabaseExportDataset>(params.datasets);
    const catalogMap = new Map(DATABASE_EXPORT_CATALOG.map((c) => [c.id, c]));
    const sheets: ExportSheet[] = [];

    const userName = (uid?: string | null) =>
      uid ? this.users.get(uid)?.full_name ?? 'Sistem' : '—';

    if (selected.has('orders')) {
      const cat = catalogMap.get('orders')!;
      const rows = Array.from(this.orders.values())
        .filter((o) => o.order_date >= params.dateFrom && o.order_date <= params.dateTo)
        .map((o) => this.buildOrderWithProgress(o))
        .sort((a, b) => b.order_date.localeCompare(a.order_date) || b.created_at.localeCompare(a.created_at))
        .map((o) => [
          o.order_no,
          o.order_date,
          o.order_source === 'branch' ? 'Permintaan Cabang' : 'Input Manual Pusat',
          o.outlet_code,
          o.outlet_name,
          o.status,
          o.total_ordered_qty,
          o.total_allocated_qty,
          o.total_shipped_qty,
          o.total_remaining_production,
          o.total_remaining_ship,
          o.created_by_name ?? 'Sistem',
          o.updated_by_name ?? o.created_by_name ?? 'Sistem',
          formatJakartaDateTime(o.updated_at),
          o.notes ?? '',
        ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'No PO',
          'Tanggal PO',
          'Sumber Pesanan',
          'Kode Cabang',
          'Nama Cabang',
          'Status',
          'Qty Dipesan',
          'Qty Teralokasi',
          'Qty Terkirim',
          'Sisa Produksi',
          'Sisa Belum SJ',
          'Dibuat Oleh (Creator)',
          'PIC Edit Terakhir',
          'Waktu Update Terakhir (WIB)',
          'Catatan',
        ],
        rows,
      });
    }

    if (selected.has('production')) {
      const cat = catalogMap.get('production')!;
      const batches = Array.from(this.batches.values())
        .filter((b) => {
          if (b.status === 'voided') return false;
          if (b.production_date < params.dateFrom || b.production_date > params.dateTo) return false;
          if (params.timeFrom && b.production_time < params.timeFrom) return false;
          if (params.timeTo && b.production_time > params.timeTo) return false;
          return true;
        })
        .map((b) => this.buildProductionBatch(b))
        .sort((a, b) => b.production_date.localeCompare(a.production_date) || b.production_time.localeCompare(a.production_time));
      const rows = batches.flatMap((b) =>
        b.items.map((it) => [
          b.batch_no,
          b.production_date,
          `${b.production_time} WIB`,
          b.pic_name_snapshot,
          it.product_name ?? 'Produk',
          it.unit_snapshot,
          it.good_qty,
          it.reject_qty,
          it.reject_reason ?? '',
          it.allocated_qty ?? 0,
          it.unallocated_free_qty ?? 0,
          b.created_by_name ?? 'Sistem',
          b.updated_by_name ?? b.created_by_name ?? 'Sistem',
          formatJakartaDateTime(b.updated_at ?? b.created_at),
          it.notes ?? b.notes ?? '',
        ])
      );
      const totalGood = roundQty(batches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.good_qty, 0), 0));
      const totalReject = roundQty(batches.reduce((s, b) => s + b.items.reduce((is, i) => is + i.reject_qty, 0), 0));
      const rejectPct =
        totalGood + totalReject > 0
          ? Math.round((totalReject / (totalGood + totalReject)) * 1000) / 10
          : 0;
      const totalAlloc = roundQty(batches.reduce((s, b) => s + b.items.reduce((is, i) => is + (i.allocated_qty ?? 0), 0), 0));
      const totalFree = roundQty(batches.reduce((s, b) => s + b.items.reduce((is, i) => is + (i.unallocated_free_qty ?? 0), 0), 0));
      if (rows.length > 0) {
        rows.push([
          'TOTAL OUTPUT',
          timeRangeLabel ? `Jam ${timeRangeLabel}` : `${params.dateFrom} s/d ${params.dateTo}`,
          `${batches.length} Batch`,
          '',
          `Total Output (${totalGood + totalReject} unit)`,
          '',
          totalGood,
          totalReject,
          `Persentase Reject: ${rejectPct}%`,
          totalAlloc,
          totalFree,
          '',
          '',
          '',
          '',
        ]);
      }
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: timeRangeLabel ? `${cat.label} (${timeRangeLabel})` : cat.label,
        headers: [
          'No Batch',
          'Tanggal Produksi',
          'Jam Produksi (WIB)',
          'PIC Produksi',
          'Nama Barang',
          'Satuan',
          'Hasil Bagus',
          'Reject',
          'Alasan Reject',
          'Teralokasi PO',
          'Masuk Stok Bebas',
          'Dibuat Oleh (Creator)',
          'PIC Edit Terakhir',
          'Waktu Update Terakhir (WIB)',
          'Catatan',
        ],
        rows,
      });
    }

    if (selected.has('shipments')) {
      const cat = catalogMap.get('shipments')!;
      const rows = Array.from(this.shipments.values())
        .filter((s) => s.shipment_date >= params.dateFrom && s.shipment_date <= params.dateTo)
        .map((s) => this.buildShipment(ctx, s))
        .sort((a, b) => b.shipment_date.localeCompare(a.shipment_date) || b.created_at.localeCompare(a.created_at))
        .map((s) => [
          s.shipment_no,
          s.shipment_date,
          s.outlet_code ?? '',
          s.outlet_name ?? '',
          s.status === 'dispatched' ? 'In-Transit (Dalam Perjalanan)' : s.status === 'delivered' ? 'Diterima Cabang (GRN)' : s.status,
          s.order_nos.join('; '),
          s.items.reduce((sum, i) => sum + i.qty, 0),
          s.pic_name_snapshot,
          s.received_by_name ?? 'Belum ACC Cabang',
          s.dispatched_at ? formatJakartaDateTime(s.dispatched_at) : '—',
          s.delivered_at ? formatJakartaDateTime(s.delivered_at) : '—',
          s.created_by_name ?? 'Sistem',
          s.updated_by_name ?? s.created_by_name ?? 'Sistem',
          s.additional_notes ?? '',
        ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'No Surat Jalan (SJ)',
          'Tanggal SJ',
          'Kode Cabang',
          'Cabang Tujuan',
          'Status Pengiriman',
          'Nomor PO Terkait',
          'Total Qty',
          'PIC Pengiriman',
          'Penerima ACC Cabang',
          'Waktu Dispatch (WIB)',
          'Waktu Diterima Cabang (WIB)',
          'Dibuat Oleh (Creator)',
          'PIC Edit Terakhir',
          'Catatan',
        ],
        rows,
      });
    }

    if (selected.has('inventory_balances')) {
      const cat = catalogMap.get('inventory_balances')!;
      const balances = this.computeAllBalances();
      const rows = balances.map((b) => [
        b.sku ?? '',
        b.product_name,
        b.category_name ?? '',
        b.base_unit,
        b.on_hand,
        b.allocated_unshipped,
        b.free_stock,
        b.in_transit_qty,
        b.minimum_stock,
        b.status,
      ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'SKU',
          'Nama Barang',
          'Kategori',
          'Satuan',
          'Stok Fisik Gudang Pusat',
          'Stok Terpesan (Belum SJ)',
          'Stok Bebas (Available)',
          'Stok In-Transit (Dalam Perjalanan)',
          'Batas Aman (Safety Stock)',
          'Status Stok',
        ],
        rows,
      });
    }

    if (selected.has('inventory_movements')) {
      const cat = catalogMap.get('inventory_movements')!;
      const rows = this.movements
        .filter((m) => m.business_date >= params.dateFrom && m.business_date <= params.dateTo)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((m) => [
          m.business_date,
          formatJakartaDateTime(m.created_at),
          m.movement_type,
          m.source_ref ?? '',
          this.products.get(m.product_id)?.sku ?? '',
          this.products.get(m.product_id)?.name ?? 'Produk',
          m.qty_delta,
          m.unit_snapshot,
          m.reason ?? '',
          userName(m.created_by),
        ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Tanggal Bisnis',
          'Waktu Input (WIB)',
          'Jenis Mutasi',
          'No Referensi',
          'SKU',
          'Nama Barang',
          'Perubahan Qty',
          'Satuan',
          'Keterangan / Alasan',
          'PIC Input',
        ],
        rows,
      });
    }

    if (selected.has('branch_summary')) {
      const cat = catalogMap.get('branch_summary')!;
      const overview = this.getMasterBranchOverview(
        ctx,
        { dateFrom: params.dateFrom, dateTo: params.dateTo },
        isOnlineFn,
        getLastSeenFn
      );
      const rows = overview.branches.map((b) => [
        b.outlet_code,
        b.outlet_name,
        b.area ?? '',
        b.total_on_hand,
        b.in_transit_qty,
        b.period_received_qty,
        b.period_daily_sales_qty,
        b.period_non_sale_out_qty,
        b.low_stock_skus,
        b.out_of_stock_skus,
        b.pending_incoming_shipments,
        b.active_orders_count,
        b.branch_users.map((u) => u.full_name).join('; ') || '—',
      ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Kode Cabang',
          'Nama Cabang',
          'Area',
          'Stok Fisik Gudang Cabang',
          'Stok In-Transit (Dalam Perjalanan)',
          'Penerimaan dari Pusat (GRN)',
          'Penjualan Harian',
          'Pengeluaran Non-Penjualan (Susut/Tester)',
          'SKU di Bawah Batas Aman',
          'SKU Habis',
          'SJ Menunggu ACC',
          'PO Aktif',
          'PIC Akun Cabang',
        ],
        rows,
      });
    }

    if (selected.has('branch_movements')) {
      const cat = catalogMap.get('branch_movements')!;
      const rows = this.outletMovements
        .filter((m) => m.business_date >= params.dateFrom && m.business_date <= params.dateTo)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((m) => {
          const out = this.outlets.get(m.outlet_id);
          const prod = this.products.get(m.product_id);
          return [
            m.business_date,
            formatJakartaDateTime(m.created_at),
            out?.code ?? '',
            out?.name ?? '',
            OUTLET_MOVEMENT_LABELS[m.movement_type],
            m.source_ref ?? '',
            prod?.sku ?? '',
            prod?.name ?? 'Produk',
            m.qty_delta,
            m.unit_snapshot,
            m.reason ?? '',
            userName(m.created_by),
          ];
        });
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Tanggal Bisnis',
          'Waktu Input (WIB)',
          'Kode Cabang',
          'Nama Cabang',
          'Jenis Mutasi Cabang',
          'No Referensi',
          'SKU',
          'Nama Barang',
          'Perubahan Qty',
          'Satuan',
          'Alasan / Keterangan',
          'PIC Input',
        ],
        rows,
      });
    }

    if (selected.has('products')) {
      const cat = catalogMap.get('products')!;
      const rows = Array.from(this.products.values())
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
        .map((p) => [
          p.sku ?? '',
          p.name,
          p.category_id ? this.categories.get(p.category_id)?.name ?? '' : '',
          p.base_unit,
          p.minimum_stock,
          p.branch_minimum_stock ?? Math.max(Math.ceil(p.minimum_stock / 4), 5),
          p.image_url ? 'Ada Gambar' : 'Belum Ada',
          p.is_active ? 'Aktif' : 'Nonaktif',
          userName(p.created_by),
          p.updated_by ? userName(p.updated_by) : userName(p.created_by),
          formatJakartaDateTime(p.updated_at),
        ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'SKU',
          'Nama Barang',
          'Kategori',
          'Satuan',
          'Batas Aman Gudang Pusat',
          'Batas Aman Gudang Cabang',
          'Foto Produk',
          'Status',
          'Dibuat Oleh (Creator)',
          'PIC Edit Terakhir',
          'Waktu Update Terakhir (WIB)',
        ],
        rows,
      });
    }

    if (selected.has('outlets')) {
      const cat = catalogMap.get('outlets')!;
      const rows = Array.from(this.outlets.values())
        .sort((a, b) => a.code.localeCompare(b.code))
        .map((o) => [
          o.code,
          o.name,
          o.area ?? '',
          o.contact_name ?? '',
          o.phone ?? '',
          o.address ?? '',
          o.is_active ? 'Aktif' : 'Nonaktif',
          userName(o.created_by),
          o.updated_by ? userName(o.updated_by) : userName(o.created_by),
          formatJakartaDateTime(o.updated_at),
        ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Kode Cabang',
          'Nama Cabang',
          'Area / Wilayah',
          'Kontak PIC',
          'Telepon',
          'Alamat',
          'Status',
          'Dibuat Oleh (Creator)',
          'PIC Edit Terakhir',
          'Waktu Update Terakhir (WIB)',
        ],
        rows,
      });
    }

    if (selected.has('raw_materials')) {
      const cat = catalogMap.get('raw_materials')!;
      const rmList = this.listRawMaterials(ctx, { includeInactive: true });
      const rows = rmList.data.map((m) => [
        m.code,
        m.name,
        m.category,
        m.unit,
        m.current_stock,
        m.minimum_stock,
        formatIdr(m.avg_unit_cost),
        formatIdr(m.stock_value_idr),
        m.status,
      ]);
      const totalVal = rmList.data.reduce((s, m) => s + m.stock_value_idr, 0);
      rows.push(['TOTAL', `${rmList.data.length} Bahan Baku`, '-', '-', '-', '-', '-', formatIdr(totalVal), '-']);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Kode',
          'Nama Bahan Baku',
          'Kategori',
          'Satuan',
          'Sisa Stok',
          'Batas Aman',
          'Harga Rata-Rata',
          'Valuasi (Rp)',
          'Status',
        ],
        rows,
      });
    }

    if (selected.has('raw_material_usage')) {
      const cat = catalogMap.get('raw_material_usage')!;
      const filtered = this.rawMaterialUsages
        .filter((u) => u.usage_date >= params.dateFrom && u.usage_date <= params.dateTo)
        .sort((a, b) => b.usage_date.localeCompare(a.usage_date) || b.created_at.localeCompare(a.created_at));
      const rows = filtered.map((u) => [
        u.usage_date,
        u.batch_no ?? (u.usage_type === 'waste' ? 'Rusak/Susut' : u.usage_type === 'adjustment_in' ? 'Penyesuaian Masuk' : 'Manual'),
        u.raw_material_name,
        u.product_name ?? '-',
        `${u.qty_used} ${u.unit}`,
        formatIdr(u.unit_cost_idr),
        formatIdr(u.total_cost_idr),
        formatIdr(u.reject_cost_idr),
        u.created_by_name,
      ]);
      const totCost = filtered.reduce((s, u) => s + u.total_cost_idr, 0);
      const totRej = filtered.reduce((s, u) => s + u.reject_cost_idr, 0);
      if (rows.length > 0) {
        rows.push(['TOTAL', `${filtered.length} catatan`, '-', '-', '-', '-', formatIdr(totCost), formatIdr(totRej), '-']);
      }
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Tanggal',
          'Ref / Batch',
          'Bahan Baku',
          'Produk Kue',
          'Qty Pakai',
          'Harga / Unit',
          'Biaya Pakai (Rp)',
          'Biaya Reject (Rp)',
          'PIC',
        ],
        rows,
      });
    }

    if (selected.has('users')) {
      const cat = catalogMap.get('users')!;
      const rows = Array.from(this.users.values())
        .sort((a, b) => a.full_name.localeCompare(b.full_name))
        .map((u) => {
          const outlet = u.outlet_id ? this.outlets.get(u.outlet_id) : undefined;
          const ordersCnt = Array.from(this.orders.values()).filter(
            (o) => o.created_by === u.user_id && o.order_date >= params.dateFrom && o.order_date <= params.dateTo
          ).length;
          const batchCnt = Array.from(this.batches.values()).filter(
            (b) => b.created_by === u.user_id && b.production_date >= params.dateFrom && b.production_date <= params.dateTo
          ).length;
          const sjCnt = Array.from(this.shipments.values()).filter(
            (s) => s.created_by === u.user_id && s.shipment_date >= params.dateFrom && s.shipment_date <= params.dateTo
          ).length;
          const auditCnt = this.auditLogs.filter((a) => a.actor_user_id === u.user_id).length;
          return [
            u.full_name,
            u.email,
            u.roles.map((r) => ROLE_LABELS[r]).join(', '),
            outlet ? `[${outlet.code}] ${outlet.name}` : 'Gudang Pusat',
            u.department ?? '',
            u.is_active ? 'Aktif' : 'Nonaktif',
            isOnlineFn?.(u.user_id) ? 'Online' : 'Offline',
            ordersCnt,
            batchCnt,
            sjCnt,
            auditCnt,
          ];
        });
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Nama Lengkap (PIC)',
          'Email Login',
          'Role',
          'Lokasi Penugasan',
          'Bagian',
          'Status Akun',
          'Status Kehadiran',
          'PO Dibuat',
          'Batch Produksi',
          'SJ Dibuat',
          'Total Jejak Audit',
        ],
        rows,
      });
    }

    if (selected.has('audit_logs')) {
      const cat = catalogMap.get('audit_logs')!;
      const rows = this.auditLogs
        .filter((a) => {
          const d = getJakartaDateParts(new Date(a.created_at)).isoDate;
          return d >= params.dateFrom && d <= params.dateTo;
        })
        .sort((a, b) => b.id - a.id)
        .map((a) => [
          a.id,
          formatJakartaDateTime(a.created_at),
          userName(a.actor_user_id),
          a.actor_role_snapshot ?? '—',
          a.action,
          a.entity_table,
          a.entity_id,
          a.reason ?? '',
          a.after_data ? JSON.stringify(a.after_data) : '',
        ]);
      sheets.push({
        id: cat.id,
        sheetName: cat.sheetName,
        title: cat.label,
        headers: [
          'Log ID',
          'Waktu (WIB)',
          'PIC Pelaku',
          'Role PIC',
          'Aksi',
          'Tabel Database',
          'ID Data',
          'Alasan / Keterangan',
          'Ringkasan Data Baru',
        ],
        rows,
      });
    }

    this.appendAudit(
      ctx,
      'export_database_report',
      'reports',
      `db-export-${params.format}`,
      null,
      {
        datasets: params.datasets,
        date_from: params.dateFrom,
        date_to: params.dateTo,
        format: params.format,
        sheet_count: sheets.length,
      },
      `Unduh laporan database (${params.datasets.length} tabel · ${params.format.toUpperCase()})`
    );

    return { meta, sheets };
  }

  listReportDownloadHistory(ctx: AuthenticatedContext): ReportDownloadHistoryItem[] {
    this.requirePerm(ctx, 'reports:database_export');
    return this.auditLogs
      .filter((a) => a.action === 'export_database_report' || a.action === 'export_csv')
      .sort((a, b) => b.id - a.id)
      .slice(0, 50)
      .map((a) => {
        const after = (a.after_data ?? {}) as Record<string, unknown>;
        const datasets = Array.isArray(after.datasets)
          ? (after.datasets as string[])
          : [String(after.report_type ?? a.entity_id)];
        return {
          id: a.id,
          downloaded_at: a.created_at,
          pic_name: a.actor_user_id ? this.users.get(a.actor_user_id)?.full_name ?? 'Sistem' : 'Sistem',
          pic_role: a.actor_role_snapshot ?? '—',
          report_type: a.action === 'export_database_report' ? 'Database Lengkap' : 'Laporan Tunggal',
          datasets,
          date_from: String(after.date_from ?? ''),
          date_to: String(after.date_to ?? ''),
          format: String(after.format ?? 'csv').toUpperCase(),
        };
      });
  }

  // =========================================================================
  // REGIONAL BRANCH / STORE PORTAL & MASTER MULTI-BRANCH MONITORING
  // =========================================================================
  private resolveScopedOutletId(ctx: AuthenticatedContext, requestedOutletId?: string): string {
    if (hasPermission(ctx.roles, 'branches:monitor') && requestedOutletId) {
      if (!this.outlets.has(requestedOutletId)) {
        throw new DomainError(404, 'OUTLET_NOT_FOUND', 'Cabang/outlet tidak ditemukan');
      }
      return requestedOutletId;
    }
    this.requirePerm(ctx, 'outlet:portal');
    const userOutletId = ctx.outletId ?? this.users.get(ctx.userId)?.outlet_id ?? null;
    if (!userOutletId || !this.outlets.has(userOutletId)) {
      throw new DomainError(
        403,
        'OUTLET_NOT_ASSIGNED',
        'Akun Anda belum terhubung ke cabang/daerah tertentu. Hubungi Master.'
      );
    }
    if (requestedOutletId && requestedOutletId !== userOutletId) {
      throw new DomainError(403, 'FORBIDDEN_OUTLET', 'Anda hanya dapat mengakses data cabang Anda sendiri');
    }
    return userOutletId;
  }

  getOutletProductOnHand(outletId: string, productId: string): number {
    return roundQty(
      this.outletMovements
        .filter((m) => m.outlet_id === outletId && m.product_id === productId)
        .reduce((s, m) => s + m.qty_delta, 0)
    );
  }

  private computeOutletBalancesAll(
    outletId: string,
    dateFrom?: string,
    dateTo?: string
  ): OutletInventoryBalance[] {
    const outlet = this.outlets.get(outletId);
    const today = getJakartaDateParts().isoDate;
    const from = dateFrom || `${today.slice(0, 7)}-01`;
    const to = dateTo || today;

    const outletMovs = this.outletMovements.filter((m) => m.outlet_id === outletId);
    const onHandMap = new Map<string, number>();
    const soldMap = new Map<string, number>();
    const nonSaleMap = new Map<string, number>();
    const recvMap = new Map<string, number>();
    const inTransitMap = new Map<string, number>();

    for (const sh of this.shipments.values()) {
      if (sh.outlet_id === outletId && sh.status === 'dispatched') {
        for (const item of this.shipmentItems.values()) {
          if (item.shipment_id === sh.id) {
            inTransitMap.set(
              item.product_id,
              roundQty((inTransitMap.get(item.product_id) ?? 0) + item.qty)
            );
          }
        }
      }
    }

    for (const m of outletMovs) {
      onHandMap.set(m.product_id, roundQty((onHandMap.get(m.product_id) ?? 0) + m.qty_delta));
      if (m.business_date >= from && m.business_date <= to) {
        if (m.movement_type === 'daily_sale') {
          soldMap.set(m.product_id, roundQty((soldMap.get(m.product_id) ?? 0) + Math.abs(m.qty_delta)));
        } else if (
          m.movement_type === 'waste_damage' ||
          m.movement_type === 'internal_use' ||
          m.movement_type === 'stock_loss' ||
          m.movement_type === 'other_out'
        ) {
          nonSaleMap.set(m.product_id, roundQty((nonSaleMap.get(m.product_id) ?? 0) + Math.abs(m.qty_delta)));
        } else if (m.movement_type === 'receive_shipment') {
          recvMap.set(m.product_id, roundQty((recvMap.get(m.product_id) ?? 0) + m.qty_delta));
        }
      }
    }

    return Array.from(this.products.values())
      .filter((p) => p.is_active)
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
      .map((p) => {
        const onHand = onHandMap.get(p.id) ?? 0;
        const storeMin = p.branch_minimum_stock ?? Math.max(Math.ceil(p.minimum_stock / 4), 5);
        return {
          outlet_id: outletId,
          outlet_code: outlet?.code ?? '???',
          outlet_name: outlet?.name ?? 'Cabang',
          product_id: p.id,
          sku: p.sku,
          product_name: p.name,
          category_name: p.category_id ? this.categories.get(p.category_id)?.name ?? null : null,
          base_unit: p.base_unit,
          image_url: p.image_url ?? null,
          on_hand: onHand,
          in_transit_qty: inTransitMap.get(p.id) ?? 0,
          store_min_stock: storeMin,
          status: computeStockStatus(onHand, storeMin),
          sold_period: soldMap.get(p.id) ?? 0,
          non_sale_out_period: nonSaleMap.get(p.id) ?? 0,
          received_period: recvMap.get(p.id) ?? 0,
        };
      });
  }

  getOutletPortalOverview(
    ctx: AuthenticatedContext,
    params?: { dateFrom?: string; dateTo?: string; outletId?: string }
  ) {
    const outletId = this.resolveScopedOutletId(ctx, params?.outletId);
    const outlet = this.outlets.get(outletId)!;
    const today = getJakartaDateParts().isoDate;
    const dateFrom = params?.dateFrom || `${today.slice(0, 7)}-01`;
    const dateTo = params?.dateTo || today;

    const balances = this.computeOutletBalancesAll(outletId, dateFrom, dateTo);
    const totalOnHand = roundQty(balances.reduce((s, b) => s + b.on_hand, 0));
    const inTransitQty = roundQty(balances.reduce((s, b) => s + b.in_transit_qty, 0));
    const lowStockCount = balances.filter((b) => b.status === 'MENIPIS').length;
    const outOfStockCount = balances.filter((b) => b.status === 'HABIS').length;
    const soldPeriod = roundQty(balances.reduce((s, b) => s + b.sold_period, 0));
    const nonSalePeriod = roundQty(balances.reduce((s, b) => s + b.non_sale_out_period, 0));
    const receivedPeriod = roundQty(balances.reduce((s, b) => s + b.received_period, 0));

    const branchOrders = Array.from(this.orders.values())
      .filter((o) => o.outlet_id === outletId)
      .map((o) => this.buildOrderWithProgress(o));
    const activeOrdersCount = branchOrders.filter(
      (o) => o.status !== 'Terkirim' && o.status !== 'Dibatalkan'
    ).length;

    const branchShipments = Array.from(this.shipments.values()).filter(
      (s) => s.outlet_id === outletId
    );
    const pendingIncomingCount = branchShipments.filter((s) => s.status === 'dispatched').length;

    return {
      outlet: {
        id: outlet.id,
        code: outlet.code,
        name: outlet.name,
        area: outlet.area,
        address: outlet.address,
        contact_name: outlet.contact_name,
        phone: outlet.phone,
      },
      date_from: dateFrom,
      date_to: dateTo,
      kpis: {
        total_on_hand: totalOnHand,
        in_transit_qty: inTransitQty,
        low_stock_count: lowStockCount,
        out_of_stock_count: outOfStockCount,
        pending_incoming_shipments: pendingIncomingCount,
        active_orders_count: activeOrdersCount,
        period_daily_sales_qty: soldPeriod,
        period_non_sale_out_qty: nonSalePeriod,
        period_received_qty: receivedPeriod,
      },
    };
  }

  getOutletInventoryBalances(
    ctx: AuthenticatedContext,
    params: {
      outletId?: string;
      search?: string;
      status?: string;
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<OutletInventoryBalance> {
    const outletId = this.resolveScopedOutletId(ctx, params.outletId);
    let list = this.computeOutletBalancesAll(outletId, params.dateFrom, params.dateTo);
    const q = (params.search ?? '').trim().toLowerCase();
    if (params.status) list = list.filter((b) => b.status === params.status);
    if (q) {
      list = list.filter(
        (b) =>
          b.product_name.toLowerCase().includes(q) ||
          (b.sku ?? '').toLowerCase().includes(q) ||
          (b.category_name ?? '').toLowerCase().includes(q)
      );
    }
    return this.paginate(list, params.page, params.pageSize);
  }

  listOutletMovements(
    ctx: AuthenticatedContext,
    params: {
      outletId?: string;
      search?: string;
      movementType?: OutletMovementType | '';
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<OutletInventoryMovement> {
    const outletId = this.resolveScopedOutletId(ctx, params.outletId);
    const outlet = this.outlets.get(outletId);
    const q = (params.search ?? '').trim().toLowerCase();

    let list = this.outletMovements
      .filter((m) => m.outlet_id === outletId)
      .map((m) => {
        const prod = this.products.get(m.product_id);
        const creator = this.users.get(m.created_by);
        return {
          ...m,
          outlet_code: outlet?.code ?? '???',
          outlet_name: outlet?.name ?? 'Cabang',
          product_name: prod?.name ?? 'Produk',
          product_sku: prod?.sku ?? null,
          created_by_name: creator?.full_name ?? 'Sistem',
          created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Sistem',
        };
      });

    if (params.movementType) list = list.filter((m) => m.movement_type === params.movementType);
    if (params.dateFrom) list = list.filter((m) => m.business_date >= params.dateFrom!);
    if (params.dateTo) list = list.filter((m) => m.business_date <= params.dateTo!);
    if (q) {
      list = list.filter(
        (m) =>
          (m.product_name ?? '').toLowerCase().includes(q) ||
          (m.source_ref ?? '').toLowerCase().includes(q) ||
          (m.reason ?? '').toLowerCase().includes(q) ||
          (m.created_by_name ?? '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return this.paginate(list, params.page, params.pageSize);
  }

  async recordOutletStockUsage(
    ctx: AuthenticatedContext,
    input: {
      outlet_id?: string;
      business_date: string;
      movement_type: Exclude<OutletMovementType, 'receive_shipment'>;
      reason?: string | null;
      items: Array<{ product_id: string; qty: number; item_note?: string | null }>;
    },
    idempotencyKey?: string
  ): Promise<{ movements: OutletInventoryMovement[]; outlet_code: string }> {
    const outletId = this.resolveScopedOutletId(ctx, input.outlet_id);
    const outlet = this.outlets.get(outletId)!;
    const isOutbound =
      input.movement_type !== 'adjustment_in' && input.movement_type !== 'opening_store';

    if (
      input.movement_type !== 'daily_sale' &&
      input.movement_type !== 'opening_store' &&
      (!input.reason || input.reason.trim().length < 3)
    ) {
      throw new DomainError(
        400,
        'REASON_REQUIRED',
        `Alasan/keterangan wajib diisi minimal 3 karakter untuk ${OUTLET_MOVEMENT_LABELS[input.movement_type]}`
      );
    }

    const lockKeys = [
      ...input.items.map((i) => `outlet_stock:${outletId}:${i.product_id}`),
    ];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<{ movements: OutletInventoryMovement[]; outlet_code: string }>(
        ctx.userId,
        idempotencyKey
      );
      if (cached) return cached;

      // Validate products & sufficient store stock for outbound
      for (const item of input.items) {
        const prod = this.products.get(item.product_id);
        if (!prod) throw new DomainError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan');
        const qty = roundQty(item.qty);
        if (qty <= 0) throw new DomainError(400, 'INVALID_QTY', 'Jumlah harus lebih dari 0');

        if (isOutbound) {
          const currentOnHand = this.getOutletProductOnHand(outletId, prod.id);
          if (currentOnHand < qty) {
            throw new DomainError(
              409,
              'INSUFFICIENT_STORE_STOCK',
              `Stok toko ${outlet.code} untuk ${prod.name} tidak mencukupi (tersedia: ${currentOnHand} ${prod.base_unit}, dikurangi: ${qty})`,
              { product_id: prod.id, available_store_stock: currentOnHand, requested: qty }
            );
          }
        }
      }

      const now = new Date().toISOString();
      const refPrefix =
        input.movement_type === 'daily_sale'
          ? 'SLS'
          : input.movement_type === 'opening_store'
            ? 'OPN'
            : input.movement_type === 'adjustment_in'
              ? 'ADJ'
              : 'OUT';
      const seqKey = `OMV:${outletId}:${input.business_date}`;
      const seq = (this.counters.get(seqKey) ?? 0) + 1;
      this.counters.set(seqKey, seq);
      const sourceRef = `${refPrefix}/${outlet.code}/${input.business_date.replace(/-/g, '')}/${String(seq).padStart(3, '0')}`;

      const created: OutletInventoryMovement[] = [];
      for (const item of input.items) {
        const prod = this.products.get(item.product_id)!;
        const delta = isOutbound ? -roundQty(item.qty) : roundQty(item.qty);
        const reasonText =
          item.item_note?.trim() ||
          input.reason?.trim() ||
          `${OUTLET_MOVEMENT_LABELS[input.movement_type]} ${outlet.code}`;

        const mov: OutletInventoryMovement = {
          id: crypto.randomUUID(),
          outlet_id: outletId,
          outlet_code: outlet.code,
          outlet_name: outlet.name,
          product_id: prod.id,
          product_name: prod.name,
          product_sku: prod.sku,
          movement_type: input.movement_type,
          qty_delta: delta,
          unit_snapshot: prod.base_unit,
          business_date: input.business_date,
          source_ref: sourceRef,
          reason: reasonText,
          created_at: now,
          created_by: ctx.userId,
          created_by_name: ctx.fullName,
        };
        this.outletMovements.push(Object.freeze(mov));
        created.push(mov);
      }

      this.appendAudit(
        ctx,
        'outlet_stock_usage',
        'outlet_inventory_movements',
        sourceRef,
        null,
        {
          outlet_code: outlet.code,
          movement_type: input.movement_type,
          item_count: created.length,
          total_qty: roundQty(created.reduce((s, m) => s + Math.abs(m.qty_delta), 0)),
        },
        input.reason?.trim() || OUTLET_MOVEMENT_LABELS[input.movement_type]
      );

      const response = { movements: created, outlet_code: outlet.code };
      this.saveIdempotency(ctx.userId, idempotencyKey, 'outlet_stock_usage', response);
      return response;
    });
  }

  async createOutletOrderRequest(
    ctx: AuthenticatedContext,
    input: {
      order_date: string;
      requested_delivery_date?: string | null;
      notes?: string | null;
      items: Array<{ product_id: string; ordered_qty: number; notes?: string | null }>;
    },
    idempotencyKey?: string
  ): Promise<OrderWithProgress> {
    const outletId = this.resolveScopedOutletId(ctx);
    const outlet = this.outlets.get(outletId);
    if (!outlet || !outlet.is_active) {
      throw new DomainError(400, 'OUTLET_INACTIVE', 'Cabang/outlet tidak aktif');
    }

    const dateParts = parseIsoDateParts(input.order_date);
    const counterKey = `PO:${outletId}:${dateParts.periodMonth}`;
    const lockKeys = [`counter:${counterKey}`];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<OrderWithProgress>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const seenProducts = new Set<string>();
      for (const item of input.items) {
        if (seenProducts.has(item.product_id)) {
          throw new DomainError(400, 'DUPLICATE_PRODUCT', 'Produk duplikat dalam satu permintaan tidak diizinkan');
        }
        seenProducts.add(item.product_id);
        const prod = this.products.get(item.product_id);
        if (!prod || !prod.is_active) {
          throw new DomainError(400, 'PRODUCT_INACTIVE', 'Produk tidak ditemukan atau nonaktif');
        }
      }

      const nextVal = (this.counters.get(counterKey) ?? 0) + 1;
      this.counters.set(counterKey, nextVal);
      const orderNo = formatDocumentNumber(this.settings.po_pattern, {
        outletCode: outlet.code,
        seq: nextVal,
        month: dateParts.month,
        year: dateParts.year,
      });

      const now = new Date().toISOString();
      const orderId = crypto.randomUUID();
      const order: InternalOrder = {
        id: orderId,
        order_no: orderNo,
        outlet_id: outlet.id,
        order_date: input.order_date,
        requested_delivery_date: input.requested_delivery_date ?? null,
        notes: input.notes?.trim() || `Permintaan cabang ${outlet.code}`,
        cancelled_at: null,
        cancelled_by: null,
        cancellation_reason: null,
        created_at: now,
        created_by: ctx.userId,
        updated_at: now,
      };
      this.orders.set(orderId, order);

      for (const item of input.items) {
        const prod = this.products.get(item.product_id)!;
        const oi: InternalOrderItem = {
          id: crypto.randomUUID(),
          order_id: orderId,
          product_id: prod.id,
          ordered_qty: roundQty(item.ordered_qty),
          unit_snapshot: prod.base_unit,
          notes: item.notes?.trim() || null,
          created_at: now,
        };
        this.orderItems.set(oi.id, oi);
      }

      const result = this.buildOrderWithProgress(order);
      this.appendAudit(
        ctx,
        'outlet_create_order',
        'orders',
        orderId,
        null,
        { order_no: orderNo, outlet_code: outlet.code, item_count: input.items.length },
        order.notes
      );
      this.saveIdempotency(ctx.userId, idempotencyKey, 'outlet_create_order', result);
      return result;
    });
  }

  listOutletOrders(
    ctx: AuthenticatedContext,
    params: {
      outletId?: string;
      search?: string;
      status?: OrderOperationalStatus | '';
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<OrderWithProgress> {
    const outletId = this.resolveScopedOutletId(ctx, params.outletId);
    const q = (params.search ?? '').trim().toLowerCase();
    let list = Array.from(this.orders.values())
      .filter((o) => o.outlet_id === outletId)
      .map((o) => this.buildOrderWithProgress(o));

    if (params.status) list = list.filter((o) => o.status === params.status);
    if (q) {
      list = list.filter(
        (o) =>
          o.order_no.toLowerCase().includes(q) ||
          o.items.some((i) => i.product_name.toLowerCase().includes(q))
      );
    }
    list.sort((a, b) => b.order_date.localeCompare(a.order_date) || b.created_at.localeCompare(a.created_at));
    return this.paginate(list, params.page, params.pageSize);
  }

  listOutletShipments(
    ctx: AuthenticatedContext,
    params: {
      outletId?: string;
      status?: ShipmentStatus | '';
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<Shipment> {
    const outletId = this.resolveScopedOutletId(ctx, params.outletId);
    let list = Array.from(this.shipments.values())
      .filter((s) => s.outlet_id === outletId && s.status !== 'draft')
      .map((s) => this.buildShipment(ctx, s));

    if (params.status) list = list.filter((s) => s.status === params.status);
    list.sort((a, b) => {
      // Show dispatched (pending receive) first!
      const aPend = a.status === 'dispatched' ? 0 : 1;
      const bPend = b.status === 'dispatched' ? 0 : 1;
      if (aPend !== bPend) return aPend - bPend;
      return b.shipment_date.localeCompare(a.shipment_date) || b.created_at.localeCompare(a.created_at);
    });
    return this.paginate(list, params.page, params.pageSize);
  }

  async outletReceiveShipment(
    ctx: AuthenticatedContext,
    shipmentId: string,
    receivedByName?: string,
    notes?: string | null
  ): Promise<Shipment> {
    const outletId = this.resolveScopedOutletId(ctx);
    return this.locks.withLocks([`shipment:${shipmentId}`, `outlet_receive:${outletId}`], () => {
      const shipment = this.shipments.get(shipmentId);
      if (!shipment) throw new DomainError(404, 'SHIPMENT_NOT_FOUND', 'Surat Jalan tidak ditemukan');
      if (shipment.outlet_id !== outletId) {
        throw new DomainError(403, 'FORBIDDEN_SHIPMENT', 'Surat Jalan ini bukan milik cabang Anda');
      }
      if (shipment.status !== 'dispatched') {
        throw new DomainError(
          409,
          'INVALID_SHIPMENT_STATUS',
          `Surat Jalan berstatus '${shipment.status}' tidak dapat dikonfirmasi diterima`
        );
      }

      const outlet = this.outlets.get(outletId);
      const autoReceiver = outlet ? `${outlet.name} (${ctx.fullName})` : ctx.fullName;
      const finalReceiver = receivedByName?.trim() || autoReceiver;

      const now = new Date().toISOString();
      shipment.status = 'delivered';
      shipment.delivered_at = now;
      shipment.received_by_name = finalReceiver;
      if (notes?.trim()) {
        shipment.additional_notes = shipment.additional_notes
          ? `${shipment.additional_notes} | Terima Cabang: ${notes.trim()}`
          : `Terima Cabang: ${notes.trim()}`;
      }

      this.creditOutletFromShipmentLocked(ctx, shipment, now);

      this.appendAudit(
        ctx,
        'outlet_receive_shipment',
        'shipments',
        shipmentId,
        { status: 'dispatched' },
        { status: 'delivered', received_by_name: shipment.received_by_name, delivered_at: now },
        notes?.trim() || 'Barang diterima langsung oleh cabang dan masuk stok toko'
      );
      return this.buildShipment(ctx, shipment);
    });
  }

  async recordOutletStockOpname(
    ctx: AuthenticatedContext,
    input: {
      business_date: string;
      notes?: string | null;
      items: Array<{ product_id: string; physical_qty: number }>;
    },
    idempotencyKey?: string
  ): Promise<{
    so_ref: string;
    outlet_code: string;
    adjusted_count: number;
    movements: OutletInventoryMovement[];
  }> {
    const outletId = this.resolveScopedOutletId(ctx);
    const outlet = this.outlets.get(outletId)!;
    const lockKeys = [
      ...input.items.map((i) => `outlet_stock:${outletId}:${i.product_id}`),
    ];
    if (idempotencyKey) lockKeys.push(`idem:${ctx.userId}:${idempotencyKey}`);

    return this.locks.withLocks(lockKeys, () => {
      const cached = this.checkIdempotency<{
        so_ref: string;
        outlet_code: string;
        adjusted_count: number;
        movements: OutletInventoryMovement[];
      }>(ctx.userId, idempotencyKey);
      if (cached) return cached;

      const seqKey = `SO:${outletId}:${input.business_date}`;
      const seq = (this.counters.get(seqKey) ?? 0) + 1;
      this.counters.set(seqKey, seq);
      const soRef = `SO/${outlet.code}/${input.business_date.replace(/-/g, '')}/${String(seq).padStart(3, '0')}`;
      const now = new Date().toISOString();

      const created: OutletInventoryMovement[] = [];
      for (const item of input.items) {
        const prod = this.products.get(item.product_id);
        if (!prod) throw new DomainError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan');
        const systemQty = this.getOutletProductOnHand(outletId, prod.id);
        const physicalQty = roundQty(item.physical_qty);
        const diff = roundQty(physicalQty - systemQty);
        if (diff === 0) continue;

        const mType: OutletMovementType = diff > 0 ? 'adjustment_in' : 'stock_loss';
        const noteSuffix = input.notes?.trim() ? ` · Catatan: ${input.notes.trim()}` : '';
        const mov: OutletInventoryMovement = {
          id: crypto.randomUUID(),
          outlet_id: outletId,
          outlet_code: outlet.code,
          outlet_name: outlet.name,
          product_id: prod.id,
          product_name: prod.name,
          product_sku: prod.sku,
          movement_type: mType,
          qty_delta: diff,
          unit_snapshot: prod.base_unit,
          business_date: input.business_date,
          source_ref: soRef,
          reason: `Stock Opname (SO): Sistem ${systemQty} -> Fisik ${physicalQty}${noteSuffix}`,
          created_at: now,
          created_by: ctx.userId,
          created_by_name: ctx.fullName,
        };
        this.outletMovements.push(Object.freeze(mov));
        created.push(mov);
      }

      this.appendAudit(
        ctx,
        'outlet_stock_opname',
        'outlet_inventory_movements',
        soRef,
        null,
        {
          outlet_code: outlet.code,
          so_ref: soRef,
          checked_skus: input.items.length,
          adjusted_skus: created.length,
        },
        input.notes?.trim() || `Stock Opname cabang ${outlet.code}`
      );

      const response = {
        so_ref: soRef,
        outlet_code: outlet.code,
        adjusted_count: created.length,
        movements: created,
      };
      this.saveIdempotency(ctx.userId, idempotencyKey, 'outlet_stock_opname', response);
      return response;
    });
  }

  listBranchNonSaleLosses(
    ctx: AuthenticatedContext,
    params: {
      outletId?: string;
      movementType?: OutletMovementType | '';
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
    }
  ): PaginatedResponse<OutletInventoryMovement> {
    this.requirePerm(ctx, 'branches:monitor');
    const nonSaleTypes = new Set<OutletMovementType>([
      'waste_damage',
      'stock_loss',
      'internal_use',
      'other_out',
    ]);
    const q = (params.search ?? '').trim().toLowerCase();
    let list = this.outletMovements
      .filter((m) => nonSaleTypes.has(m.movement_type))
      .map((m) => {
        const out = this.outlets.get(m.outlet_id);
        const prod = this.products.get(m.product_id);
        const creator = this.users.get(m.created_by);
        return {
          ...m,
          outlet_code: out?.code ?? m.outlet_code ?? '???',
          outlet_name: out?.name ?? m.outlet_name ?? 'Cabang',
          product_name: prod?.name ?? m.product_name ?? 'Produk',
          product_sku: prod?.sku ?? m.product_sku ?? null,
          created_by_name: creator?.full_name ?? m.created_by_name ?? 'Staf Cabang',
          created_by_role: creator ? creator.roles.map((r) => ROLE_LABELS[r]).join(', ') : 'Cabang / Toko',
        };
      });

    if (params.outletId) list = list.filter((m) => m.outlet_id === params.outletId);
    if (params.movementType) list = list.filter((m) => m.movement_type === params.movementType);
    if (params.dateFrom) list = list.filter((m) => m.business_date >= params.dateFrom!);
    if (params.dateTo) list = list.filter((m) => m.business_date <= params.dateTo!);
    if (q) {
      list = list.filter(
        (m) =>
          (m.product_name ?? '').toLowerCase().includes(q) ||
          (m.outlet_name ?? '').toLowerCase().includes(q) ||
          (m.outlet_code ?? '').toLowerCase().includes(q) ||
          (m.reason ?? '').toLowerCase().includes(q) ||
          (m.source_ref ?? '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return this.paginate(list, params.page, params.pageSize);
  }

  getMasterBranchOverview(
    ctx: AuthenticatedContext,
    params: { dateFrom: string; dateTo: string },
    isOnlineFn?: (uid: string) => boolean,
    getLastSeenFn?: (uid: string) => string | null
  ): MasterBranchOverviewResponse {
    this.requirePerm(ctx, 'branches:monitor');

    const centralBalances = this.computeAllBalances().filter((b) => b.is_active);
    const activeOutlets = Array.from(this.outlets.values())
      .filter((o) => o.is_active)
      .sort((a, b) => a.code.localeCompare(b.code));

    const branchBalancesByOutlet = new Map<string, OutletInventoryBalance[]>();
    const branches: OutletBranchSummary[] = activeOutlets.map((o) => {
      const bals = this.computeOutletBalancesAll(o.id, params.dateFrom, params.dateTo);
      branchBalancesByOutlet.set(o.id, bals);

      const branchOrders = Array.from(this.orders.values())
        .filter((ord) => ord.outlet_id === o.id)
        .map((ord) => this.buildOrderWithProgress(ord));
      const activeOrdersCount = branchOrders.filter(
        (ord) => ord.status !== 'Terkirim' && ord.status !== 'Dibatalkan'
      ).length;
      const pendingIncoming = Array.from(this.shipments.values()).filter(
        (sh) => sh.outlet_id === o.id && sh.status === 'dispatched'
      ).length;

      const branchUsers = Array.from(this.users.values())
        .filter((u) => u.is_active && u.outlet_id === o.id)
        .map((u) => ({
          user_id: u.user_id,
          full_name: u.full_name,
          email: u.email,
          is_online: isOnlineFn ? isOnlineFn(u.user_id) : false,
          last_seen_at: getLastSeenFn?.(u.user_id) ?? u.last_seen_at,
        }));

      return {
        outlet_id: o.id,
        outlet_code: o.code,
        outlet_name: o.name,
        area: o.area,
        is_active: o.is_active,
        total_on_hand: roundQty(bals.reduce((s, b) => s + b.on_hand, 0)),
        in_transit_qty: roundQty(bals.reduce((s, b) => s + b.in_transit_qty, 0)),
        low_stock_skus: bals.filter((b) => b.status === 'MENIPIS').length,
        out_of_stock_skus: bals.filter((b) => b.status === 'HABIS').length,
        pending_incoming_shipments: pendingIncoming,
        active_orders_count: activeOrdersCount,
        period_received_qty: roundQty(bals.reduce((s, b) => s + b.received_period, 0)),
        period_daily_sales_qty: roundQty(bals.reduce((s, b) => s + b.sold_period, 0)),
        period_non_sale_out_qty: roundQty(bals.reduce((s, b) => s + b.non_sale_out_period, 0)),
        branch_users: branchUsers,
      };
    });

    const matrix: WarehouseVsBranchMatrixRow[] = centralBalances.map((cb) => {
      const byOutlet: Record<string, number> = {};
      let branchesSum = 0;
      for (const o of activeOutlets) {
        const bal = branchBalancesByOutlet.get(o.id)?.find((x) => x.product_id === cb.product_id);
        const qty = bal?.on_hand ?? 0;
        byOutlet[o.id] = qty;
        branchesSum = roundQty(branchesSum + qty);
      }
      return {
        product_id: cb.product_id,
        sku: cb.sku,
        product_name: cb.product_name,
        category_name: cb.category_name,
        base_unit: cb.base_unit,
        image_url: cb.image_url ?? null,
        central_on_hand: cb.on_hand,
        central_free_stock: cb.free_stock,
        central_status: cb.status,
        in_transit_qty: cb.in_transit_qty,
        by_outlet: byOutlet,
        total_branches_on_hand: branchesSum,
        grand_total_on_hand: roundQty(cb.on_hand + cb.in_transit_qty + branchesSum),
      };
    });

    const centralTotal = roundQty(centralBalances.reduce((s, b) => s + b.on_hand, 0));
    const inTransitTotal = roundQty(centralBalances.reduce((s, b) => s + b.in_transit_qty, 0));
    const allBranchesTotal = roundQty(branches.reduce((s, b) => s + b.total_on_hand, 0));

    return {
      date_from: params.dateFrom,
      date_to: params.dateTo,
      kpis: {
        central_warehouse_total: centralTotal,
        in_transit_total: inTransitTotal,
        all_branches_total: allBranchesTotal,
        company_grand_total: roundQty(centralTotal + inTransitTotal + allBranchesTotal),
        period_total_sales: roundQty(branches.reduce((s, b) => s + b.period_daily_sales_qty, 0)),
        period_total_non_sale_out: roundQty(branches.reduce((s, b) => s + b.period_non_sale_out_qty, 0)),
        period_total_received: roundQty(branches.reduce((s, b) => s + b.period_received_qty, 0)),
        active_branches_count: branches.length,
        pending_incoming_total: branches.reduce((s, b) => s + b.pending_incoming_shipments, 0),
      },
      branches,
      matrix,
    };
  }

  // =========================================================================
  // WHATSAPP-STYLE INTERNAL CHAT (Text, File, Image, Voice Note, Emoji, Ticks)
  // =========================================================================
  listChatContacts(
    ctx: AuthenticatedContext,
    isOnlineFn: (uid: string) => boolean,
    getLastSeenFn: (uid: string) => string | null
  ): ChatContact[] {
    this.requirePerm(ctx, 'chat:use');
    const contacts: ChatContact[] = [];

    for (const u of this.users.values()) {
      if (!u.is_active || u.user_id === ctx.userId) continue;

      const conv = this.chatMessages.filter(
        (m) =>
          (m.sender_id === ctx.userId && m.recipient_id === u.user_id) ||
          (m.sender_id === u.user_id && m.recipient_id === ctx.userId)
      );
      const lastMsg = conv.length > 0 ? conv[conv.length - 1] : null;
      const unreadCount = conv.filter(
        (m) => m.sender_id === u.user_id && m.recipient_id === ctx.userId && m.status !== 'read'
      ).length;

      contacts.push({
        user_id: u.user_id,
        email: u.email,
        full_name: u.full_name,
        roles: [...u.roles],
        department: u.department,
        bio: u.bio,
        avatar_url: u.avatar_url,
        is_online: isOnlineFn(u.user_id),
        last_seen_at: getLastSeenFn(u.user_id) ?? u.last_seen_at,
        unread_count: unreadCount,
        last_message: lastMsg ? this.enrichChatMessage(lastMsg) : null,
      });
    }

    contacts.sort((a, b) => {
      const aTime = a.last_message?.created_at ?? '';
      const bTime = b.last_message?.created_at ?? '';
      if (aTime !== bTime) return bTime.localeCompare(aTime);
      if (a.is_online !== b.is_online) return a.is_online ? -1 : 1;
      return a.full_name.localeCompare(b.full_name);
    });
    return contacts;
  }

  getTotalUnreadChatCount(userId: string): number {
    return this.chatMessages.filter((m) => m.recipient_id === userId && m.status !== 'read').length;
  }

  listChatMessages(
    ctx: AuthenticatedContext,
    peerUserId: string,
    params?: { page?: number; pageSize?: number }
  ): PaginatedResponse<ChatMessage> {
    this.requirePerm(ctx, 'chat:use');
    const peer = this.users.get(peerUserId);
    if (!peer) throw new DomainError(404, 'USER_NOT_FOUND', 'Pengguna chat tidak ditemukan');

    const conv = this.chatMessages
      .filter(
        (m) =>
          (m.sender_id === ctx.userId && m.recipient_id === peerUserId) ||
          (m.sender_id === peerUserId && m.recipient_id === ctx.userId)
      )
      .map((m) => this.enrichChatMessage(m));

    const pageSize = Math.min(Math.max(Number(params?.pageSize) || 40, 1), 100);
    const total = conv.length;
    const totalPages = Math.max(Math.ceil(total / pageSize), 1);
    // Page 1 = latest messages; page 2 = older messages, returned in chronological order
    const page = Math.min(Math.max(Number(params?.page) || 1, 1), totalPages);
    const end = Math.max(total - (page - 1) * pageSize, 0);
    const start = Math.max(end - pageSize, 0);

    return {
      data: conv.slice(start, end),
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  async sendChatMessage(
    ctx: AuthenticatedContext,
    input: {
      recipient_id: string;
      message_type: ChatMessageType;
      content: string;
      file_name?: string;
      mime_type?: string;
      file_data_base64?: string;
      duration_sec?: number | null;
    },
    isRecipientOnline: boolean
  ): Promise<ChatMessage> {
    this.requirePerm(ctx, 'chat:use');
    if (input.recipient_id === ctx.userId) {
      throw new DomainError(400, 'CANNOT_CHAT_SELF', 'Tidak dapat mengirim pesan ke akun sendiri');
    }
    const recipient = this.users.get(input.recipient_id);
    if (!recipient || !recipient.is_active) {
      throw new DomainError(404, 'RECIPIENT_NOT_FOUND', 'Pengguna tujuan tidak ditemukan atau nonaktif');
    }

    let attachment: ChatAttachment | null = null;
    if (input.file_data_base64) {
      const cleanedBase64 = input.file_data_base64.includes(',')
        ? input.file_data_base64.split(',')[1]
        : input.file_data_base64;
      const buffer = Buffer.from(cleanedBase64, 'base64');
      if (buffer.length === 0) {
        throw new DomainError(400, 'EMPTY_FILE', 'File lampiran kosong');
      }
      if (buffer.length > 10 * 1024 * 1024) {
        throw new DomainError(400, 'FILE_TOO_LARGE', 'Ukuran file melebihi batas 10 MB');
      }

      const fileId = crypto.randomUUID();
      const safeName = (input.file_name || 'lampiran').replace(/[^\w.\-\s()]/g, '_').slice(0, 140);
      const mimeType = input.mime_type || 'application/octet-stream';
      const stored: StoredChatFile = {
        id: fileId,
        file_name: safeName,
        mime_type: mimeType,
        size_bytes: buffer.length,
        buffer,
        uploaded_by: ctx.userId,
        created_at: new Date().toISOString(),
      };
      this.chatFiles.set(fileId, stored);

      if (this.uploadsDir) {
        try {
          fs.writeFileSync(path.join(this.uploadsDir, fileId), buffer);
        } catch {
          // keep in memory if disk write fails
        }
      }

      attachment = {
        id: fileId,
        file_name: safeName,
        mime_type: mimeType,
        size_bytes: buffer.length,
        url: `/api/chat/files/${fileId}`,
        duration_sec: input.duration_sec ?? null,
      };
    }

    const trimmedContent = (input.content || '').trim();
    if (!trimmedContent && !attachment) {
      throw new DomainError(400, 'EMPTY_MESSAGE', 'Pesan teks atau lampiran wajib diisi');
    }

    const now = new Date().toISOString();
    const sender = this.users.get(ctx.userId);
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      sender_id: ctx.userId,
      sender_name: sender?.full_name ?? ctx.fullName,
      sender_avatar: sender?.avatar_url ?? null,
      recipient_id: input.recipient_id,
      message_type: attachment
        ? input.message_type === 'text'
          ? attachment.mime_type.startsWith('image/')
            ? 'image'
            : attachment.mime_type.startsWith('audio/')
              ? 'voice'
              : 'file'
          : input.message_type
        : 'text',
      content: trimmedContent,
      attachment,
      status: isRecipientOnline ? 'delivered' : 'sent',
      reactions: [],
      created_at: now,
      delivered_at: isRecipientOnline ? now : null,
      read_at: null,
    };

    this.chatMessages.push(msg);
    return this.enrichChatMessage(msg);
  }

  markMessagesDeliveredForUser(userId: string): Array<{ senderId: string; messageIds: string[]; timestamp: string }> {
    const now = new Date().toISOString();
    const grouped = new Map<string, string[]>();
    for (const m of this.chatMessages) {
      if (m.recipient_id === userId && m.status === 'sent') {
        m.status = 'delivered';
        m.delivered_at = now;
        const arr = grouped.get(m.sender_id) ?? [];
        arr.push(m.id);
        grouped.set(m.sender_id, arr);
      }
    }
    return Array.from(grouped.entries()).map(([senderId, messageIds]) => ({
      senderId,
      messageIds,
      timestamp: now,
    }));
  }

  markConversationRead(
    ctx: AuthenticatedContext,
    peerUserId: string
  ): { senderId: string; messageIds: string[]; timestamp: string } {
    this.requirePerm(ctx, 'chat:use');
    const now = new Date().toISOString();
    const messageIds: string[] = [];
    for (const m of this.chatMessages) {
      if (m.sender_id === peerUserId && m.recipient_id === ctx.userId && m.status !== 'read') {
        m.status = 'read';
        if (!m.delivered_at) m.delivered_at = now;
        m.read_at = now;
        messageIds.push(m.id);
      }
    }
    return { senderId: peerUserId, messageIds, timestamp: now };
  }

  toggleChatReaction(ctx: AuthenticatedContext, messageId: string, emoji: string): ChatMessage {
    this.requirePerm(ctx, 'chat:use');
    const msg = this.chatMessages.find((m) => m.id === messageId);
    if (!msg) throw new DomainError(404, 'MESSAGE_NOT_FOUND', 'Pesan tidak ditemukan');
    if (msg.sender_id !== ctx.userId && msg.recipient_id !== ctx.userId) {
      throw new DomainError(403, 'FORBIDDEN', 'Tidak dapat memberi reaksi pada percakapan orang lain');
    }
    const existingIdx = msg.reactions.findIndex(
      (r) => r.user_id === ctx.userId && r.emoji === emoji
    );
    if (existingIdx >= 0) {
      msg.reactions.splice(existingIdx, 1);
    } else {
      // One reaction per user per message (like WhatsApp)
      msg.reactions = msg.reactions.filter((r) => r.user_id !== ctx.userId);
      msg.reactions.push({
        emoji,
        user_id: ctx.userId,
        user_name: ctx.fullName,
      });
    }
    return this.enrichChatMessage(msg);
  }

  getChatFile(fileId: string): StoredChatFile | null {
    const file = this.chatFiles.get(fileId);
    if (!file) return null;
    return file;
  }

  private enrichChatMessage(m: ChatMessage): ChatMessage {
    const sender = this.users.get(m.sender_id);
    return {
      ...m,
      sender_name: sender?.full_name ?? m.sender_name,
      sender_avatar: sender?.avatar_url ?? m.sender_avatar,
      reactions: [...m.reactions],
    };
  }

  recordExportAudit(ctx: AuthenticatedContext, reportType: string, dateFrom: string, dateTo: string): void {
    this.appendAudit(
      ctx,
      'export_csv_report',
      'reports',
      reportType,
      null,
      { report_type: reportType, date_from: dateFrom, date_to: dateTo },
      null
    );
  }

  // =========================================================================
  // INTERNAL HELPERS
  // =========================================================================
  private requirePerm(ctx: AuthenticatedContext, action: Parameters<typeof hasPermission>[1]): void {
    if (!hasPermission(ctx.roles, action)) {
      throw new DomainError(403, 'FORBIDDEN', 'Anda tidak memiliki izin untuk melakukan operasi ini');
    }
  }

  private getAllocatedForOrderItem(orderItemId: string): number {
    const fromProd = Array.from(this.allocations.values())
      .filter((a) => {
        if (a.order_item_id !== orderItemId) return false;
        const bi = this.batchItems.get(a.batch_item_id);
        const batch = bi ? this.batches.get(bi.batch_id) : undefined;
        return batch?.status === 'posted';
      })
      .reduce((s, a) => s + a.qty, 0);
    const fromStock = Array.from(this.stockAllocations.values())
      .filter((a) => a.order_item_id === orderItemId)
      .reduce((s, a) => s + a.qty, 0);
    return roundQty(fromProd + fromStock);
  }

  private getShippedForOrderItem(orderItemId: string): number {
    return roundQty(
      Array.from(this.shipmentItems.values())
        .filter((si) => {
          if (si.order_item_id !== orderItemId) return false;
          const sh = this.shipments.get(si.shipment_id);
          return sh?.status === 'dispatched' || sh?.status === 'delivered';
        })
        .reduce((s, si) => s + si.qty, 0)
    );
  }

  private checkIdempotency<T>(userId: string, key?: string): T | null {
    if (!key) return null;
    const entry = this.idempotency.get(`${userId}:${key}`);
    if (entry && entry.expires_at > Date.now()) {
      return entry.response as T;
    }
    return null;
  }

  private saveIdempotency(userId: string, key: string | undefined, operation: string, response: unknown): void {
    if (!key) return;
    this.idempotency.set(`${userId}:${key}`, {
      operation,
      response,
      expires_at: Date.now() + 24 * 60 * 60 * 1000,
    });
  }

  private appendMovement(
    input: Omit<InventoryMovement, 'id' | 'created_at'>
  ): InventoryMovement {
    // Enforce UNIQUE (source_table, source_id, product_id, movement_type)
    const dup = this.movements.find(
      (m) =>
        m.source_table === input.source_table &&
        m.source_id === input.source_id &&
        m.product_id === input.product_id &&
        m.movement_type === input.movement_type
    );
    if (dup) {
      throw new DomainError(
        409,
        'DUPLICATE_MOVEMENT',
        'Movement ledger untuk sumber transaksi ini sudah tercatat'
      );
    }
    const mov: InventoryMovement = {
      ...input,
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
    };
    this.movements.push(Object.freeze(mov));
    return mov;
  }

  private appendAudit(
    ctx: AuthenticatedContext,
    action: string,
    entityTable: string,
    entityId: string,
    beforeData: Record<string, unknown> | null,
    afterData: Record<string, unknown> | null,
    reason: string | null
  ): void {
    const entry: AuditLog = {
      id: this.auditSeq++,
      actor_user_id: ctx.userId,
      actor_role_snapshot: ctx.roles.join(','),
      action,
      entity_table: entityTable,
      entity_id: entityId,
      request_id: ctx.requestId,
      before_data: beforeData,
      after_data: afterData,
      reason,
      ip_hash: ctx.ipHash,
      user_agent_summary: ctx.userAgent,
      created_at: new Date().toISOString(),
    };
    this.auditLogs.push(Object.freeze(entry));
  }

  private paginate<T>(items: T[], pageRaw?: number, pageSizeRaw?: number): PaginatedResponse<T> {
    const pageSize = Math.min(Math.max(Number(pageSizeRaw) || 20, 1), 100);
    const total = items.length;
    const totalPages = Math.max(Math.ceil(total / pageSize), 1);
    const page = Math.min(Math.max(Number(pageRaw) || 1, 1), totalPages);
    const start = (page - 1) * pageSize;
    return {
      data: items.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  private toPublicUser(u: InternalUser, isOnline?: boolean, lastSeen?: string | null): UserProfile {
    const outlet = u.outlet_id ? this.outlets.get(u.outlet_id) : undefined;
    return {
      user_id: u.user_id,
      email: u.email,
      full_name: u.full_name,
      phone: u.phone,
      department: u.department,
      bio: u.bio,
      avatar_url: u.avatar_url,
      outlet_id: u.outlet_id ?? null,
      outlet_code: outlet?.code ?? null,
      outlet_name: outlet?.name ?? null,
      is_active: u.is_active,
      approval_status: u.approval_status ?? 'approved',
      requested_role: u.requested_role ?? null,
      rejection_reason: u.rejection_reason ?? null,
      roles: [...u.roles],
      mfa_enabled: u.mfa_enabled,
      is_online: isOnline ?? false,
      last_seen_at: lastSeen ?? u.last_seen_at,
      created_at: u.created_at,
      updated_at: u.updated_at,
    };
  }

  // =========================================================================
  // COURIER / PENGIRIM MASTER LIST (Dropdown Surat Jalan, diatur di Pengaturan)
  // =========================================================================
  listCouriers(_ctx: AuthenticatedContext, includeInactive = false): CourierSender[] {
    return Array.from(this.couriers.values())
      .filter((c) => includeInactive || c.is_active)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  createCourier(
    ctx: AuthenticatedContext,
    input: { name: string; phone?: string | null; vehicle?: string | null; notes?: string | null }
  ): CourierSender {
    this.requirePerm(ctx, 'settings:manage');
    const cleanName = input.name.trim();
    const dup = Array.from(this.couriers.values()).find(
      (c) => c.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (dup) {
      throw new DomainError(409, 'COURIER_EXISTS', `Nama pengirim "${cleanName}" sudah terdaftar.`);
    }
    const now = new Date().toISOString();
    const courier: CourierSender = {
      id: crypto.randomUUID(),
      name: cleanName,
      phone: input.phone?.trim() || null,
      vehicle: input.vehicle?.trim() || null,
      notes: input.notes?.trim() || null,
      is_active: true,
      created_at: now,
      updated_at: now,
    };
    this.couriers.set(courier.id, courier);
    this.appendAudit(ctx, 'create_courier', 'couriers', courier.id, null, { name: courier.name }, null);
    return courier;
  }

  updateCourier(
    ctx: AuthenticatedContext,
    id: string,
    input: {
      name?: string;
      phone?: string | null;
      vehicle?: string | null;
      notes?: string | null;
      is_active?: boolean;
    }
  ): CourierSender {
    this.requirePerm(ctx, 'settings:manage');
    const existing = this.couriers.get(id);
    if (!existing) {
      throw new DomainError(404, 'COURIER_NOT_FOUND', 'Data pengirim tidak ditemukan.');
    }
    const before = { ...existing };
    if (input.name !== undefined) existing.name = input.name.trim();
    if (input.phone !== undefined) existing.phone = input.phone?.trim() || null;
    if (input.vehicle !== undefined) existing.vehicle = input.vehicle?.trim() || null;
    if (input.notes !== undefined) existing.notes = input.notes?.trim() || null;
    if (input.is_active !== undefined) existing.is_active = input.is_active;
    existing.updated_at = new Date().toISOString();
    this.appendAudit(ctx, 'update_courier', 'couriers', id, before, { ...existing }, null);
    return { ...existing };
  }

  deleteCourier(ctx: AuthenticatedContext, id: string): { deleted: boolean; name: string } {
    this.requirePerm(ctx, 'settings:manage');
    const existing = this.couriers.get(id);
    if (!existing) {
      throw new DomainError(404, 'COURIER_NOT_FOUND', 'Data pengirim tidak ditemukan.');
    }
    this.couriers.delete(id);
    this.appendAudit(ctx, 'delete_courier', 'couriers', id, { name: existing.name }, null, null);
    return { deleted: true, name: existing.name };
  }

  // =========================================================================
  // RAW MATERIALS, MOVING AVERAGE COST (IDR), RECIPES (BOM) & COST REPORTS
  // =========================================================================
  private recalculateRawMaterialFifo(matId: string): void {
    const mat = this.rawMaterials.get(matId);
    if (!mat) return;

    type ReplayEvent =
      | { kind: 'purchase'; date: string; createdAt: string; order: number; ref: RawMaterialPurchase }
      | { kind: 'usage'; date: string; createdAt: string; order: number; ref: RawMaterialUsage };

    const events: ReplayEvent[] = [];
    for (const p of this.rawMaterialPurchases) {
      if (p.raw_material_id === matId) {
        events.push({ kind: 'purchase', date: p.purchase_date, createdAt: p.created_at, order: 0, ref: p });
      }
    }
    for (const u of this.rawMaterialUsages) {
      if (u.raw_material_id === matId) {
        events.push({ kind: 'usage', date: u.usage_date, createdAt: u.created_at, order: 1, ref: u });
      }
    }

    // Chronological FIFO order: date ASC, purchases before usages on exact same date if timestamp equal
    events.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.order - b.order
    );

    const lots: Array<{
      purchase_id: string;
      purchase_no: string;
      purchase_date: string;
      supplier_name: string | null;
      unit_cost_idr: number;
      initial_qty: number;
      remaining_qty: number;
      purchaseRef?: RawMaterialPurchase;
    }> = [];

    let deficitQty = 0;
    let lastKnownUnitCost = mat.avg_unit_cost > 0 ? mat.avg_unit_cost : 0;

    for (const ev of events) {
      if (ev.kind === 'purchase') {
        const p = ev.ref;
        const unitCost = p.qty > 0 ? Math.round((p.total_cost_idr / p.qty) * 100) / 100 : 0;
        p.unit_cost_idr = unitCost;
        lastKnownUnitCost = unitCost;

        let netQty = roundQty(p.qty);
        if (deficitQty > 0) {
          const cover = Math.min(deficitQty, netQty);
          deficitQty = roundQty(deficitQty - cover);
          netQty = roundQty(netQty - cover);
        }

        lots.push({
          purchase_id: p.id,
          purchase_no: p.purchase_no,
          purchase_date: p.purchase_date,
          supplier_name: p.supplier_name,
          unit_cost_idr: unitCost,
          initial_qty: roundQty(p.qty),
          remaining_qty: netQty,
          purchaseRef: p,
        });

        const curOpenQty = lots.reduce((s, l) => s + l.remaining_qty, 0);
        const curOpenVal = lots.reduce((s, l) => s + l.remaining_qty * l.unit_cost_idr, 0);
        p.avg_cost_after_idr =
          curOpenQty > 0 ? Math.round((curOpenVal / curOpenQty) * 100) / 100 : unitCost;
      } else {
        const u = ev.ref;
        if (u.qty_used < 0) {
          // Inflow (adjustment_in or so_surplus)
          const inQty = roundQty(-u.qty_used);
          const firstOpen = lots.find((l) => l.remaining_qty > 0);
          const refCost = firstOpen?.unit_cost_idr ?? lastKnownUnitCost;
          let netQty = inQty;
          if (deficitQty > 0) {
            const cover = Math.min(deficitQty, netQty);
            deficitQty = roundQty(deficitQty - cover);
            netQty = roundQty(netQty - cover);
          }
          if (netQty > 0) {
            lots.push({
              purchase_id: u.id,
              purchase_no: u.usage_type === 'so_surplus' ? 'SO-SURPLUS' : 'ADJ-IN',
              purchase_date: u.usage_date,
              supplier_name: u.usage_type === 'so_surplus' ? 'Surplus Stock Opname' : 'Koreksi Masuk',
              unit_cost_idr: refCost,
              initial_qty: inQty,
              remaining_qty: netQty,
            });
          }
          const inVal = Math.round(inQty * refCost);
          u.unit_cost_idr = refCost;
          if (u.usage_type === 'so_surplus') {
            u.total_cost_idr = 0;
            u.reject_cost_idr = 0;
            u.so_variance_idr = inVal;
          } else {
            u.total_cost_idr = -inVal;
            u.reject_cost_idr = 0;
            u.so_variance_idr = 0;
          }
          u.fifo_breakdown = `+${inQty.toLocaleString('id-ID')} ${u.unit} @ ${formatIdr(refCost)}`;
        } else if (u.qty_used > 0) {
          // Outflow: consume OLDEST FIFO lots first!
          let need = roundQty(u.qty_used);
          let costSum = 0;
          const parts: string[] = [];

          for (const lot of lots) {
            if (need <= 0) break;
            if (lot.remaining_qty <= 0) continue;
            const take = roundQty(Math.min(lot.remaining_qty, need));
            lot.remaining_qty = roundQty(lot.remaining_qty - take);
            need = roundQty(need - take);
            costSum += take * lot.unit_cost_idr;
            parts.push(`${take.toLocaleString('id-ID')} ${u.unit} @ ${formatIdr(lot.unit_cost_idr)}`);
          }

          if (need > 0) {
            deficitQty = roundQty(deficitQty + need);
            costSum += need * lastKnownUnitCost;
            parts.push(`${need.toLocaleString('id-ID')} ${u.unit} @ ${formatIdr(lastKnownUnitCost)} (minus)`);
          }

          const totalCost = Math.round(costSum);
          const effUnit = u.qty_used > 0 ? Math.round((costSum / u.qty_used) * 100) / 100 : lastKnownUnitCost;
          u.unit_cost_idr = effUnit;
          u.fifo_breakdown = parts.join(' + ');

          if (u.usage_type === 'so_loss') {
            u.total_cost_idr = 0;
            u.reject_cost_idr = 0;
            u.so_variance_idr = -totalCost;
          } else if (u.usage_type === 'waste') {
            u.total_cost_idr = totalCost;
            u.reject_cost_idr = totalCost;
            u.so_variance_idr = 0;
          } else {
            const shareTotal = u.good_qty_share + u.reject_qty_share;
            const rejectRatio = shareTotal > 0 ? u.reject_qty_share / shareTotal : 0;
            u.total_cost_idr = totalCost;
            u.reject_cost_idr = Math.round(totalCost * rejectRatio);
            u.so_variance_idr = 0;
          }
        }
      }
    }

    // Sync purchase remaining_qty snapshots & build active open FIFO lots
    for (const lot of lots) {
      if (lot.purchaseRef) {
        lot.purchaseRef.remaining_qty = roundQty(lot.remaining_qty);
      }
    }

    const openLots: RawMaterialFifoLot[] = lots
      .filter((l) => l.remaining_qty > 0)
      .map((l) => ({
        purchase_id: l.purchase_id,
        purchase_no: l.purchase_no,
        purchase_date: l.purchase_date,
        supplier_name: l.supplier_name,
        unit_cost_idr: l.unit_cost_idr,
        initial_qty: l.initial_qty,
        remaining_qty: roundQty(l.remaining_qty),
        remaining_value_idr: Math.round(l.remaining_qty * l.unit_cost_idr),
      }));

    const openQty = roundQty(openLots.reduce((s, l) => s + l.remaining_qty, 0));
    const currentStock = roundQty(openQty - deficitQty);
    const openValue = openLots.reduce((s, l) => s + l.remaining_value_idr, 0);
    const stockValue = openValue - Math.round(deficitQty * lastKnownUnitCost);
    const nextFifoCost = openLots[0]?.unit_cost_idr ?? lastKnownUnitCost;
    const effAvg =
      currentStock > 0 ? Math.round((stockValue / currentStock) * 100) / 100 : lastKnownUnitCost;

    mat.current_stock = currentStock;
    mat.avg_unit_cost = effAvg;
    this.rawMaterialFifoLots.set(matId, openLots);
    this.rawMaterialStockValue.set(matId, stockValue);
    this.rawMaterialFifoNextCost.set(matId, nextFifoCost);
  }

  private buildRawMaterial(m: {
    id: string;
    code: string;
    name: string;
    category: string;
    unit: RawMaterialUnit;
    current_stock: number;
    minimum_stock: number;
    avg_unit_cost: number;
    is_active: boolean;
    created_by: string;
    updated_by?: string | null;
    created_at: string;
    updated_at: string;
  }): RawMaterial {
    const creator = this.users.get(m.created_by);
    const updater = m.updated_by ? this.users.get(m.updated_by) : undefined;
    const lots = this.rawMaterialFifoLots.get(m.id) ?? [];
    const stockVal = this.rawMaterialStockValue.has(m.id)
      ? this.rawMaterialStockValue.get(m.id)!
      : Math.round(m.current_stock * m.avg_unit_cost);
    const nextCost = this.rawMaterialFifoNextCost.get(m.id) ?? m.avg_unit_cost;
    return {
      id: m.id,
      code: m.code,
      name: m.name,
      category: m.category,
      unit: m.unit,
      current_stock: roundQty(m.current_stock),
      minimum_stock: roundQty(m.minimum_stock),
      avg_unit_cost: Math.round(m.avg_unit_cost * 100) / 100,
      fifo_next_unit_cost: Math.round(nextCost * 100) / 100,
      stock_value_idr: stockVal,
      fifo_lots: lots,
      status: computeRawMaterialStatus(m.current_stock, m.minimum_stock),
      is_active: m.is_active,
      created_by_name: creator?.full_name ?? 'Sistem',
      updated_by_name: updater?.full_name ?? null,
      created_at: m.created_at,
      updated_at: m.updated_at,
    };
  }

  private applyProductionMaterialConsumption(
    ctx: AuthenticatedContext,
    batch: InternalBatch,
    batchItems: ProductionBatchItem[],
    overrides?: Array<{ raw_material_id: string; qty_used: number; notes?: string | null }>
  ): string[] {
    const warnings: string[] = [];
    const overrideMap = new Map<string, { qty_used: number; notes?: string | null }>();
    for (const ov of overrides ?? []) {
      overrideMap.set(ov.raw_material_id, { qty_used: roundQty(ov.qty_used), notes: ov.notes });
    }

    // Aggregate recipe consumption per raw_material_id across all products in the batch
    const agg = new Map<
      string,
      {
        qty_expected: number;
        good_qty_share: number;
        reject_qty_share: number;
        product_ids: Set<string>;
        product_names: Set<string>;
      }
    >();

    for (const bi of batchItems) {
      const totalOutput = roundQty(bi.good_qty + bi.reject_qty);
      if (totalOutput <= 0) continue;
      const recipe = this.productRecipes.get(bi.product_id) ?? [];
      const prod = this.products.get(bi.product_id);
      for (const r of recipe) {
        const expected = roundQty(totalOutput * r.qty_per_unit);
        const goodShare = roundQty(bi.good_qty * r.qty_per_unit);
        const rejShare = roundQty(bi.reject_qty * r.qty_per_unit);
        const cur = agg.get(r.raw_material_id) ?? {
          qty_expected: 0,
          good_qty_share: 0,
          reject_qty_share: 0,
          product_ids: new Set<string>(),
          product_names: new Set<string>(),
        };
        cur.qty_expected = roundQty(cur.qty_expected + expected);
        cur.good_qty_share = roundQty(cur.good_qty_share + goodShare);
        cur.reject_qty_share = roundQty(cur.reject_qty_share + rejShare);
        cur.product_ids.add(bi.product_id);
        cur.product_names.add(prod?.name ?? 'Produk');
        agg.set(r.raw_material_id, cur);
      }
    }

    // Also include any manual override material not originally in the recipe
    for (const [matId, ov] of overrideMap.entries()) {
      if (!agg.has(matId) && ov.qty_used > 0) {
        agg.set(matId, {
          qty_expected: ov.qty_used,
          good_qty_share: ov.qty_used,
          reject_qty_share: 0,
          product_ids: new Set<string>(batchItems.map((b) => b.product_id)),
          product_names: new Set<string>(batchItems.map((b) => this.products.get(b.product_id)?.name ?? 'Produk')),
        });
      }
    }

    const now = new Date().toISOString();
    const creatorName = this.users.get(ctx.userId)?.full_name ?? ctx.fullName;

    for (const [matId, info] of agg.entries()) {
      const mat = this.rawMaterials.get(matId);
      if (!mat) continue;

      const ov = overrideMap.get(matId);
      const actualQty = ov !== undefined ? roundQty(ov.qty_used) : info.qty_expected;
      if (actualQty <= 0) continue;

      const totalShare = info.good_qty_share + info.reject_qty_share;
      const rejectRatio = totalShare > 0 ? info.reject_qty_share / totalShare : 0;
      const rejectQtyActual = roundQty(actualQty * rejectRatio);
      const goodQtyActual = roundQty(actualQty - rejectQtyActual);

      const unitCost = mat.avg_unit_cost;
      const totalCostIdr = Math.round(actualQty * unitCost);
      const rejectCostIdr = Math.round(totalCostIdr * rejectRatio);

      // Deduct stock via deterministic FIFO replay (allows going negative with warning so kitchen never blocks)
      const isAdjusted = ov !== undefined && Math.abs(ov.qty_used - info.qty_expected) > 0.001;
      const prodNames = Array.from(info.product_names).join(', ');
      const firstProdId = Array.from(info.product_ids)[0] ?? null;

      this.rawMaterialUsages.push({
        id: crypto.randomUUID(),
        usage_date: batch.production_date,
        usage_type: isAdjusted ? 'production_adjusted' : 'production_auto',
        production_batch_id: batch.id,
        batch_no: batch.batch_no,
        product_id: firstProdId,
        product_name: prodNames || null,
        raw_material_id: mat.id,
        raw_material_code: mat.code,
        raw_material_name: mat.name,
        unit: mat.unit,
        qty_used: actualQty,
        good_qty_share: goodQtyActual,
        reject_qty_share: rejectQtyActual,
        unit_cost_idr: unitCost,
        total_cost_idr: totalCostIdr,
        reject_cost_idr: rejectCostIdr,
        so_variance_idr: 0,
        notes:
          ov?.notes?.trim() ||
          (isAdjusted
            ? `Realisasi dapur disesuaikan (resep: ${info.qty_expected} ${mat.unit})`
            : `Otomatis ditarik FIFO dari resep ${batch.batch_no}`),
        created_by: ctx.userId,
        created_by_name: creatorName,
        created_at: now,
      });

      this.recalculateRawMaterialFifo(mat.id);
      mat.updated_at = now;

      const nextStatus = computeRawMaterialStatus(mat.current_stock, mat.minimum_stock);
      if (nextStatus === 'MINUS') {
        warnings.push(
          `Stok bahan baku ${mat.name} menjadi MINUS (${mat.current_stock} ${mat.unit}). Segera catat pembelian / opname.`
        );
      } else if (nextStatus === 'HABIS' || nextStatus === 'MENIPIS') {
        warnings.push(
          `Stok bahan baku ${mat.name} ${nextStatus} (sisa ${mat.current_stock} ${mat.unit}, batas aman ${mat.minimum_stock} ${mat.unit}).`
        );
      }
    }

    return warnings;
  }

  private reverseProductionMaterialConsumption(batchId: string): void {
    const keep: RawMaterialUsage[] = [];
    const affectedMats = new Set<string>();
    const now = new Date().toISOString();
    for (const u of this.rawMaterialUsages) {
      if (u.production_batch_id === batchId) {
        affectedMats.add(u.raw_material_id);
      } else {
        keep.push(u);
      }
    }
    this.rawMaterialUsages = keep;
    for (const matId of affectedMats) {
      this.recalculateRawMaterialFifo(matId);
      const mat = this.rawMaterials.get(matId);
      if (mat) mat.updated_at = now;
    }
  }

  listRawMaterials(
    _ctx: AuthenticatedContext,
    params?: { search?: string; category?: string; status?: string; includeInactive?: boolean }
  ): {
    data: RawMaterial[];
    categories: string[];
    kpis: {
      total_materials: number;
      total_stock_value_idr: number;
      low_count: number;
      minus_or_empty_count: number;
    };
  } {
    const allBuilt = Array.from(this.rawMaterials.values())
      .filter((m) => params?.includeInactive || m.is_active)
      .map((m) => this.buildRawMaterial(m))
      .sort((a, b) => a.code.localeCompare(b.code));

    const categories = Array.from(
      new Set([
        ...(this.settings.raw_material_categories ?? []),
        ...allBuilt.map((m) => m.category),
      ])
    ).sort();

    let filtered = allBuilt;
    if (params?.search?.trim()) {
      const q = params.search.trim().toLowerCase();
      filtered = filtered.filter(
        (m) =>
          m.code.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          m.category.toLowerCase().includes(q)
      );
    }
    if (params?.category?.trim()) {
      filtered = filtered.filter((m) => m.category === params.category);
    }
    if (params?.status?.trim()) {
      filtered = filtered.filter((m) => m.status === params.status);
    }

    return {
      data: filtered,
      categories,
      kpis: {
        total_materials: allBuilt.length,
        total_stock_value_idr: allBuilt.reduce((s, m) => s + Math.max(0, m.stock_value_idr), 0),
        low_count: allBuilt.filter((m) => m.status === 'MENIPIS').length,
        minus_or_empty_count: allBuilt.filter((m) => m.status === 'HABIS' || m.status === 'MINUS').length,
      },
    };
  }

  createRawMaterial(
    ctx: AuthenticatedContext,
    input: {
      code: string;
      name: string;
      category: string;
      unit: RawMaterialUnit;
      minimum_stock: number;
      opening_stock?: number;
      opening_total_cost_idr?: number;
    }
  ): RawMaterial {
    if (!hasPermission(ctx.roles, 'products:write') && !hasPermission(ctx.roles, 'inventory:adjust')) {
      throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin menambah master bahan baku.');
    }
    const cleanCode = input.code.trim().toUpperCase();
    const dupCode = Array.from(this.rawMaterials.values()).find((m) => m.code.toUpperCase() === cleanCode);
    if (dupCode) {
      throw new DomainError(409, 'RAW_MATERIAL_CODE_EXISTS', `Kode bahan baku ${cleanCode} sudah digunakan.`);
    }
    const cleanName = input.name.trim().replace(/\s+/g, ' ');
    const normName = cleanName.toLowerCase();
    const dupName = Array.from(this.rawMaterials.values()).find(
      (m) => m.name.trim().replace(/\s+/g, ' ').toLowerCase() === normName
    );
    if (dupName) {
      throw new DomainError(
        409,
        'DUPLICATE_RAW_MATERIAL_NAME',
        `Nama bahan baku "${cleanName}" sudah terdaftar (${dupName.code})! Tidak boleh ada nama bahan baku ganda.`
      );
    }

    const now = new Date().toISOString();
    const openQty = roundQty(input.opening_stock ?? 0);
    const openCost = Math.max(0, Math.round(input.opening_total_cost_idr ?? 0));
    const avgCost = openQty > 0 && openCost > 0 ? Math.round((openCost / openQty) * 100) / 100 : 0;

    const id = crypto.randomUUID();
    const mat = {
      id,
      code: cleanCode,
      name: input.name.trim(),
      category: input.category.trim(),
      unit: input.unit,
      current_stock: openQty,
      minimum_stock: roundQty(input.minimum_stock),
      avg_unit_cost: avgCost,
      is_active: true,
      created_by: ctx.userId,
      updated_by: null,
      created_at: now,
      updated_at: now,
    };
    this.rawMaterials.set(id, mat);

    if (openQty > 0 && openCost > 0) {
      const today = getJakartaDateParts().isoDate;
      const seq = (this.counters.get(`BBL:${today}`) ?? 0) + 1;
      this.counters.set(`BBL:${today}`, seq);
      this.rawMaterialPurchases.push({
        id: crypto.randomUUID(),
        purchase_no: `BBL/${today.replace(/-/g, '')}/${String(seq).padStart(3, '0')}`,
        raw_material_id: id,
        raw_material_code: mat.code,
        raw_material_name: mat.name,
        unit: mat.unit,
        purchase_date: today,
        supplier_name: 'Saldo Awal Bahan Baku',
        qty: openQty,
        remaining_qty: openQty,
        total_cost_idr: openCost,
        unit_cost_idr: avgCost,
        avg_cost_after_idr: avgCost,
        notes: 'Stok & valuasi awal saat pendaftaran bahan baku',
        pic_name: ctx.fullName,
        created_by: ctx.userId,
        created_by_name: ctx.fullName,
        created_at: now,
      });
    }
    this.recalculateRawMaterialFifo(id);

    this.appendAudit(ctx, 'create_raw_material', 'raw_materials', id, null, { code: cleanCode, name: mat.name }, null);
    return this.buildRawMaterial(mat);
  }

  updateRawMaterial(
    ctx: AuthenticatedContext,
    id: string,
    input: {
      name?: string;
      category?: string;
      unit?: RawMaterialUnit;
      minimum_stock?: number;
      is_active?: boolean;
    }
  ): RawMaterial {
    if (!hasPermission(ctx.roles, 'products:write') && !hasPermission(ctx.roles, 'inventory:adjust')) {
      throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin mengubah master bahan baku.');
    }
    const mat = this.rawMaterials.get(id);
    if (!mat) throw new DomainError(404, 'RAW_MATERIAL_NOT_FOUND', 'Bahan baku tidak ditemukan.');
    const before = { name: mat.name, category: mat.category, minimum_stock: mat.minimum_stock, is_active: mat.is_active };
    if (input.name !== undefined) {
      const cleanName = input.name.trim().replace(/\s+/g, ' ');
      const normName = cleanName.toLowerCase();
      const dupName = Array.from(this.rawMaterials.values()).find(
        (m) => m.id !== id && m.name.trim().replace(/\s+/g, ' ').toLowerCase() === normName
      );
      if (dupName) {
        throw new DomainError(
          409,
          'DUPLICATE_RAW_MATERIAL_NAME',
          `Nama bahan baku "${cleanName}" sudah terdaftar (${dupName.code})! Tidak boleh ada nama bahan baku ganda.`
        );
      }
      mat.name = cleanName;
    }
    if (input.category !== undefined) mat.category = input.category.trim();
    if (input.unit !== undefined) mat.unit = input.unit;
    if (input.minimum_stock !== undefined) mat.minimum_stock = roundQty(input.minimum_stock);
    if (input.is_active !== undefined) mat.is_active = input.is_active;
    mat.updated_by = ctx.userId;
    mat.updated_at = new Date().toISOString();
    this.appendAudit(ctx, 'update_raw_material', 'raw_materials', id, before, { ...input }, null);
    return this.buildRawMaterial(mat);
  }

  recordRawMaterialPurchase(
    ctx: AuthenticatedContext,
    input: {
      raw_material_id: string;
      purchase_date: string;
      supplier_name?: string | null;
      qty: number;
      total_cost_idr: number;
      notes?: string | null;
    }
  ): { purchase: RawMaterialPurchase; material: RawMaterial } {
    if (!hasPermission(ctx.roles, 'inventory:adjust') && !hasPermission(ctx.roles, 'products:write')) {
      throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin mencatat pembelian bahan baku.');
    }
    const mat = this.rawMaterials.get(input.raw_material_id);
    if (!mat) throw new DomainError(404, 'RAW_MATERIAL_NOT_FOUND', 'Bahan baku tidak ditemukan.');

    const buyQty = roundQty(input.qty);
    const totalCost = Math.round(input.total_cost_idr);
    const buyUnitCost = Math.round((totalCost / buyQty) * 100) / 100;
    const oldStock = mat.current_stock;
    const oldAvg = mat.avg_unit_cost;
    const now = new Date().toISOString();

    const seq = (this.counters.get(`BBL:${input.purchase_date}`) ?? 0) + 1;
    this.counters.set(`BBL:${input.purchase_date}`, seq);
    const purchaseNo = `BBL/${input.purchase_date.replace(/-/g, '')}/${String(seq).padStart(3, '0')}`;

    const purchase: RawMaterialPurchase = {
      id: crypto.randomUUID(),
      purchase_no: purchaseNo,
      raw_material_id: mat.id,
      raw_material_code: mat.code,
      raw_material_name: mat.name,
      unit: mat.unit,
      purchase_date: input.purchase_date,
      supplier_name: input.supplier_name?.trim() || null,
      qty: buyQty,
      remaining_qty: buyQty,
      total_cost_idr: totalCost,
      unit_cost_idr: buyUnitCost,
      avg_cost_after_idr: buyUnitCost,
      notes: input.notes?.trim() || null,
      pic_name: ctx.fullName,
      created_by: ctx.userId,
      created_by_name: ctx.fullName,
      created_at: now,
    };
    this.rawMaterialPurchases.push(purchase);
    this.recalculateRawMaterialFifo(mat.id);
    mat.updated_by = ctx.userId;
    mat.updated_at = now;

    this.appendAudit(
      ctx,
      'record_raw_material_purchase',
      'raw_materials',
      mat.id,
      { stock: oldStock, avg_unit_cost: oldAvg },
      { stock: mat.current_stock, avg_unit_cost: mat.avg_unit_cost, purchase_no: purchaseNo, total_cost_idr: totalCost },
      input.notes ?? null
    );

    return { purchase, material: this.buildRawMaterial(mat) };
  }

  recordRawMaterialPurchaseBatch(
    ctx: AuthenticatedContext,
    input: {
      purchase_date: string;
      supplier_name?: string | null;
      notes?: string | null;
      items: Array<{
        raw_material_id: string;
        qty: number;
        total_cost_idr: number;
        notes?: string | null;
      }>;
    }
  ): {
    count: number;
    total_cost_idr: number;
    purchases: RawMaterialPurchase[];
    materials: RawMaterial[];
  } {
    if (!hasPermission(ctx.roles, 'products:write') && !hasPermission(ctx.roles, 'inventory:adjust')) {
      throw new DomainError(403, 'FORBIDDEN', 'Hanya Master, Supervisor, atau Admin yang dapat mencatat pembelian bahan baku.');
    }
    if (!input.items.length) {
      throw new DomainError(400, 'EMPTY_ITEMS', 'Minimal 1 bahan baku wajib diisi.');
    }

    // Validate all materials exist before mutating state (atomic validation)
    for (const item of input.items) {
      if (!this.rawMaterials.has(item.raw_material_id)) {
        throw new DomainError(404, 'RAW_MATERIAL_NOT_FOUND', 'Salah satu bahan baku tidak ditemukan.');
      }
    }

    const purchases: RawMaterialPurchase[] = [];
    const touchedIds = new Set<string>();
    let grandTotal = 0;

    for (const item of input.items) {
      const combinedNote = [input.notes?.trim(), item.notes?.trim()].filter(Boolean).join(' · ') || null;
      const res = this.recordRawMaterialPurchase(ctx, {
        raw_material_id: item.raw_material_id,
        purchase_date: input.purchase_date,
        supplier_name: input.supplier_name ?? null,
        qty: item.qty,
        total_cost_idr: item.total_cost_idr,
        notes: combinedNote,
      });
      purchases.push(res.purchase);
      touchedIds.add(item.raw_material_id);
      grandTotal += res.purchase.total_cost_idr;
    }

    const materials: RawMaterial[] = [];
    for (const id of touchedIds) {
      const m = this.rawMaterials.get(id);
      if (m) materials.push(this.buildRawMaterial(m));
    }

    return {
      count: purchases.length,
      total_cost_idr: grandTotal,
      purchases,
      materials,
    };
  }

  recordRawMaterialUsage(
    ctx: AuthenticatedContext,
    input: {
      raw_material_id: string;
      usage_date: string;
      usage_type: 'manual_out' | 'waste' | 'adjustment_in';
      qty: number;
      notes: string;
    }
  ): { usage: RawMaterialUsage; material: RawMaterial } {
    if (
      !hasPermission(ctx.roles, 'inventory:adjust') &&
      !hasPermission(ctx.roles, 'production:write')
    ) {
      throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin mencatat pemakaian/penyesuaian bahan baku.');
    }
    const mat = this.rawMaterials.get(input.raw_material_id);
    if (!mat) throw new DomainError(404, 'RAW_MATERIAL_NOT_FOUND', 'Bahan baku tidak ditemukan.');

    const qty = roundQty(input.qty);
    const isIn = input.usage_type === 'adjustment_in';
    const signedUsage = isIn ? -qty : qty;
    const now = new Date().toISOString();

    const usage: RawMaterialUsage = {
      id: crypto.randomUUID(),
      usage_date: input.usage_date,
      usage_type: input.usage_type,
      production_batch_id: null,
      batch_no: null,
      product_id: null,
      product_name: null,
      raw_material_id: mat.id,
      raw_material_code: mat.code,
      raw_material_name: mat.name,
      unit: mat.unit,
      qty_used: signedUsage,
      good_qty_share: isIn ? 0 : input.usage_type === 'waste' ? 0 : qty,
      reject_qty_share: input.usage_type === 'waste' ? qty : 0,
      unit_cost_idr: mat.avg_unit_cost,
      total_cost_idr: 0,
      reject_cost_idr: 0,
      so_variance_idr: 0,
      notes: input.notes.trim(),
      created_by: ctx.userId,
      created_by_name: ctx.fullName,
      created_at: now,
    };
    this.rawMaterialUsages.push(usage);
    this.recalculateRawMaterialFifo(mat.id);
    mat.updated_by = ctx.userId;
    mat.updated_at = now;

    this.appendAudit(
      ctx,
      'record_raw_material_usage',
      'raw_materials',
      mat.id,
      null,
      { usage_type: input.usage_type, qty, total_cost_idr: usage.total_cost_idr },
      input.notes.trim()
    );

    return { usage, material: this.buildRawMaterial(mat) };
  }

  recordRawMaterialStockOpname(
    ctx: AuthenticatedContext,
    input: {
      business_date: string;
      notes?: string | null;
      items: Array<{ raw_material_id: string; physical_qty: number }>;
    }
  ): {
    business_date: string;
    adjusted_count: number;
    matched_count: number;
    total_variance_idr: number;
    results: Array<{
      raw_material_id: string;
      code: string;
      name: string;
      unit: RawMaterialUnit;
      system_qty: number;
      physical_qty: number;
      diff_qty: number;
      variance_idr: number;
      fifo_breakdown: string | null;
    }>;
  } {
    if (
      !hasPermission(ctx.roles, 'inventory:adjust') &&
      !hasPermission(ctx.roles, 'production:write')
    ) {
      throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin melakukan Stock Opname bahan baku.');
    }

    const now = new Date().toISOString();
    const seq = (this.counters.get(`SO-BB:${input.business_date}`) ?? 0) + 1;
    this.counters.set(`SO-BB:${input.business_date}`, seq);
    const soRef = `SO-BB/${input.business_date.replace(/-/g, '')}/${String(seq).padStart(3, '0')}`;

    const results: Array<{
      raw_material_id: string;
      code: string;
      name: string;
      unit: RawMaterialUnit;
      system_qty: number;
      physical_qty: number;
      diff_qty: number;
      variance_idr: number;
      fifo_breakdown: string | null;
    }> = [];
    let adjustedCount = 0;
    let matchedCount = 0;
    let totalVarianceIdr = 0;

    for (const item of input.items) {
      const mat = this.rawMaterials.get(item.raw_material_id);
      if (!mat) {
        throw new DomainError(404, 'RAW_MATERIAL_NOT_FOUND', 'Salah satu bahan baku pada SO tidak ditemukan.');
      }
      const sysQty = roundQty(mat.current_stock);
      const physQty = roundQty(item.physical_qty);
      const diffQty = roundQty(physQty - sysQty); // negative = shrinkage/loss, positive = surplus

      if (Math.abs(diffQty) < 0.001) {
        matchedCount++;
        results.push({
          raw_material_id: mat.id,
          code: mat.code,
          name: mat.name,
          unit: mat.unit,
          system_qty: sysQty,
          physical_qty: physQty,
          diff_qty: 0,
          variance_idr: 0,
          fifo_breakdown: 'Sesuai sistem',
        });
        continue;
      }

      adjustedCount++;
      const isLoss = diffQty < 0;
      const usage: RawMaterialUsage = {
        id: crypto.randomUUID(),
        usage_date: input.business_date,
        usage_type: isLoss ? 'so_loss' : 'so_surplus',
        production_batch_id: null,
        batch_no: soRef,
        product_id: null,
        product_name: 'Stock Opname (SO)',
        raw_material_id: mat.id,
        raw_material_code: mat.code,
        raw_material_name: mat.name,
        unit: mat.unit,
        qty_used: isLoss ? roundQty(-diffQty) : roundQty(-diffQty), // positive for loss (outflow), negative for surplus (inflow)
        good_qty_share: 0,
        reject_qty_share: 0,
        unit_cost_idr: mat.avg_unit_cost,
        total_cost_idr: 0,
        reject_cost_idr: 0,
        so_variance_idr: 0,
        so_system_qty: sysQty,
        so_physical_qty: physQty,
        notes:
          input.notes?.trim() ||
          `SO ${soRef}: sistem ${sysQty} ${mat.unit} -> fisik ${physQty} ${mat.unit} (selisih ${diffQty > 0 ? '+' : ''}${diffQty} ${mat.unit})`,
        created_by: ctx.userId,
        created_by_name: ctx.fullName,
        created_at: now,
      };
      this.rawMaterialUsages.push(usage);
      this.recalculateRawMaterialFifo(mat.id);
      mat.updated_by = ctx.userId;
      mat.updated_at = now;

      const variance = usage.so_variance_idr ?? 0;
      totalVarianceIdr += variance;

      results.push({
        raw_material_id: mat.id,
        code: mat.code,
        name: mat.name,
        unit: mat.unit,
        system_qty: sysQty,
        physical_qty: physQty,
        diff_qty: diffQty,
        variance_idr: variance,
        fifo_breakdown: usage.fifo_breakdown ?? null,
      });
    }

    this.appendAudit(
      ctx,
      'raw_material_stock_opname',
      'raw_materials',
      soRef,
      null,
      {
        so_ref: soRef,
        adjusted_count: adjustedCount,
        matched_count: matchedCount,
        total_variance_idr: totalVarianceIdr,
      },
      input.notes ?? `Stock Opname Bahan Baku ${soRef}`
    );

    return {
      business_date: input.business_date,
      adjusted_count: adjustedCount,
      matched_count: matchedCount,
      total_variance_idr: totalVarianceIdr,
      results,
    };
  }

  listProductRecipes(ctx: AuthenticatedContext): ProductRecipeSummary[] {
    const showCost = this.canViewFinancialCosts(ctx.roles);
    return Array.from(this.products.values())
      .filter((p) => p.is_active)
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
      .map((p) => {
        const rawItems = this.productRecipes.get(p.id) ?? [];
        const items: ProductRecipeItem[] = rawItems.map((ri) => {
          const mat = this.rawMaterials.get(ri.raw_material_id);
          const builtMat = mat ? this.buildRawMaterial(mat) : null;
          const unitCost = showCost ? (builtMat?.fifo_next_unit_cost ?? mat?.avg_unit_cost ?? 0) : 0;
          return {
            id: ri.id,
            product_id: p.id,
            product_name: p.name,
            raw_material_id: ri.raw_material_id,
            raw_material_code: mat?.code ?? '-',
            raw_material_name: mat?.name ?? 'Bahan',
            unit: mat?.unit ?? 'gram',
            qty_per_unit: ri.qty_per_unit,
            avg_unit_cost: unitCost,
            cost_per_unit_idr: showCost ? Math.round(ri.qty_per_unit * unitCost) : 0,
            current_stock: mat ? roundQty(mat.current_stock) : 0,
          };
        });
        const hpp = showCost ? items.reduce((s, i) => s + (i.cost_per_unit_idr ?? 0), 0) : 0;
        return {
          product_id: p.id,
          sku: p.sku,
          product_name: p.name,
          category: (p.category_id ? this.categories.get(p.category_id)?.name : undefined) ?? '-',
          base_unit: p.base_unit,
          image_url: p.image_url ?? null,
          items,
          hpp_per_unit_idr: hpp,
        };
      });
  }

  saveProductRecipe(
    ctx: AuthenticatedContext,
    productId: string,
    items: Array<{ raw_material_id: string; qty_per_unit: number }>
  ): ProductRecipeSummary {
    if (!hasPermission(ctx.roles, 'products:write') && !hasPermission(ctx.roles, 'production:write')) {
      throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin mengatur resep bahan baku produk.');
    }
    const prod = this.products.get(productId);
    if (!prod) throw new DomainError(404, 'PRODUCT_NOT_FOUND', 'Produk kue tidak ditemukan.');

    for (const item of items) {
      if (!this.rawMaterials.has(item.raw_material_id)) {
        throw new DomainError(400, 'RAW_MATERIAL_NOT_FOUND', 'Salah satu bahan baku pada resep tidak ditemukan.');
      }
    }

    const saved = items.map((i) => ({
      id: crypto.randomUUID(),
      raw_material_id: i.raw_material_id,
      qty_per_unit: roundQty(i.qty_per_unit),
    }));
    this.productRecipes.set(productId, saved);

    this.appendAudit(
      ctx,
      'save_product_recipe',
      'products',
      productId,
      null,
      { product_name: prod.name, ingredient_count: saved.length },
      `Update resep / BOM bahan baku untuk ${prod.name}`
    );

    return this.listProductRecipes(ctx).find((r) => r.product_id === productId)!;
  }

  getRawMaterialReport(
    _ctx: AuthenticatedContext,
    params: {
      month?: string;
      dateFrom?: string;
      dateTo?: string;
      granularity?: RawMaterialReportGranularity;
    }
  ): RawMaterialReportResponse {
    const today = getJakartaDateParts().isoDate;
    let dateFrom = params.dateFrom || `${today.slice(0, 7)}-01`;
    let dateTo = params.dateTo || today;
    const monthParam = params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : null;

    if (monthParam) {
      const [yStr, mStr] = monthParam.split('-');
      const year = Number(yStr);
      const mon = Number(mStr);
      const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
      dateFrom = `${monthParam}-01`;
      dateTo = `${monthParam}-${String(lastDay).padStart(2, '0')}`;
    }

    const granularity: RawMaterialReportGranularity = params.granularity ?? 'daily';

    const parseIsoUtc = (iso: string): number => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      if (!m) {
        throw new DomainError(400, 'INVALID_DATE_FORMAT', 'Format tanggal harus YYYY-MM-DD.');
      }
      return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    };

    const startMs = parseIsoUtc(dateFrom);
    const endMs = parseIsoUtc(dateTo);
    if (startMs > endMs) {
      throw new DomainError(
        400,
        'INVALID_DATE_RANGE',
        'Tanggal mulai tidak boleh melebihi tanggal akhir.'
      );
    }
    const dayCount = Math.floor((endMs - startMs) / 86_400_000) + 1;
    if (granularity === 'daily' && dayCount > 31) {
      throw new DomainError(
        400,
        'RANGE_EXCEEDS_ONE_MONTH',
        'Periode matriks pemakaian harian maksimal 1 bulan (31 hari). Pilih rentang maksimal 31 hari atau gunakan tampilan Per Minggu / Per Bulan.'
      );
    }

    const purchases = this.rawMaterialPurchases
      .filter((p) => p.purchase_date >= dateFrom && p.purchase_date <= dateTo)
      .sort((a, b) => b.purchase_date.localeCompare(a.purchase_date) || b.created_at.localeCompare(a.created_at));

    const usages = this.rawMaterialUsages
      .filter((u) => u.usage_date >= dateFrom && u.usage_date <= dateTo)
      .sort((a, b) => b.usage_date.localeCompare(a.usage_date) || b.created_at.localeCompare(a.created_at));

    const allMaterials = Array.from(this.rawMaterials.values())
      .filter((m) => m.is_active)
      .map((m) => this.buildRawMaterial(m))
      .sort((a, b) => a.code.localeCompare(b.code));

    const materialsSummary: RawMaterialPeriodSummaryRow[] = allMaterials.map((m) => {
      const pList = purchases.filter((p) => p.raw_material_id === m.id);
      const uList = usages.filter((u) => u.raw_material_id === m.id);
      const operationalUsages = uList.filter((u) => u.usage_type !== 'so_loss' && u.usage_type !== 'so_surplus');
      const soUsages = uList.filter((u) => u.usage_type === 'so_loss' || u.usage_type === 'so_surplus');
      const purchasedQty = roundQty(pList.reduce((s, p) => s + p.qty, 0));
      const purchasedIdr = pList.reduce((s, p) => s + p.total_cost_idr, 0);
      const usedQty = roundQty(operationalUsages.reduce((s, u) => s + u.qty_used, 0));
      const usedIdr = operationalUsages.reduce((s, u) => s + u.total_cost_idr, 0);
      const rejectIdr = operationalUsages.reduce((s, u) => s + u.reject_cost_idr, 0);
      const soDiffQty = roundQty(soUsages.reduce((s, u) => s - u.qty_used, 0)); // negative = loss, positive = surplus
      const soVarianceIdr = soUsages.reduce((s, u) => s + (u.so_variance_idr ?? 0), 0);
      return {
        raw_material_id: m.id,
        code: m.code,
        name: m.name,
        category: m.category,
        unit: m.unit,
        avg_unit_cost: m.avg_unit_cost,
        fifo_next_unit_cost: m.fifo_next_unit_cost ?? m.avg_unit_cost,
        purchased_qty: purchasedQty,
        purchased_idr: purchasedIdr,
        used_qty: usedQty,
        used_idr: usedIdr,
        reject_idr: rejectIdr,
        so_diff_qty: soDiffQty,
        so_variance_idr: soVarianceIdr,
        remaining_stock: m.current_stock,
        remaining_value_idr: m.stock_value_idr,
        minimum_stock: m.minimum_stock,
        status: m.status,
      };
    });

    // Build timeline buckets & Cross-Tab Matrix (Bahan Baku x Tanggal/Minggu/Bulan)
    const MONTH_NAMES = [
      'Januari',
      'Februari',
      'Maret',
      'April',
      'Mei',
      'Juni',
      'Juli',
      'Agustus',
      'September',
      'Oktober',
      'November',
      'Desember',
    ];
    const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

    const bucketInfo = (
      isoDate: string
    ): { key: string; label: string; shortLabel: string; dFrom: string; dTo: string } => {
      const [y, m, d] = isoDate.split('-').map(Number);
      if (granularity === 'monthly') {
        const ym = isoDate.slice(0, 7);
        const lastD = new Date(Date.UTC(y, m, 0)).getUTCDate();
        return {
          key: ym,
          label: `${MONTH_NAMES[(m || 1) - 1]} ${y}`,
          shortLabel: `${SHORT_MONTHS[(m || 1) - 1]} ${y}`,
          dFrom: `${ym}-01`,
          dTo: `${ym}-${String(lastD).padStart(2, '0')}`,
        };
      }
      if (granularity === 'weekly') {
        const weekNum = Math.floor(((d || 1) - 1) / 7) + 1;
        const startDay = (weekNum - 1) * 7 + 1;
        const lastD = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const endDay = Math.min(startDay + 6, lastD);
        const ym = isoDate.slice(0, 7);
        return {
          key: `${ym}-W${weekNum}`,
          label: `Minggu ${weekNum} (${String(startDay).padStart(2, '0')}–${String(endDay).padStart(2, '0')} ${SHORT_MONTHS[(m || 1) - 1]} ${y})`,
          shortLabel: `Mgg ${weekNum} (${String(startDay).padStart(2, '0')}-${String(endDay).padStart(2, '0')})`,
          dFrom: `${ym}-${String(startDay).padStart(2, '0')}`,
          dTo: `${ym}-${String(endDay).padStart(2, '0')}`,
        };
      }
      return {
        key: isoDate,
        label: formatJakartaDate(isoDate),
        shortLabel: `${String(d || 1).padStart(2, '0')} ${SHORT_MONTHS[(m || 1) - 1]}`,
        dFrom: isoDate,
        dTo: isoDate,
      };
    };

    const bucketMap = new Map<
      string,
      {
        key: string;
        label: string;
        short_label: string;
        date_from: string;
        date_to: string;
        batches: Set<string>;
        purchase_idr: number;
        usage_cost_idr: number;
        reject_cost_idr: number;
        so_variance_idr: number;
        matMap: Map<
          string,
          {
            raw_material_id: string;
            raw_material_code: string;
            raw_material_name: string;
            unit: RawMaterialUnit;
            qty_used: number;
            cost_idr: number;
            reject_cost_idr: number;
          }
        >;
      }
    >();

    const getOrCreateBucket = (isoDate: string) => {
      const info = bucketInfo(isoDate);
      let b = bucketMap.get(info.key);
      if (!b) {
        b = {
          key: info.key,
          label: info.label,
          short_label: info.shortLabel,
          date_from: info.dFrom,
          date_to: info.dTo,
          batches: new Set<string>(),
          purchase_idr: 0,
          usage_cost_idr: 0,
          reject_cost_idr: 0,
          so_variance_idr: 0,
          matMap: new Map(),
        };
        bucketMap.set(info.key, b);
      }
      return b;
    };

    for (const p of purchases) {
      const b = getOrCreateBucket(p.purchase_date);
      b.purchase_idr += p.total_cost_idr;
    }

    for (const u of usages) {
      const b = getOrCreateBucket(u.usage_date);
      if (u.production_batch_id) b.batches.add(u.production_batch_id);
      if (u.usage_type === 'so_loss' || u.usage_type === 'so_surplus') {
        b.so_variance_idr += u.so_variance_idr ?? 0;
        continue;
      }
      b.usage_cost_idr += u.total_cost_idr;
      b.reject_cost_idr += u.reject_cost_idr;
      const cur = b.matMap.get(u.raw_material_id) ?? {
        raw_material_id: u.raw_material_id,
        raw_material_code: u.raw_material_code,
        raw_material_name: u.raw_material_name,
        unit: u.unit,
        qty_used: 0,
        cost_idr: 0,
        reject_cost_idr: 0,
      };
      cur.qty_used = roundQty(cur.qty_used + u.qty_used);
      cur.cost_idr += u.total_cost_idr;
      cur.reject_cost_idr += u.reject_cost_idr;
      b.matMap.set(u.raw_material_id, cur);
    }

    const timeline: RawMaterialTimelineBucket[] = Array.from(bucketMap.values())
      .sort((a, b) => b.key.localeCompare(a.key))
      .map((b) => ({
        key: b.key,
        label: b.label,
        date_from: b.date_from,
        date_to: b.date_to,
        batch_count: b.batches.size,
        purchase_idr: b.purchase_idr,
        usage_cost_idr: b.usage_cost_idr,
        reject_cost_idr: b.reject_cost_idr,
        so_variance_idr: b.so_variance_idr,
        materials: Array.from(b.matMap.values()).sort((x, y) => y.cost_idr - x.cost_idr),
      }));

    // Build full chronological Cross-Tab Matrix columns across the entire selected period
    // Daily mode: ALL consecutive calendar days 1..30/31 (max 31 days / 1 month)!
    // Weekly / Monthly mode: all sequential buckets covering dateFrom..dateTo.
    const WEEKDAYS_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
    const sameMonth = dateFrom.slice(0, 7) === dateTo.slice(0, 7);
    const matrixColumns: RawMaterialMatrixColumn[] = [];

    if (granularity === 'daily') {
      for (let i = 0; i < dayCount; i++) {
        const dt = new Date(startMs + i * 86_400_000);
        const y = dt.getUTCFullYear();
        const m = dt.getUTCMonth() + 1;
        const d = dt.getUTCDate();
        const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const hit = bucketMap.get(iso);
        matrixColumns.push({
          key: iso,
          label: formatJakartaDate(iso),
          short_label: sameMonth
            ? String(d)
            : `${String(d).padStart(2, '0')} ${SHORT_MONTHS[m - 1]}`,
          day_num: d,
          weekday_short: WEEKDAYS_ID[dt.getUTCDay()],
          has_activity: (hit?.matMap.size ?? 0) > 0,
        });
      }
    } else {
      const seenKeys = new Set<string>();
      const stepLimit = Math.min(dayCount, 400);
      for (let i = 0; i < stepLimit; i++) {
        const dt = new Date(startMs + i * 86_400_000);
        const y = dt.getUTCFullYear();
        const m = dt.getUTCMonth() + 1;
        const d = dt.getUTCDate();
        const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const info = bucketInfo(iso);
        if (!seenKeys.has(info.key)) {
          seenKeys.add(info.key);
          const hit = bucketMap.get(info.key);
          matrixColumns.push({
            key: info.key,
            label: info.label,
            short_label: info.shortLabel,
            has_activity: (hit?.matMap.size ?? 0) > 0,
          });
        }
      }
    }

    const activeColumnCount = matrixColumns.filter((c) => c.has_activity).length;

    const colTotals: Record<string, number> = {};
    for (const col of matrixColumns) {
      colTotals[col.key] = bucketMap.get(col.key)?.usage_cost_idr ?? 0;
    }

    const matrixRows: RawMaterialMatrixRow[] = materialsSummary.map((m) => {
      const cells: Record<string, RawMaterialMatrixCell> = {};
      for (const col of matrixColumns) {
        const hit = bucketMap.get(col.key)?.matMap.get(m.raw_material_id);
        if (hit && hit.qty_used !== 0) {
          cells[col.key] = { qty: hit.qty_used, cost_idr: hit.cost_idr };
        }
      }
      return {
        raw_material_id: m.raw_material_id,
        code: m.code,
        name: m.name,
        unit: m.unit,
        cells,
        total_qty: m.used_qty,
        total_cost_idr: m.used_idr,
        so_variance_idr: m.so_variance_idr,
        remaining_stock: m.remaining_stock,
        remaining_value_idr: m.remaining_value_idr,
        status: m.status,
      };
    });

    const periodUsageIdr = usages
      .filter((u) => u.usage_type !== 'so_loss' && u.usage_type !== 'so_surplus')
      .reduce((s, u) => s + u.total_cost_idr, 0);
    const periodSoVarianceIdr = usages.reduce((s, u) => s + (u.so_variance_idr ?? 0), 0);

    return {
      costing_method: 'FIFO',
      date_from: dateFrom,
      date_to: dateTo,
      month: monthParam,
      day_count: dayCount,
      active_column_count: activeColumnCount,
      granularity,
      kpis: {
        total_materials: allMaterials.length,
        low_or_minus_count: allMaterials.filter((m) => m.status !== 'AMAN').length,
        total_stock_value_idr: allMaterials.reduce((s, m) => s + Math.max(0, m.stock_value_idr), 0),
        period_purchase_idr: purchases.reduce((s, p) => s + p.total_cost_idr, 0),
        period_usage_idr: periodUsageIdr,
        period_reject_cost_idr: usages.reduce((s, u) => s + u.reject_cost_idr, 0),
        period_so_variance_idr: periodSoVarianceIdr,
      },
      materials_summary: materialsSummary,
      matrix: {
        columns: matrixColumns,
        rows: matrixRows,
        col_totals: colTotals,
      },
      timeline,
      purchases,
      usages,
    };
  }

  buildRawMaterialExportSheets(
    report: RawMaterialReportResponse,
    targetFormat: 'pdf' | 'excel' = 'pdf'
  ): ExportSheet[] {
    const granLabel =
      report.granularity === 'weekly'
        ? 'Per Minggu'
        : report.granularity === 'monthly'
          ? 'Per Bulan'
          : 'Per Tanggal (1-31)';
    const sameMonth = report.date_from.slice(0, 7) === report.date_to.slice(0, 7);
    const colHdr = (c: RawMaterialMatrixColumn) =>
      report.granularity === 'daily' && c.day_num && sameMonth ? `Tgl ${c.day_num}` : c.short_label;

    const matrixSheets: ExportSheet[] = [];

    if (targetFormat === 'excel') {
      // Excel supports full continuous horizontal calendar 1..30/31 in a single wide table!
      // Sheet 1: Combined Qty + Rupiah FIFO per date 1..31
      const allCols = report.matrix.columns;
      const combinedHeaders = [
        'Kode',
        'Bahan Baku',
        'Satuan',
        ...allCols.map(colHdr),
        'Total Qty',
        'Total Biaya (Rp)',
        'Selisih SO (Rp)',
        'Sisa Stok',
        'Valuasi Sisa (Rp)',
      ];
      const combinedRows: Array<Array<string | number>> = report.matrix.rows.map((r) => [
        r.code,
        r.name,
        r.unit,
        ...allCols.map((c) => {
          const cell = r.cells[c.key];
          return cell ? `${cell.qty.toLocaleString('id-ID')} (${formatIdr(cell.cost_idr)})` : '-';
        }),
        r.total_qty,
        r.total_cost_idr,
        r.so_variance_idr,
        r.remaining_stock,
        r.remaining_value_idr,
      ]);
      combinedRows.push([
        'TOTAL',
        'TOTAL BIAYA HARIAN (RP)',
        '-',
        ...allCols.map((c) => report.matrix.col_totals[c.key] ?? 0),
        '-',
        report.kpis.period_usage_idr,
        report.kpis.period_so_variance_idr,
        '-',
        report.kpis.total_stock_value_idr,
      ]);

      // Sheet 2: Pure numeric Rupiah matrix across 1..31 (ready for Excel SUM & charts!)
      const rpHeaders = [
        'Kode',
        'Bahan Baku',
        'Satuan',
        ...allCols.map(colHdr),
        'Total Biaya (Rp)',
        'Selisih SO (Rp)',
        'Valuasi Sisa (Rp)',
      ];
      const rpRows: Array<Array<string | number>> = report.matrix.rows.map((r) => [
        r.code,
        r.name,
        r.unit,
        ...allCols.map((c) => r.cells[c.key]?.cost_idr ?? 0),
        r.total_cost_idr,
        r.so_variance_idr,
        r.remaining_value_idr,
      ]);
      rpRows.push([
        'TOTAL',
        'TOTAL RUPIAH FIFO PER TANGGAL',
        '-',
        ...allCols.map((c) => report.matrix.col_totals[c.key] ?? 0),
        report.kpis.period_usage_idr,
        report.kpis.period_so_variance_idr,
        report.kpis.total_stock_value_idr,
      ]);

      // Sheet 3: Pure numeric Qty matrix across 1..31
      const qtyHeaders = [
        'Kode',
        'Bahan Baku',
        'Satuan',
        ...allCols.map(colHdr),
        'Total Qty',
        'Sisa Stok',
      ];
      const qtyRows: Array<Array<string | number>> = report.matrix.rows.map((r) => [
        r.code,
        r.name,
        r.unit,
        ...allCols.map((c) => r.cells[c.key]?.qty ?? 0),
        r.total_qty,
        r.remaining_stock,
      ]);

      matrixSheets.push(
        {
          id: 'rm_matrix_combined',
          sheetName: 'Matriks_Harian_Qty_Rp',
          title: `Matriks Pemakaian Bahan Baku ${granLabel} — Qty & Rupiah FIFO`,
          headers: combinedHeaders,
          rows: combinedRows,
        },
        {
          id: 'rm_matrix_idr',
          sheetName: 'Matriks_Rupiah_FIFO',
          title: `Matriks Nilai Rupiah (Rp) Pemakaian FIFO ${granLabel}`,
          headers: rpHeaders,
          rows: rpRows,
        },
        {
          id: 'rm_matrix_qty',
          sheetName: 'Matriks_Qty_Harian',
          title: `Matriks Qty Pemakaian Bahan Baku ${granLabel}`,
          headers: qtyHeaders,
          rows: qtyRows,
        }
      );
    } else {
      // PDF: Show EVERY single calendar day (1..30/31) with crisp 2-line cells (Qty + Value Rp)!
      // When > 10 columns, partition cleanly into calendar blocks (e.g. Tgl 1-10, 11-20, 21-31)
      // so every date column has generous width (~52-60pt) and zero cramped digits.
      const allCols = report.matrix.columns;
      if (allCols.length <= 10) {
        const headers = [
          'Bahan Baku',
          ...allCols.map(colHdr),
          'Total Pakai',
          'Selisih SO',
          'Sisa Akhir',
        ];
        const rows: Array<Array<string | number>> = report.matrix.rows.map((r) => [
          `${r.name}\n(${r.unit})`,
          ...allCols.map((c) => {
            const cell = r.cells[c.key];
            return cell ? `${cell.qty.toLocaleString('id-ID')}\n${formatIdr(cell.cost_idr)}` : '-';
          }),
          `${r.total_qty.toLocaleString('id-ID')} ${r.unit}\n${formatIdr(r.total_cost_idr)}`,
          r.so_variance_idr !== 0 ? formatIdr(r.so_variance_idr) : '-',
          `${r.remaining_stock.toLocaleString('id-ID')} ${r.unit}\n${formatIdr(r.remaining_value_idr)}`,
        ]);
        rows.push([
          'TOTAL BIAYA (RP)',
          ...allCols.map((c) => {
            const v = report.matrix.col_totals[c.key] ?? 0;
            return v > 0 ? formatIdr(v) : '-';
          }),
          formatIdr(report.kpis.period_usage_idr),
          report.kpis.period_so_variance_idr !== 0 ? formatIdr(report.kpis.period_so_variance_idr) : 'Rp 0',
          formatIdr(report.kpis.total_stock_value_idr),
        ]);
        matrixSheets.push({
          id: 'rm_matrix_block_1',
          sheetName: 'Matriks_Harian',
          title: `Matriks Pemakaian Bahan Baku ${granLabel} — Qty & Nilai Rupiah FIFO`,
          headers,
          rows,
        });
      } else {
        // Partition into clean calendar chunks (1-10, 11-20, 21-31 or balanced halves for 11-20 days)
        const chunks: RawMaterialMatrixColumn[][] = [];
        if (allCols.length <= 20) {
          const mid = Math.ceil(allCols.length / 2);
          chunks.push(allCols.slice(0, mid), allCols.slice(mid));
        } else {
          chunks.push(allCols.slice(0, 10), allCols.slice(10, 20), allCols.slice(20));
        }

        chunks.forEach((chunk, idx) => {
          const firstCol = chunk[0];
          const lastCol = chunk[chunk.length - 1];
          const rangeLabel =
            firstCol && lastCol
              ? `${colHdr(firstCol)} s/d ${colHdr(lastCol)}`
              : `Bagian ${idx + 1}`;
          const headers = ['Bahan Baku', ...chunk.map(colHdr), 'Subtotal Blok'];
          let blockTotalIdr = 0;

          const rows: Array<Array<string | number>> = report.matrix.rows.map((r) => {
            let subQty = 0;
            let subCost = 0;
            const dateCells = chunk.map((c) => {
              const cell = r.cells[c.key];
              if (!cell) return '-';
              subQty = roundQty(subQty + cell.qty);
              subCost += cell.cost_idr;
              return `${cell.qty.toLocaleString('id-ID')}\n${formatIdr(cell.cost_idr)}`;
            });
            blockTotalIdr += subCost;
            return [
              `${r.name} (${r.unit})`,
              ...dateCells,
              subCost > 0
                ? `${subQty.toLocaleString('id-ID')} ${r.unit}\n${formatIdr(subCost)}`
                : '-',
            ];
          });

          rows.push([
            'TOTAL BIAYA (RP)',
            ...chunk.map((c) => {
              const v = report.matrix.col_totals[c.key] ?? 0;
              return v > 0 ? formatIdr(v) : '-';
            }),
            formatIdr(blockTotalIdr),
          ]);

          matrixSheets.push({
            id: `rm_matrix_block_${idx + 1}`,
            sheetName: `Matriks_Bag_${idx + 1}`,
            title: `Matriks Pemakaian Harian FIFO — ${rangeLabel} (Qty & Nilai Rp)`,
            headers,
            rows,
          });
        });
      }
    }

    const summaryRows: Array<Array<string | number>> = report.materials_summary.map((m) => [
      m.code,
      m.name,
      formatIdr(m.fifo_next_unit_cost),
      `${m.purchased_qty} ${m.unit} (${formatIdr(m.purchased_idr)})`,
      `${m.used_qty} ${m.unit} (${formatIdr(m.used_idr)})`,
      m.so_variance_idr !== 0 ? formatIdr(m.so_variance_idr) : '-',
      `${m.remaining_stock} ${m.unit}`,
      formatIdr(m.remaining_value_idr),
      m.status,
    ]);
    summaryRows.push([
      'TOTAL',
      `${report.materials_summary.length} Bahan Baku (FIFO)`,
      '-',
      formatIdr(report.kpis.period_purchase_idr),
      formatIdr(report.kpis.period_usage_idr),
      report.kpis.period_so_variance_idr !== 0 ? formatIdr(report.kpis.period_so_variance_idr) : 'Rp 0',
      '-',
      formatIdr(report.kpis.total_stock_value_idr),
      '-',
    ]);

    const usageRows: Array<Array<string | number>> = report.usages.map((u) => [
      u.usage_date,
      u.batch_no ?? (u.usage_type === 'waste' ? 'Susut/Rusak' : u.usage_type === 'so_loss' || u.usage_type === 'so_surplus' ? 'Stock Opname' : 'Manual'),
      u.raw_material_name,
      `${u.qty_used} ${u.unit}`,
      u.fifo_breakdown ?? formatIdr(u.unit_cost_idr),
      u.usage_type === 'so_loss' || u.usage_type === 'so_surplus'
        ? formatIdr(u.so_variance_idr ?? 0)
        : formatIdr(u.total_cost_idr),
      u.created_by_name,
    ]);

    const purchaseRows: Array<Array<string | number>> = report.purchases.map((p) => [
      p.purchase_date,
      p.purchase_no,
      p.raw_material_name,
      p.supplier_name ?? '-',
      `${p.qty} ${p.unit}`,
      `${p.remaining_qty ?? 0} ${p.unit}`,
      formatIdr(p.total_cost_idr),
      `${formatIdr(p.unit_cost_idr)}/${p.unit}`,
      p.pic_name,
    ]);

    return [
      ...matrixSheets,
      {
        id: 'rm_summary',
        sheetName: 'Ringkasan_FIFO_Bahan',
        title: 'Ringkasan Stok FIFO, Pembelian, Pemakaian, Selisih SO & Valuasi Sisa (Rp)',
        headers: [
          'Kode',
          'Nama Bahan Baku',
          'Harga FIFO',
          'Pembelian (Rp)',
          'Pemakaian (Rp)',
          'Selisih SO (Rp)',
          'Sisa Stok',
          'Valuasi Sisa (Rp)',
          'Status',
        ],
        rows: summaryRows,
      },
      {
        id: 'rm_usages',
        sheetName: 'Log_FIFO_Pemakaian',
        title: 'Log Pemakaian Produksi & Stock Opname (Rincian Lot FIFO)',
        headers: [
          'Tanggal',
          'Ref / Batch',
          'Bahan Baku',
          'Qty',
          'Rincian Lot FIFO',
          'Nilai (Rp)',
          'PIC',
        ],
        rows: usageRows,
      },
      {
        id: 'rm_purchases',
        sheetName: 'Lot_Pembelian_FIFO',
        title: 'Riwayat Pembelian & Sisa Lot FIFO per Batch Beli',
        headers: [
          'Tanggal',
          'No Beli',
          'Bahan Baku',
          'Supplier',
          'Qty Beli',
          'Sisa Lot',
          'Total Beli (Rp)',
          'Harga / Unit',
          'PIC',
        ],
        rows: purchaseRows,
      },
    ];
  }

  // =========================================================================
  // SYNTHETIC DEMO SEED DATA (NO REAL PII)
  // =========================================================================
  private seedSyntheticData(): void {
    const now = new Date().toISOString();
    const today = getJakartaDateParts().isoDate;
    const monthPrefix = today.slice(0, 7); // YYYY-MM

    const mkUser = (
      id: string,
      email: string,
      fullName: string,
      roles: AppRole[],
      mfa: boolean,
      department: string,
      phone: string,
      bio: string,
      outletId: string | null = null,
      passwordPlain = 'CheeseOps2026!'
    ) => {
      const salt = `salt-${id.slice(0, 8)}`;
      const user: InternalUser = {
        user_id: id,
        email,
        full_name: fullName,
        phone,
        department,
        bio,
        avatar_url: null,
        outlet_id: outletId,
        is_active: true,
        roles,
        mfa_enabled: mfa,
        last_seen_at: new Date(Date.now() - 1800_000).toISOString(),
        password_salt: salt,
        password_hash: hashPassword(passwordPlain, salt),
        created_at: now,
        updated_at: now,
      };
      this.users.set(id, user);
    };

    const masterId = '11111111-1111-4111-8111-111111111100';
    const adminId = '11111111-1111-4111-8111-111111111101';
    const supId = '11111111-1111-4111-8111-111111111102';
    const prodId = '11111111-1111-4111-8111-111111111103';
    const whId = '11111111-1111-4111-8111-111111111104';
    const shipId = '11111111-1111-4111-8111-111111111105';
    const viewId = '11111111-1111-4111-8111-111111111106';
    const cndtUserId = '11111111-1111-4111-8111-111111111111';
    const kmgUserId = '11111111-1111-4111-8111-111111111112';
    const pikUserId = '11111111-1111-4111-8111-111111111113';
    const bsdUserId = '11111111-1111-4111-8111-111111111114';

    mkUser(
      '291349b6-e50d-4e0d-a4c4-c2448badc6b0',
      'masterrules@gmail.com',
      'Master Rules (JCF)',
      ['master'],
      true,
      'Direksi & Master Kontrol',
      '0811-555-0000',
      'Akun Master Utama CheeseOps WMS',
      null,
      'masterrules123'
    );
    mkUser(masterId, 'master@jcf.internal', 'Hendra Wijaya (Master)', ['master'], true, 'Direksi & Master Kontrol', '0811-555-0001', 'Master pengendali seluruh akun & operasional CheeseOps');
    mkUser(adminId, 'admin@jcf.internal', 'Raka Pratama (Admin)', ['admin'], true, 'Admin Operasional', '0812-555-0101', 'Koordinator PO & Operasional Harian');
    mkUser(supId, 'supervisor@jcf.internal', 'Nadia Kusuma (Supervisor)', ['supervisor'], true, 'Supervisi & QC', '0812-555-0102', 'Supervisor Shift & Approval Stok');
    mkUser(prodId, 'produksi@jcf.internal', 'Budi Santoso (Produksi)', ['production'], false, 'Dapur Produksi Sentral', '0812-555-0103', 'Kepala Oven & Batch Produksi');
    mkUser(whId, 'gudang@jcf.internal', 'Dewi Lestari (Gudang)', ['warehouse'], false, 'Gudang & Chiller', '0812-555-0104', 'PIC Chiller & Inventory Ledger');
    mkUser(shipId, 'pengiriman@jcf.internal', 'Arif Hidayat (Pengiriman)', ['shipping'], false, 'Logistik & Armada Chiller', '0812-555-0105', 'Koordinator Surat Jalan & Dispatch');
    mkUser(viewId, 'viewer@jcf.internal', 'Siti Rahma (Viewer)', ['viewer'], false, 'Monitoring & Audit Eksternal', '0812-555-0106', 'Akses pemantauan (read-only)');
    // Regional Branch / Store Accounts (each locked to its outlet_id)
    mkUser(cndtUserId, 'condet@jcf.internal', 'Rina — Cabang Condet', ['outlet'], false, 'Toko Daerah · Jakarta Timur', '0813-555-0201', 'PIC Toko JCF Condet Central', '33333333-3333-4333-8333-333333333301');
    mkUser(kmgUserId, 'kemang@jcf.internal', 'Dimas — Cabang Kemang', ['outlet'], false, 'Toko Daerah · Jakarta Selatan', '0813-555-0202', 'PIC Toko JCF Kemang Raya', '33333333-3333-4333-8333-333333333302');
    mkUser(pikUserId, 'pik@jcf.internal', 'Clara — Cabang PIK', ['outlet'], false, 'Toko Daerah · Jakarta Utara', '0813-555-0203', 'PIC Toko JCF Pantai Indah', '33333333-3333-4333-8333-333333333303');
    mkUser(bsdUserId, 'bsd@jcf.internal', 'Fajar — Cabang BSD', ['outlet'], false, 'Toko Daerah · Tangerang Selatan', '0813-555-0204', 'PIC Toko JCF BSD City', '33333333-3333-4333-8333-333333333304');

    // Categories
    const cats = [
      { id: '22222222-2222-4222-8222-222222222201', name: 'Basque Cheesecake' },
      { id: '22222222-2222-4222-8222-222222222202', name: 'Cheese Tart' },
      { id: '22222222-2222-4222-8222-222222222203', name: 'Dessert Box' },
      { id: '22222222-2222-4222-8222-222222222204', name: 'Seasonal & Hampers' },
    ];
    for (const c of cats) {
      this.categories.set(c.id, { ...c, is_active: true, created_at: now });
    }

    // Synthetic Outlets (fake 555 numbers, placeholder addresses)
    const outletsSeed = [
      { id: '33333333-3333-4333-8333-333333333301', code: 'CNDT', name: 'JCF Condet Central', contact_name: 'PIC Demo Condet', phone: '021-555-0101', address: 'Jl. Contoh Raya No. 10, Jakarta Timur', area: 'Jakarta Timur', notes: 'Pengiriman pagi sebelum 10:00 WIB', is_active: true },
      { id: '33333333-3333-4333-8333-333333333302', code: 'KMG', name: 'JCF Kemang Raya', contact_name: 'PIC Demo Kemang', phone: '021-555-0102', address: 'Jl. Contoh Kemang No. 22, Jakarta Selatan', area: 'Jakarta Selatan', notes: 'Wajib chiller box 4°C', is_active: true },
      { id: '33333333-3333-4333-8333-333333333303', code: 'PIK', name: 'JCF Pantai Indah', contact_name: 'PIC Demo PIK', phone: '021-555-0103', address: 'Ruko Contoh Boulevard B-05, Jakarta Utara', area: 'Jakarta Utara', notes: 'Akses loading belakang', is_active: true },
      { id: '33333333-3333-4333-8333-333333333304', code: 'BSD', name: 'JCF BSD City', contact_name: 'PIC Demo BSD', phone: '021-555-0104', address: 'Jl. Contoh Sektor 1, Tangerang Selatan', area: 'Tangerang Selatan', notes: 'Rute tol siang', is_active: true },
      { id: '33333333-3333-4333-8333-333333333305', code: 'BKS', name: 'JCF Bekasi Lama', contact_name: 'PIC Demo Bekasi', phone: '021-555-0105', address: 'Jl. Contoh Patriot No. 88, Bekasi', area: 'Bekasi', notes: 'Outlet nonaktif (riwayat dipertahankan)', is_active: false },
    ];
    for (const o of outletsSeed) {
      this.outlets.set(o.id, { ...o, created_at: now, created_by: adminId, updated_at: now });
    }

    // Products (Equipped with official Jakarta Cheese Factory product photos from jakartacheesefactory.com)
    const productsSeed = [
      { id: '44444444-4444-4444-8444-444444444401', sku: 'JCF-BC-01', name: 'Original Basque Cheesecake 16cm', category_id: cats[0].id, base_unit: 'Pcs', minimum_stock: 25, image_url: '/products/chiffon-extra-cheese.png', sort_order: 10 },
      { id: '44444444-4444-4444-8444-444444444402', sku: 'JCF-BC-02', name: 'Choco Lava Basque Cheesecake 16cm', category_id: cats[0].id, base_unit: 'Pcs', minimum_stock: 20, image_url: '/products/brownies-cheese.png', sort_order: 20 },
      { id: '44444444-4444-4444-8444-444444444403', sku: 'JCF-BC-03', name: 'Matcha Kyoto Basque Cheesecake 16cm', category_id: cats[0].id, base_unit: 'Pcs', minimum_stock: 18, image_url: '/products/brownies-almond.png', sort_order: 30 },
      { id: '44444444-4444-4444-8444-444444444404', sku: 'JCF-CT-01', name: 'Classic Baked Cheese Tart', category_id: cats[1].id, base_unit: 'Pcs', minimum_stock: 50, image_url: '/products/pie-susu.png', sort_order: 40 },
      { id: '44444444-4444-4444-8444-444444444405', sku: 'JCF-CT-02', name: 'Salted Caramel Cheese Tart', category_id: cats[1].id, base_unit: 'Pcs', minimum_stock: 35, image_url: '/products/banana-puff-choco-cheese.png', sort_order: 50 },
      { id: '44444444-4444-4444-8444-444444444406', sku: 'JCF-DB-01', name: 'Tiramisu Cheese Dessert Box', category_id: cats[2].id, base_unit: 'Pcs', minimum_stock: 25, image_url: '/products/bolen-cheese.jpg', sort_order: 60 },
      { id: '44444444-4444-4444-8444-444444444407', sku: 'JCF-DB-02', name: 'Lotus Biscoff Cheese Box', category_id: cats[2].id, base_unit: 'Pcs', minimum_stock: 25, image_url: '/products/bolen-choco-cheese.jpg', sort_order: 70 },
      { id: '44444444-4444-4444-8444-444444444408', sku: 'JCF-SH-01', name: 'Mini Cheese Assorted Hampers', category_id: cats[3].id, base_unit: 'Pcs', minimum_stock: 15, image_url: '/products/brownies-chocochips.png', sort_order: 80 },
    ];
    for (const p of productsSeed) {
      this.products.set(p.id, { ...p, is_active: true, created_at: now, created_by: adminId, updated_at: now });
    }

    // Seed Default Couriers / Pengirim (editable from Settings -> Pengirim / Kurir)
    const couriersSeed = [
      { id: '66666666-6666-4666-8666-666666666601', name: 'Arif Hidayat', phone: '0812-5501-0101', vehicle: 'GranMax Chiller B 9102 JCF', notes: 'Pengirim utama rute Selatan & Pusat' },
      { id: '66666666-6666-4666-8666-666666666602', name: 'Dedi Kurniawan', phone: '0812-5501-0102', vehicle: 'BlindVan Chiller B 9204 JCF', notes: 'Rute BSD & Tangerang' },
      { id: '66666666-6666-4666-8666-666666666603', name: 'Wahyu Saputra', phone: '0812-5501-0103', vehicle: 'GranMax Box B 9308 JCF', notes: 'Rute PIK & Utara' },
      { id: '66666666-6666-4666-8666-666666666604', name: 'Raka Pratama', phone: '0812-5501-0104', vehicle: 'Cadangan / Express', notes: 'Pengiriman darurat & pickup' },
    ];
    for (const c of couriersSeed) {
      this.couriers.set(c.id, { ...c, is_active: true, created_at: now, updated_at: now });
    }

    // Seed Raw Materials (Bahan Baku Kue JCF) + Opening Purchases with Moving Average Cost (IDR)
    const cutoverDate = `${monthPrefix}-01`;
    const rawSeed: Array<{
      id: string;
      code: string;
      name: string;
      category: string;
      unit: RawMaterialUnit;
      min: number;
      openQty: number;
      openCostIdr: number;
      supplier: string;
    }> = [
        { id: '77777777-7777-4777-8777-777777777701', code: 'BB-CC-01', name: 'Cream Cheese Anchor', category: 'Dairy & Keju', unit: 'gram', min: 15000, openQty: 60000, openCostIdr: 8_700_000, supplier: 'PT Fonterra Dairy Indonesia' },
        { id: '77777777-7777-4777-8777-777777777702', code: 'BB-WC-01', name: 'Whipping Cream Dairy', category: 'Dairy & Keju', unit: 'ml', min: 10000, openQty: 40000, openCostIdr: 3_000_000, supplier: 'PT Fonterra Dairy Indonesia' },
        { id: '77777777-7777-4777-8777-777777777703', code: 'BB-TL-01', name: 'Telur Ayam Omega', category: 'Telur & Segar', unit: 'butir', min: 200, openQty: 900, openCostIdr: 2_250_000, supplier: 'Peternakan Omega Jaya' },
        { id: '77777777-7777-4777-8777-777777777704', code: 'BB-GL-01', name: 'Gula Kastor Halus', category: 'Bahan Kering', unit: 'gram', min: 8000, openQty: 30000, openCostIdr: 570_000, supplier: 'CV Manis Nusantara' },
        { id: '77777777-7777-4777-8777-777777777705', code: 'BB-TP-01', name: 'Tepung Terigu Protein Rendah', category: 'Bahan Kering', unit: 'gram', min: 6000, openQty: 25000, openCostIdr: 375_000, supplier: 'PT Bogasari Distribusi' },
        { id: '77777777-7777-4777-8777-777777777706', code: 'BB-CH-01', name: 'Dark Couverture Chocolate 54%', category: 'Cokelat & Perisa', unit: 'gram', min: 4000, openQty: 15000, openCostIdr: 2_850_000, supplier: 'Callebaut Partner ID' },
        { id: '77777777-7777-4777-8777-777777777707', code: 'BB-MT-01', name: 'Kyoto Ceremonial Matcha Powder', category: 'Cokelat & Perisa', unit: 'gram', min: 1000, openQty: 3500, openCostIdr: 2_450_000, supplier: 'Uji Matcha Import' },
        { id: '77777777-7777-4777-8777-777777777708', code: 'BB-TS-01', name: 'Tart Shell Butter Premix', category: 'Pastry & Crust', unit: 'pcs', min: 120, openQty: 450, openCostIdr: 1_350_000, supplier: 'JCF Pastry Kitchen' },
        { id: '77777777-7777-4777-8777-777777777709', code: 'BB-LB-01', name: 'Lotus Biscoff Spread & Crumb', category: 'Cokelat & Perisa', unit: 'gram', min: 2500, openQty: 8000, openCostIdr: 1_280_000, supplier: 'PT Global Gourmet' },
        { id: '77777777-7777-4777-8777-777777777710', code: 'BB-BX-01', name: 'Exclusive Box Kemasan JCF', category: 'Kemasan', unit: 'pcs', min: 150, openQty: 600, openCostIdr: 2_400_000, supplier: 'PT Kemasan Prima' },
      ];

    for (let i = 0; i < rawSeed.length; i++) {
      const rm = rawSeed[i];
      const unitCost = Math.round((rm.openCostIdr / rm.openQty) * 100) / 100;
      this.rawMaterials.set(rm.id, {
        id: rm.id,
        code: rm.code,
        name: rm.name,
        category: rm.category,
        unit: rm.unit,
        current_stock: rm.openQty,
        minimum_stock: rm.min,
        avg_unit_cost: unitCost,
        is_active: true,
        created_by: adminId,
        updated_by: null,
        created_at: now,
        updated_at: now,
      });
      this.rawMaterialPurchases.push({
        id: crypto.randomUUID(),
        purchase_no: `BBL/${cutoverDate.replace(/-/g, '')}/${String(i + 1).padStart(3, '0')}`,
        raw_material_id: rm.id,
        raw_material_code: rm.code,
        raw_material_name: rm.name,
        unit: rm.unit,
        purchase_date: cutoverDate,
        supplier_name: rm.supplier,
        qty: rm.openQty,
        total_cost_idr: rm.openCostIdr,
        unit_cost_idr: unitCost,
        avg_cost_after_idr: unitCost,
        notes: 'Pembelian stok awal bulan periode operasional',
        pic_name: 'Raka Pratama (Admin)',
        created_by: adminId,
        created_by_name: 'Raka Pratama (Admin)',
        created_at: `${cutoverDate}T01:30:00.000Z`,
      });
      this.recalculateRawMaterialFifo(rm.id);
    }
    this.counters.set(`BBL:${cutoverDate}`, rawSeed.length);

    // Seed Recipes (BOM) per 1 Pcs of each JCF Cake SKU -> auto-linked to Production!
    const [cc, wc, tl, gl, tp, ch, mt, ts, lb, bx] = rawSeed.map((r) => r.id);
    const seedRecipe = (productId: string, list: Array<[string, number]>) => {
      this.productRecipes.set(
        productId,
        list.map(([raw_material_id, qty_per_unit]) => ({
          id: crypto.randomUUID(),
          raw_material_id,
          qty_per_unit,
        }))
      );
    };
    seedRecipe(productsSeed[0].id, [[cc, 250], [wc, 150], [tl, 3], [gl, 75], [tp, 25], [bx, 1]]);
    seedRecipe(productsSeed[1].id, [[cc, 220], [wc, 150], [tl, 3], [gl, 65], [ch, 90], [bx, 1]]);
    seedRecipe(productsSeed[2].id, [[cc, 230], [wc, 150], [tl, 3], [gl, 70], [mt, 18], [bx, 1]]);
    seedRecipe(productsSeed[3].id, [[cc, 45], [wc, 25], [tl, 1], [gl, 15], [ts, 1], [bx, 0.25]]);
    seedRecipe(productsSeed[4].id, [[cc, 45], [wc, 30], [tl, 1], [gl, 22], [ts, 1], [bx, 0.25]]);
    seedRecipe(productsSeed[5].id, [[cc, 120], [wc, 100], [gl, 35], [ch, 25], [bx, 1]]);
    seedRecipe(productsSeed[6].id, [[cc, 120], [wc, 95], [gl, 30], [lb, 65], [bx, 1]]);
    seedRecipe(productsSeed[7].id, [[cc, 160], [wc, 110], [tl, 2], [ch, 45], [ts, 2], [bx, 1]]);

    // Opening Inventory Movements (cutover date: 1st of current month)
    const openingQty = [40, 28, 12, 80, 15, 30, 0, 18];
    productsSeed.forEach((p, idx) => {
      if (openingQty[idx] > 0) {
        this.appendMovement({
          product_id: p.id,
          movement_type: 'opening',
          qty_delta: openingQty[idx],
          unit_snapshot: p.base_unit,
          business_date: cutoverDate,
          source_table: 'cutover_opening',
          source_id: crypto.randomUUID(),
          source_ref: 'SALDO-AWAL',
          reason: 'Saldo awal cutover sistem CheeseOps',
          created_by: adminId,
          reverses_movement_id: null,
        });
      }
    });

    const adminCtx: AuthenticatedContext = {
      userId: adminId,
      email: 'admin@jcf.internal',
      fullName: 'Raka Pratama (Admin)',
      roles: ['admin'],
      requestId: 'seed-init',
      ipHash: null,
      userAgent: 'seed',
    };
    const prodCtx: AuthenticatedContext = {
      userId: prodId,
      email: 'produksi@jcf.internal',
      fullName: 'Budi Santoso (Produksi)',
      roles: ['production'],
      requestId: 'seed-init',
      ipHash: null,
      userAgent: 'seed',
    };
    const shipCtx: AuthenticatedContext = {
      userId: shipId,
      email: 'pengiriman@jcf.internal',
      fullName: 'Arif Hidayat (Pengiriman)',
      roles: ['shipping'],
      requestId: 'seed-init',
      ipHash: null,
      userAgent: 'seed',
    };

    // Synchronous seed of operational workflow showcasing every status
    const dateMinus = (daysAgo: number) => {
      const d = new Date(Date.now() - daysAgo * 86400_000);
      return getJakartaDateParts(d).isoDate;
    };

    // PO 1 (CNDT) -> will become Terkirim
    const po1 = this.seedOrderSync(adminCtx, outletsSeed[0].id, dateMinus(3), dateMinus(2), 'Restock rutin akhir pekan', [
      { product_id: productsSeed[0].id, ordered_qty: 20 },
      { product_id: productsSeed[3].id, ordered_qty: 40 },
    ]);

    // PO 2 (KMG) -> will become Parsial
    const po2 = this.seedOrderSync(adminCtx, outletsSeed[1].id, dateMinus(2), today, 'Pengiriman bertahap chiller pagi & sore', [
      { product_id: productsSeed[0].id, ordered_qty: 30 },
      { product_id: productsSeed[1].id, ordered_qty: 20 },
    ]);

    // PO 3 (PIK) -> will become Siap dikirim
    const po3 = this.seedOrderSync(adminCtx, outletsSeed[2].id, dateMinus(1), today, 'Siapkan box khusus hampers', [
      { product_id: productsSeed[2].id, ordered_qty: 15 },
      { product_id: productsSeed[5].id, ordered_qty: 20 },
    ]);

    // PO 4 (BSD) -> will become Produksi (partially allocated)
    const po4 = this.seedOrderSync(adminCtx, outletsSeed[3].id, today, dateMinus(-1), 'Prioritas batch sore', [
      { product_id: productsSeed[3].id, ordered_qty: 60 },
      { product_id: productsSeed[4].id, ordered_qty: 30 },
    ]);

    // PO 5 (CNDT) -> Menunggu produksi
    this.seedOrderSync(adminCtx, outletsSeed[0].id, today, dateMinus(-2), 'Pesanan awal minggu depan', [
      { product_id: productsSeed[6].id, ordered_qty: 25 },
      { product_id: productsSeed[7].id, ordered_qty: 12 },
    ]);

    // Production Batch 1 -> fulfills PO1 and PO2, plus reject sample
    this.seedBatchSync(prodCtx, dateMinus(2), '06:30', 'Budi Santoso', 'Batch oven pagi shift 1', [
      { product_id: productsSeed[0].id, good_qty: 55, reject_qty: 3, reject_reason: 'Permukaan retak saat pendinginan' },
      { product_id: productsSeed[3].id, good_qty: 70, reject_qty: 2, reject_reason: 'Crust gosong di pinggir' },
      { product_id: productsSeed[1].id, good_qty: 25, reject_qty: 1, reject_reason: 'Isian choco bocor' },
    ], [
      { product_id: productsSeed[0].id, order_id: po1.id, order_item_id: po1.items[0].id, qty: 20 },
      { product_id: productsSeed[3].id, order_id: po1.id, order_item_id: po1.items[1].id, qty: 40 },
      { product_id: productsSeed[0].id, order_id: po2.id, order_item_id: po2.items[0].id, qty: 30 },
      { product_id: productsSeed[1].id, order_id: po2.id, order_item_id: po2.items[1].id, qty: 20 },
    ]);

    // Production Batch 2 -> fulfills PO3 and partially PO4
    this.seedBatchSync(prodCtx, dateMinus(1), '13:30', 'Budi Santoso', 'Batch shift 2 & dessert box', [
      { product_id: productsSeed[2].id, good_qty: 18, reject_qty: 1, reject_reason: 'Warna matcha kurang merata' },
      { product_id: productsSeed[5].id, good_qty: 24, reject_qty: 0 },
      { product_id: productsSeed[3].id, good_qty: 30, reject_qty: 0 },
    ], [
      { product_id: productsSeed[2].id, order_id: po3.id, order_item_id: po3.items[0].id, qty: 15 },
      { product_id: productsSeed[5].id, order_id: po3.id, order_item_id: po3.items[1].id, qty: 20 },
      { product_id: productsSeed[3].id, order_id: po4.id, order_item_id: po4.items[0].id, qty: 30 },
    ]);

    // Shipment 1 -> PO1 delivered (credit CNDT store inventory automatically!)
    const sj1 = this.seedShipmentSync(shipCtx, outletsSeed[0].id, dateMinus(2), 'Arif Hidayat', 'Terkirim tepat waktu dengan mobil chiller', [
      { order_id: po1.id, order_item_id: po1.items[0].id, product_id: productsSeed[0].id, qty: 20 },
      { order_id: po1.id, order_item_id: po1.items[1].id, product_id: productsSeed[3].id, qty: 40 },
    ], true);
    const sh1Raw = this.shipments.get(sj1.id)!;
    sh1Raw.status = 'delivered';
    sh1Raw.delivered_at = `${dateMinus(2)}T04:20:00.000Z`; // 11:20 WIB
    sh1Raw.received_by_name = 'Rina — Cabang Condet';
    this.creditOutletFromShipmentLocked(
      { ...shipCtx, userId: cndtUserId, fullName: 'Rina — Cabang Condet', roles: ['outlet'], outletId: outletsSeed[0].id },
      sh1Raw,
      sh1Raw.delivered_at
    );

    // Seed initial store stocks & sample daily sales / non-sales deductions across branches
    const seedStoreMov = (
      outletId: string,
      productId: string,
      type: OutletMovementType,
      delta: number,
      bDate: string,
      ref: string,
      reason: string,
      userId: string
    ) => {
      const prod = this.products.get(productId)!;
      this.outletMovements.push(
        Object.freeze({
          id: crypto.randomUUID(),
          outlet_id: outletId,
          product_id: productId,
          movement_type: type,
          qty_delta: delta,
          unit_snapshot: prod.base_unit,
          business_date: bDate,
          source_ref: ref,
          reason,
          created_at: `${bDate}T08:30:00.000Z`,
          created_by: userId,
        })
      );
    };

    // Condet (CNDT): opening + already received SJ1 (+20 Original, +40 Classic Tart) -> daily sales & 1 waste
    seedStoreMov(outletsSeed[0].id, productsSeed[1].id, 'opening_store', 12, cutoverDate, 'OPN-CNDT', 'Stok awal etalase Condet', cndtUserId);
    seedStoreMov(outletsSeed[0].id, productsSeed[5].id, 'opening_store', 14, cutoverDate, 'OPN-CNDT', 'Stok awal etalase Condet', cndtUserId);
    seedStoreMov(outletsSeed[0].id, productsSeed[0].id, 'daily_sale', -8, dateMinus(1), 'SLS/CNDT/001', 'Penjualan kasir harian Condet', cndtUserId);
    seedStoreMov(outletsSeed[0].id, productsSeed[3].id, 'daily_sale', -18, dateMinus(1), 'SLS/CNDT/001', 'Penjualan kasir harian Condet', cndtUserId);
    seedStoreMov(outletsSeed[0].id, productsSeed[3].id, 'waste_damage', -2, today, 'OUT/CNDT/002', 'Kemasan rusak saat display pagi', cndtUserId);

    // Kemang (KMG): opening + daily sales + tester
    seedStoreMov(outletsSeed[1].id, productsSeed[0].id, 'opening_store', 18, cutoverDate, 'OPN-KMG', 'Stok awal etalase Kemang', kmgUserId);
    seedStoreMov(outletsSeed[1].id, productsSeed[1].id, 'opening_store', 15, cutoverDate, 'OPN-KMG', 'Stok awal etalase Kemang', kmgUserId);
    seedStoreMov(outletsSeed[1].id, productsSeed[3].id, 'opening_store', 25, cutoverDate, 'OPN-KMG', 'Stok awal etalase Kemang', kmgUserId);
    seedStoreMov(outletsSeed[1].id, productsSeed[0].id, 'daily_sale', -10, dateMinus(1), 'SLS/KMG/001', 'Penjualan harian Kemang', kmgUserId);
    seedStoreMov(outletsSeed[1].id, productsSeed[1].id, 'internal_use', -2, today, 'OUT/KMG/002', 'Sampling / tester pelanggan VIP', kmgUserId);

    // PIK: opening + daily sales
    seedStoreMov(outletsSeed[2].id, productsSeed[2].id, 'opening_store', 10, cutoverDate, 'OPN-PIK', 'Stok awal etalase PIK', pikUserId);
    seedStoreMov(outletsSeed[2].id, productsSeed[5].id, 'opening_store', 16, cutoverDate, 'OPN-PIK', 'Stok awal etalase PIK', pikUserId);
    seedStoreMov(outletsSeed[2].id, productsSeed[5].id, 'daily_sale', -7, today, 'SLS/PIK/001', 'Penjualan harian PIK', pikUserId);

    // BSD: opening + daily sales
    seedStoreMov(outletsSeed[3].id, productsSeed[3].id, 'opening_store', 22, cutoverDate, 'OPN-BSD', 'Stok awal etalase BSD', bsdUserId);
    seedStoreMov(outletsSeed[3].id, productsSeed[4].id, 'opening_store', 14, cutoverDate, 'OPN-BSD', 'Stok awal etalase BSD', bsdUserId);
    seedStoreMov(outletsSeed[3].id, productsSeed[3].id, 'daily_sale', -9, today, 'SLS/BSD/001', 'Penjualan harian BSD', bsdUserId);

    // Shipment 2 -> PO2 partial dispatched today
    this.seedShipmentSync(shipCtx, outletsSeed[1].id, today, 'Arif Hidayat', 'Kloter 1 pagi Kemang', [
      { order_id: po2.id, order_item_id: po2.items[0].id, product_id: productsSeed[0].id, qty: 15 },
      { order_id: po2.id, order_item_id: po2.items[1].id, product_id: productsSeed[1].id, qty: 10 },
    ], true);

    // Shipment 3 -> PO3 draft (without auto-filled QC note)
    this.seedShipmentSync(shipCtx, outletsSeed[2].id, today, 'Arif Hidayat', '', [
      { order_id: po3.id, order_item_id: po3.items[0].id, product_id: productsSeed[2].id, qty: 15 },
      { order_id: po3.id, order_item_id: po3.items[1].id, product_id: productsSeed[5].id, qty: 20 },
    ], false);

    // Seed initial internal chat messages for coordination demo
    const t1 = new Date(Date.now() - 3600_000 * 2).toISOString();
    const t2 = new Date(Date.now() - 3600_000 * 1.5).toISOString();
    const t3 = new Date(Date.now() - 1800_000).toISOString();
    this.chatMessages.push(
      {
        id: crypto.randomUUID(),
        sender_id: masterId,
        sender_name: 'Hendra Wijaya (Master)',
        sender_avatar: null,
        recipient_id: prodId,
        message_type: 'text',
        content: 'Halo Pak Budi, tolong prioritaskan batch Classic Cheese Tart untuk PO BSD sore ini ya 🧀',
        attachment: null,
        status: 'read',
        reactions: [{ emoji: '👍', user_id: prodId, user_name: 'Budi Santoso (Produksi)' }],
        created_at: t1,
        delivered_at: t1,
        read_at: t2,
      },
      {
        id: crypto.randomUUID(),
        sender_id: prodId,
        sender_name: 'Budi Santoso (Produksi)',
        sender_avatar: null,
        recipient_id: masterId,
        message_type: 'text',
        content: 'Siap Pak Hendra! Oven shift 2 sudah jalan, estimasi selesai jam 14:30 WIB.',
        attachment: null,
        status: 'delivered',
        reactions: [],
        created_at: t2,
        delivered_at: t2,
        read_at: null,
      },
      {
        id: crypto.randomUUID(),
        sender_id: shipId,
        sender_name: 'Arif Hidayat (Pengiriman)',
        sender_avatar: null,
        recipient_id: masterId,
        message_type: 'text',
        content: 'Lapor Pak Master, SJ kloter 1 Kemang sudah berangkat dengan chiller 4°C 🚚',
        attachment: null,
        status: 'sent',
        reactions: [],
        created_at: t3,
        delivered_at: null,
        read_at: null,
      }
    );
  }

  private seedOrderSync(
    ctx: AuthenticatedContext,
    outletId: string,
    orderDate: string,
    reqDate: string | null,
    notes: string,
    items: Array<{ product_id: string; ordered_qty: number }>
  ): OrderWithProgress {
    const dp = parseIsoDateParts(orderDate);
    const key = `PO:${outletId}:${dp.periodMonth}`;
    const seq = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, seq);
    const outlet = this.outlets.get(outletId)!;
    const orderNo = formatDocumentNumber(this.settings.po_pattern, {
      outletCode: outlet.code,
      seq,
      month: dp.month,
      year: dp.year,
    });
    const now = `${orderDate}T01:15:00.000Z`; // 08:15 WIB on orderDate
    const id = crypto.randomUUID();
    const order: InternalOrder = {
      id,
      order_no: orderNo,
      outlet_id: outletId,
      order_date: orderDate,
      requested_delivery_date: reqDate,
      notes,
      cancelled_at: null,
      cancelled_by: null,
      cancellation_reason: null,
      created_at: now,
      created_by: ctx.userId,
      updated_at: now,
    };
    this.orders.set(id, order);
    for (const item of items) {
      const prod = this.products.get(item.product_id)!;
      const oi: InternalOrderItem = {
        id: crypto.randomUUID(),
        order_id: id,
        product_id: prod.id,
        ordered_qty: item.ordered_qty,
        unit_snapshot: prod.base_unit,
        notes: null,
        created_at: now,
      };
      this.orderItems.set(oi.id, oi);
    }
    this.appendAudit(ctx, 'create_order', 'orders', id, null, { order_no: orderNo, outlet_code: outlet.code }, notes);
    return this.buildOrderWithProgress(order);
  }

  private seedBatchSync(
    ctx: AuthenticatedContext,
    productionDate: string,
    productionTime: string,
    picName: string,
    notes: string,
    items: Array<{ product_id: string; good_qty: number; reject_qty: number; reject_reason?: string }>,
    allocs: Array<{ product_id: string; order_id: string; order_item_id: string; qty: number }>
  ): void {
    const now = `${productionDate}T06:40:00.000Z`; // 13:40 WIB on productionDate
    const batchId = crypto.randomUUID();
    const seq = (this.counters.get(`PRD:${productionDate}`) ?? 0) + 1;
    this.counters.set(`PRD:${productionDate}`, seq);
    const batchNo = `PRD/${productionDate.replace(/-/g, '')}/${String(seq).padStart(3, '0')}`;
    this.batches.set(batchId, {
      id: batchId,
      batch_no: batchNo,
      production_date: productionDate,
      production_time: productionTime,
      pic_user_id: ctx.userId,
      pic_name_snapshot: picName,
      status: 'posted',
      notes,
      posted_at: now,
      posted_by: ctx.userId,
      created_at: now,
      created_by: ctx.userId,
    });
    const biMap = new Map<string, string>();
    for (const item of items) {
      const prod = this.products.get(item.product_id)!;
      const biId = crypto.randomUUID();
      this.batchItems.set(biId, {
        id: biId,
        batch_id: batchId,
        product_id: prod.id,
        good_qty: item.good_qty,
        reject_qty: item.reject_qty,
        reject_reason: item.reject_reason ?? null,
        unit_snapshot: prod.base_unit,
        notes: null,
      });
      biMap.set(prod.id, biId);
      if (item.good_qty > 0) {
        this.appendMovement({
          product_id: prod.id,
          movement_type: 'production_good',
          qty_delta: item.good_qty,
          unit_snapshot: prod.base_unit,
          business_date: productionDate,
          source_table: 'production_batches',
          source_id: batchId,
          source_ref: batchNo,
          reason: notes,
          created_by: ctx.userId,
          reverses_movement_id: null,
        });
      }
    }
    for (const a of allocs) {
      const paId = crypto.randomUUID();
      this.allocations.set(paId, {
        id: paId,
        batch_item_id: biMap.get(a.product_id)!,
        product_id: a.product_id,
        order_item_id: a.order_item_id,
        order_id: a.order_id,
        qty: a.qty,
        created_at: now,
        created_by: ctx.userId,
      });
    }
    const createdBatch = this.batches.get(batchId)!;
    const createdItems = Array.from(this.batchItems.values()).filter((i) => i.batch_id === batchId);
    this.applyProductionMaterialConsumption(ctx, createdBatch, createdItems);
    this.appendAudit(ctx, 'post_production_batch', 'production_batches', batchId, null, { batch_no: batchNo }, notes);
  }

  private seedShipmentSync(
    ctx: AuthenticatedContext,
    outletId: string,
    shipmentDate: string,
    picName: string,
    notes: string,
    items: Array<{ order_id: string; order_item_id: string; product_id: string; qty: number }>,
    dispatch: boolean
  ): Shipment {
    const dp = parseIsoDateParts(shipmentDate);
    const key = `SJ:${dp.periodMonth}`;
    const seq = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, seq);
    const sjNo = formatDocumentNumber(this.settings.sj_pattern, {
      seq,
      month: dp.month,
      year: dp.year,
    });
    const now = `${shipmentDate}T00:30:00.000Z`; // 07:30 WIB on shipmentDate
    const shId = crypto.randomUUID();
    const sh: InternalShipment = {
      id: shId,
      shipment_no: sjNo,
      outlet_id: outletId,
      shipment_date: shipmentDate,
      status: 'draft',
      pic_user_id: ctx.userId,
      pic_name_snapshot: picName,
      additional_notes: notes,
      dispatched_at: null,
      dispatched_by: null,
      delivered_at: null,
      received_by_name: null,
      cancelled_at: null,
      cancelled_by: null,
      cancellation_reason: null,
      created_at: now,
      created_by: ctx.userId,
    };
    this.shipments.set(shId, sh);
    this.shipmentOrders.set(shId, new Set(items.map((i) => i.order_id)));
    for (const item of items) {
      const oi = this.orderItems.get(item.order_item_id)!;
      const siId = crypto.randomUUID();
      this.shipmentItems.set(siId, {
        id: siId,
        shipment_id: shId,
        order_id: item.order_id,
        order_item_id: item.order_item_id,
        product_id: item.product_id,
        qty: item.qty,
        unit_snapshot: oi.unit_snapshot,
        created_at: now,
      });
    }
    if (dispatch) {
      this.executeDispatchLocked(ctx, sh);
      sh.dispatched_at = `${shipmentDate}T02:00:00.000Z`; // 09:00 WIB on shipmentDate
    }
    return this.buildShipment(ctx, sh);
  }
}

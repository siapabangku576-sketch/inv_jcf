import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createClient } from '@supabase/supabase-js';
import { ZodError } from 'zod';
import {
  adjustInventorySchema,
  cancelDocumentSchema,
  chatReactionSchema,
  chatTypingSchema,
  createCourierSchema,
  createOrderSchema,
  createOutletSchema,
  createProductSchema,
  createRawMaterialSchema,
  createShipmentSchema,
  databaseExportRequestSchema,
  fulfillOrderFromStockSchema,
  markDeliveredSchema,
  masterCreateUserSchema,
  masterUpdateBatchSchema,
  masterUpdateShipmentSchema,
  masterUpdateUserSchema,
  outletReceiveShipmentSchema,
  outletRecordStockUsageSchema,
  outletRequestOrderSchema,
  outletStockOpnameSchema,
  postProductionBatchSchema,
  rawMaterialStockOpnameSchema,
  recordRawMaterialPurchaseBatchSchema,
  recordRawMaterialPurchaseSchema,
  recordRawMaterialUsageSchema,
  roleChangeSchema,
  saveProductRecipeSchema,
  sendChatMessageSchema,
  updateCourierSchema,
  updateDraftShipmentSchema,
  updateOrderSchema,
  updateOutletSchema,
  updateOwnProfileSchema,
  updateProductSchema,
  updateRawMaterialSchema,
  updateSettingsSchema,
} from '@shared/schemas.ts';
import type {
  AppRole,
  InventoryMovementType,
  MasterInputFeedRow,
  MasterOutletSummaryRow,
  MasterUserActivityRow,
  OrderOperationalStatus,
  OutletBranchSummary,
  OutletMovementType,
  RawMaterialReportGranularity,
  ShipmentStatus,
} from '@shared/types.ts';
import { buildSafeCsv, formatIdr, formatJakartaDateTime, getJakartaDateParts } from '@shared/utils.ts';
import {
  signSessionToken,
  verifySessionToken,
  type AuthenticatedContext,
} from './auth.ts';
import { RealtimeHub } from './realtime.ts';
import { buildCombinedCsv, buildExcelXmlWorkbook } from './exportBuilder.ts';
import {
  buildCorporatePdfBuffer,
  buildShipmentPdfBuffer,
  type PdfPaperSize,
} from './pdfBuilder.ts';
import {
  authRateLimiter,
  buildCorsMiddleware,
  buildSecurityHeaders,
  exportRateLimiter,
  hashIp,
  mutationRateLimiter,
  permissionsPolicyHeader,
  safeLog,
  summarizeUserAgent,
} from './security.ts';
import { CheeseOpsStore, DomainError } from './store.ts';

declare global {
  namespace Express {
    interface Request {
      authCtx?: AuthenticatedContext;
      tokenJti?: string;
    }
  }
}

export function createApp(customStore?: CheeseOpsStore, customRealtime?: RealtimeHub) {
  const store = customStore ?? new CheeseOpsStore();
  const realtime = customRealtime ?? new RealtimeHub();
  const app = express();

  app.disable('x-powered-by');
  if (
    process.env.TRUST_PROXY === 'true' ||
    process.env.NODE_ENV === 'production' ||
    Boolean(process.env.PORT)
  ) {
    app.set('trust proxy', 1);
  }
  app.use(buildSecurityHeaders());
  app.use(permissionsPolicyHeader());
  app.use(buildCorsMiddleware());
  // Allow larger payloads specifically for chat file/VN uploads & profile avatars
  app.use('/api/chat/messages', express.json({ limit: '16mb' }));
  app.use('/api/profile', express.json({ limit: '2mb' }));
  app.use('/api/master/users', express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '512kb' }));

  // =========================================================================
  // HEALTH ENDPOINT (No secrets / no internal stack details)
  // =========================================================================
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timezone: 'Asia/Jakarta',
      online_users: realtime.getOnlineUserIds().length,
      timestamp: new Date().toISOString(),
    });
  });

  // =========================================================================
  // AUTHENTICATION (No public registration — invited/master accounts only)
  // =========================================================================
  app.get('/api/auth/demo-accounts', (_req, res) => {
    if (process.env.NODE_ENV === 'production') {
      return res.status(404).json({ error: 'Tidak tersedia di lingkungan produksi' });
    }
    return res.json({
      storage_mode: process.env.STORAGE_MODE || 'local',
      accounts: store.listDemoAccounts(),
    });
  });

  app.get('/api/auth/public-outlets', (_req, res) => {
    return res.json({ data: store.listPublicOutlets() });
  });

  app.post('/api/auth/register', authRateLimiter, async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const fullName = typeof req.body?.full_name === 'string' ? req.body.full_name.trim() : '';
      const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const rawRole = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : 'outlet';
      if (rawRole === 'master') {
        return res.status(403).json({
          error: 'Role Master tidak dapat didaftarkan secara publik. Hubungi Master perusahaan.',
        });
      }
      const role = (['supervisor', 'admin', 'outlet'].includes(rawRole)
        ? rawRole
        : 'outlet') as 'supervisor' | 'admin' | 'outlet';
      const outletId = typeof req.body?.outlet_id === 'string' && req.body.outlet_id.trim()
        ? req.body.outlet_id.trim()
        : null;
      const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : null;

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Format email perusahaan tidak valid' });
      }
      if (fullName.length < 2) {
        return res.status(400).json({ error: 'Nama lengkap minimal 2 karakter' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'Kata sandi minimal 8 karakter' });
      }

      let supabaseUserId: string | undefined;
      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
      const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';

      // Create user in Supabase Auth as PENDING (self_registered=true -> trigger sets is_active=false, approval_status='pending')
      if (supabaseUrl && (serviceKey || anonKey)) {
        try {
          if (serviceKey) {
            const sbAdmin = createClient(supabaseUrl, serviceKey, {
              auth: { persistSession: false, autoRefreshToken: false },
            });
            const { data: createdSb, error: sbErr } = await sbAdmin.auth.admin.createUser({
              email,
              password,
              email_confirm: true,
              user_metadata: {
                full_name: fullName,
                username: username || email.split('@')[0],
                role,
                outlet_id: outletId,
                phone,
                self_registered: 'true',
              },
            });
            if (!sbErr && createdSb?.user?.id) {
              supabaseUserId = createdSb.user.id;
            } else if (sbErr && /already|exists|registered/i.test(sbErr.message)) {
              return res.status(409).json({ error: `Email '${email}' sudah terdaftar di Supabase.` });
            }
          }
          if (!supabaseUserId && anonKey) {
            const sbAnon = createClient(supabaseUrl, anonKey, {
              auth: { persistSession: false, autoRefreshToken: false },
            });
            const { data: signUpData, error: signUpErr } = await sbAnon.auth.signUp({
              email,
              password,
              options: {
                data: {
                  full_name: fullName,
                  username: username || email.split('@')[0],
                  role,
                  outlet_id: outletId,
                  phone,
                  self_registered: 'true',
                },
              },
            });
            if (signUpErr && /already|exists|registered/i.test(signUpErr.message)) {
              return res.status(409).json({ error: `Email '${email}' sudah terdaftar.` });
            }
            if (!signUpErr && signUpData?.user?.id) {
              supabaseUserId = signUpData.user.id;
            }
          }
        } catch {
          // Continue with local pending queue if Supabase unreachable
        }
      }

      const user = await store.registerAccount({
        user_id: supabaseUserId,
        email,
        full_name: fullName,
        password,
        role,
        outlet_id: outletId,
        phone,
      });

      realtime.broadcastDataChange(
        'users',
        'registration_requested',
        {
          userId: user.user_id,
          email: user.email,
          fullName: user.full_name,
          roles: user.roles,
          requestId: crypto.randomUUID(),
          ipHash: hashIp(req.ip),
          userAgent: summarizeUserAgent(req.header('User-Agent')),
        },
        `Pengajuan akun baru dari ${user.full_name} (${role}) menunggu persetujuan`
      );

      safeLog('info', 'auth_register_pending', {
        userId: user.user_id,
        requestedRole: role,
        supabaseSynced: Boolean(supabaseUserId),
      });
      return res.status(201).json({
        status: 'pending_approval',
        message:
          'Pengajuan akun berhasil dikirim! Akun Anda akan aktif setelah disetujui oleh Master atau Supervisor.',
        user,
        supabase_synced: Boolean(supabaseUserId),
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/login', authRateLimiter, (req, res) => {
    const identifier =
      typeof req.body?.identifier === 'string'
        ? req.body.identifier
        : typeof req.body?.email === 'string'
          ? req.body.email
          : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!identifier.trim() || !password) {
      return res.status(400).json({ error: 'Email / username dan kata sandi wajib diisi' });
    }
    const blockedStatus = store.checkBlockedLoginStatus(identifier, password);
    if (blockedStatus === 'pending') {
      return res.status(403).json({
        error: 'Pendaftaran akun Anda masih menunggu persetujuan Master / Supervisor.',
      });
    }
    if (blockedStatus === 'rejected') {
      return res.status(403).json({
        error: 'Pengajuan akun Anda ditolak oleh manajemen. Silakan hubungi Master / Supervisor.',
      });
    }
    if (blockedStatus === 'inactive') {
      return res.status(403).json({
        error: 'Akun Anda sedang dinonaktifkan. Hubungi Master perusahaan.',
      });
    }
    const user = store.authenticate(identifier, password);
    if (!user) {
      safeLog('warn', 'auth_login_failed', { ipHash: hashIp(req.ip) });
      // Generic message — never reveals whether email/username exists
      return res.status(401).json({ error: 'Email / username atau kata sandi tidak valid' });
    }
    const token = signSessionToken(user.user_id, user.email);
    safeLog('info', 'auth_login_success', { userId: user.user_id, roles: user.roles });
    return res.json({ token, user });
  });

  app.post('/api/auth/forgot-password', authRateLimiter, (req, res, next) => {
    try {
      const identifier =
        typeof req.body?.email === 'string'
          ? req.body.email
          : typeof req.body?.identifier === 'string'
            ? req.body.identifier
            : '';
      const result = store.requestPasswordReset(identifier);
      safeLog('info', 'auth_forgot_password_requested', {
        userId: result.user_id,
        ipHash: hashIp(req.ip),
      });
      return res.json({
        ok: true,
        email: result.email,
        full_name: result.full_name,
        verification_code: result.code,
        expires_in_minutes: result.expires_in_minutes,
        message: `Kode verifikasi 6 digit telah dibuat untuk ${result.email} dan berlaku selama ${result.expires_in_minutes} menit.`,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/reset-password', authRateLimiter, async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const code = typeof req.body?.code === 'string' ? req.body.code : '';
      const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

      const updated = await store.completePasswordReset({
        email,
        code,
        new_password: newPassword,
      });

      // Best-effort sync to Supabase Auth if service role key is configured
      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
      let supabaseSynced = false;
      if (supabaseUrl && serviceKey) {
        try {
          const sbAdmin = createClient(supabaseUrl, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          const { error: sbErr } = await sbAdmin.auth.admin.updateUserById(updated.user_id, {
            password: newPassword,
          });
          if (!sbErr) supabaseSynced = true;
        } catch {
          // Backend password is already updated and login falls back seamlessly
        }
      }

      safeLog('info', 'auth_password_reset_completed', {
        userId: updated.user_id,
        supabaseSynced,
        ipHash: hashIp(req.ip),
      });

      return res.json({
        ok: true,
        email: updated.email,
        supabase_synced: supabaseSynced,
        message: 'Kata sandi berhasil diperbarui. Silakan masuk menggunakan kata sandi baru Anda.',
      });
    } catch (err) {
      return next(err);
    }
  });

  // Exchange a verified Supabase Auth JWT for an active CheeseOps API session (when Supabase is configured)
  app.post('/api/auth/supabase-session', authRateLimiter, async (req, res) => {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
    const accessToken = typeof req.body?.access_token === 'string' ? req.body.access_token.trim() : '';

    if (!supabaseUrl || !supabaseAnonKey) {
      return res.status(503).json({
        error: 'Supabase Auth belum dikonfigurasi di server (.env: SUPABASE_URL & SUPABASE_ANON_KEY)',
      });
    }
    if (!accessToken) {
      return res.status(400).json({ error: 'Token akses Supabase wajib disertakan' });
    }
    try {
      const sb = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await sb.auth.getUser(accessToken);
      if (error || !data?.user?.email) {
        return res.status(401).json({ error: 'Token sesi Supabase tidak valid atau kedaluwarsa' });
      }

      const sbUser = data.user;
      const sbEmail = data.user.email;
      let activeUser = store.getActiveUserByEmail(sbEmail);

      // Sync profile & roles directly from Supabase DB (profiles + user_roles) when secret key is configured
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
      if (serviceKey) {
        try {
          const sbAdmin = createClient(supabaseUrl, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          const [profRes, rolesRes] = await Promise.all([
            sbAdmin
              .from('profiles')
              .select('user_id, email, full_name, phone, department, bio, avatar_url, outlet_id, is_active')
              .eq('user_id', sbUser.id)
              .maybeSingle(),
            sbAdmin
              .from('user_roles')
              .select('role')
              .eq('user_id', sbUser.id),
          ]);

          if (profRes.data && profRes.data.is_active === false) {
            return res.status(403).json({ error: 'Akun Anda berstatus nonaktif di CheeseOps WMS' });
          }

          const dbRoles = (rolesRes.data ?? [])
            .map((r: { role: string }) => r.role)
            .filter((r): r is AppRole =>
              ['master', 'supervisor', 'admin', 'outlet', 'production', 'warehouse', 'shipping', 'viewer'].includes(r)
            );
          const metaRole = typeof sbUser.user_metadata?.role === 'string' ? sbUser.user_metadata.role : '';
          const resolvedRoles: AppRole[] =
            dbRoles.length > 0
              ? dbRoles
              : activeUser?.roles ??
              (['master', 'supervisor', 'admin', 'outlet'].includes(metaRole)
                ? [metaRole as AppRole]
                : ['admin']);

          activeUser = store.upsertUserFromSupabaseAuth({
            user_id: sbUser.id,
            email: sbEmail,
            full_name:
              profRes.data?.full_name ||
              (typeof sbUser.user_metadata?.full_name === 'string' && sbUser.user_metadata.full_name) ||
              activeUser?.full_name ||
              sbEmail.split('@')[0],
            roles: resolvedRoles,
            outlet_id: profRes.data?.outlet_id ?? activeUser?.outlet_id ?? null,
            phone: profRes.data?.phone ?? activeUser?.phone ?? null,
            department: profRes.data?.department ?? activeUser?.department ?? null,
            bio: profRes.data?.bio ?? activeUser?.bio ?? null,
            avatar_url: profRes.data?.avatar_url ?? activeUser?.avatar_url ?? null,
            is_active: profRes.data?.is_active ?? true,
          });
        } catch {
          // Fall back cleanly to local profile if Supabase tables aren't migrated yet
        }
      }

      if (!activeUser) {
        const metaRole = typeof sbUser.user_metadata?.role === 'string' ? sbUser.user_metadata.role : '';
        const fallbackRole: AppRole = ['master', 'supervisor', 'admin', 'outlet'].includes(metaRole)
          ? (metaRole as AppRole)
          : 'admin';
        activeUser = store.upsertUserFromSupabaseAuth({
          user_id: sbUser.id,
          email: sbEmail,
          full_name:
            (typeof sbUser.user_metadata?.full_name === 'string' && sbUser.user_metadata.full_name) ||
            sbEmail.split('@')[0],
          roles: [fallbackRole],
          outlet_id:
            typeof sbUser.user_metadata?.outlet_id === 'string' ? sbUser.user_metadata.outlet_id : null,
        });
      }

      const token = signSessionToken(activeUser.user_id, activeUser.email);
      safeLog('info', 'auth_supabase_session_success', { userId: activeUser.user_id, roles: activeUser.roles });
      return res.json({ token, user: activeUser });
    } catch {
      return res.status(502).json({ error: 'Gagal memverifikasi sesi dengan Supabase Auth' });
    }
  });

  // =========================================================================
  // AUTH HELPER & MIDDLEWARE FOR ALL PROTECTED /api ROUTES
  // =========================================================================
  const extractToken = (req: Request, allowQueryToken = false): string | null => {
    const header = req.header('Authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (match) return match[1];
    if (allowQueryToken && typeof req.query.token === 'string' && req.query.token.trim()) {
      return req.query.token.trim();
    }
    return null;
  };

  const authenticateRequest = (
    req: Request,
    res: Response,
    next: NextFunction,
    allowQueryToken = false
  ) => {
    const rawToken = extractToken(req, allowQueryToken);
    if (!rawToken) {
      return res.status(401).json({ error: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.' });
    }
    const payload = verifySessionToken(rawToken);
    if (!payload || store.isTokenRevoked(payload.jti)) {
      return res.status(401).json({ error: 'Sesi tidak valid atau sudah berakhir.' });
    }
    const activeUser = store.getActiveUserById(payload.sub);
    if (!activeUser) {
      return res.status(401).json({ error: 'Akun sudah dinonaktifkan.' });
    }
    req.tokenJti = payload.jti;
    req.authCtx = {
      userId: activeUser.user_id,
      email: activeUser.email,
      fullName: activeUser.full_name,
      roles: activeUser.roles,
      outletId: activeUser.outlet_id,
      requestId: req.header('X-Request-Id') || crypto.randomUUID(),
      ipHash: hashIp(req.ip),
      userAgent: summarizeUserAgent(req.header('User-Agent')),
    };
    return next();
  };

  const requireAuth = (req: Request, res: Response, next: NextFunction) =>
    authenticateRequest(req, res, next, false);

  const requireAuthWithQueryToken = (req: Request, res: Response, next: NextFunction) =>
    authenticateRequest(req, res, next, true);

  app.post('/api/auth/logout', requireAuth, (req, res) => {
    if (req.tokenJti) store.revokeToken(req.tokenJti);
    if (req.authCtx) {
      realtime.disconnectUser(req.authCtx.userId, (iso) =>
        store.setUserLastSeen(req.authCtx!.userId, iso)
      );
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    const user = store.getActiveUserById(req.authCtx!.userId);
    res.json({
      user: user
        ? {
          ...user,
          is_online: realtime.isUserOnline(user.user_id),
          last_seen_at: realtime.getLastSeen(user.user_id) ?? user.last_seen_at,
        }
        : null,
      settings: store.getSettings(),
      unread_chat_count: store.getTotalUnreadChatCount(req.authCtx!.userId),
    });
  });

  // =========================================================================
  // REALTIME SERVER-SENT EVENTS (SSE) STREAM — Live updates + Presence + Chat
  // =========================================================================
  app.get('/api/realtime/stream', requireAuthWithQueryToken, (req, res) => {
    const userId = req.authCtx!.userId;
    const { becameOnline, unregister } = realtime.register(
      userId,
      res,
      store.getAllUserIds(),
      (lastSeenIso) => store.setUserLastSeen(userId, lastSeenIso)
    );

    // When a user comes online, automatically upgrade any offline 'sent' (✓) messages to 'delivered' (✓✓)
    if (becameOnline) {
      const deliveredBatches = store.markMessagesDeliveredForUser(userId);
      for (const batch of deliveredBatches) {
        realtime.sendToUsers([batch.senderId, userId], {
          type: 'chat:status',
          message_ids: batch.messageIds,
          status: 'delivered',
          by_user_id: userId,
          peer_user_id: batch.senderId,
          timestamp: batch.timestamp,
        });
      }
    }

    req.on('close', unregister);
    res.on('close', unregister);
  });

  // =========================================================================
  // USER DIRECTORY & SELF-PROFILE MANAGEMENT (Except Viewer)
  // =========================================================================
  app.get('/api/users/directory', requireAuth, (_req, res) => {
    const data = store.listUserDirectory(
      (uid) => realtime.isUserOnline(uid),
      (uid) => realtime.getLastSeen(uid)
    );
    res.json({ data });
  });

  app.patch('/api/profile/me', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = updateOwnProfileSchema.parse(req.body);
      const updated = await store.updateOwnProfile(req.authCtx!, parsed);
      realtime.broadcastDataChange('profile', 'update_own_profile', req.authCtx!, `${updated.full_name} memperbarui profil`);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  const getIdempotencyKey = (req: Request): string | undefined => {
    const key = req.header('Idempotency-Key')?.trim();
    if (!key) return undefined;
    if (key.length < 16 || key.length > 200) {
      throw new DomainError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key harus 16-200 karakter');
    }
    return key;
  };

  // =========================================================================
  // DASHBOARD
  // =========================================================================
  app.get('/api/dashboard', requireAuth, (req, res) => {
    const summary = store.getDashboardSummary(req.authCtx!, {
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      onlineUsersCount: realtime.getOnlineUserIds().length,
    });
    res.json(summary);
  });

  // =========================================================================
  // OUTLETS
  // =========================================================================
  app.get('/api/outlets', requireAuth, (req, res) => {
    const result = store.listOutlets(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      activeOnly: req.query.activeOnly === 'true',
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 10,
    });
    res.json(result);
  });

  app.post('/api/outlets', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = createOutletSchema.parse(req.body);
      const outlet = await store.createOutlet(req.authCtx!, parsed);
      realtime.broadcastDataChange('outlets', 'create_outlet', req.authCtx!, `Outlet baru ${outlet.code} (${outlet.name})`);
      res.status(201).json(outlet);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/outlets/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      if ('code' in (req.body ?? {})) {
        throw new DomainError(400, 'IMMUTABLE_OUTLET_CODE', 'Kode outlet tidak boleh diubah setelah dibuat');
      }
      const parsed = updateOutletSchema.parse(req.body);
      const outlet = await store.updateOutlet(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('outlets', 'update_outlet', req.authCtx!, `Outlet ${outlet.code} diperbarui`);
      res.json(outlet);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // CATEGORIES & PRODUCTS
  // =========================================================================
  app.get('/api/categories', requireAuth, (req, res) => {
    res.json({ data: store.listCategories(req.authCtx!) });
  });

  app.post('/api/categories', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      if (name.trim().length < 2) {
        throw new DomainError(400, 'INVALID_NAME', 'Nama kategori minimal 2 karakter');
      }
      const cat = await store.createCategory(req.authCtx!, name);
      realtime.broadcastDataChange('products', 'create_category', req.authCtx!, `Kategori baru ${cat.name}`);
      res.status(201).json(cat);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/products', requireAuth, (req, res) => {
    const result = store.listProducts(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      activeOnly: req.query.activeOnly === 'true',
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 10,
    });
    res.json(result);
  });

  app.post('/api/products', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = createProductSchema.parse(req.body);
      const product = await store.createProduct(req.authCtx!, parsed);
      realtime.broadcastDataChange('products', 'create_product', req.authCtx!, `Produk baru ${product.name}`);
      res.status(201).json(product);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/products/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = updateProductSchema.parse(req.body);
      const product = await store.updateProduct(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('products', 'update_product', req.authCtx!, `Produk ${product.name} diperbarui`);
      res.json(product);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // ORDERS (PO)
  // =========================================================================
  app.get('/api/orders', requireAuth, (req, res) => {
    const result = store.listOrders(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
      status: (typeof req.query.status === 'string' ? req.query.status : '') as OrderOperationalStatus | '',
      view: (typeof req.query.view === 'string' ? req.query.view : 'all') as 'active' | 'archived' | 'cancelled' | 'all',
      createdBy: typeof req.query.createdBy === 'string' ? req.query.createdBy : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 10,
    });
    res.json(result);
  });

  app.get('/api/orders/:id', requireAuth, (req, res, next) => {
    try {
      res.json(store.getOrderById(req.authCtx!, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = createOrderSchema.parse(req.body);
      const order = await store.createOrder(req.authCtx!, parsed, getIdempotencyKey(req));
      realtime.broadcastDataChange('orders', 'create_order', req.authCtx!, `PO baru ${order.order_no} (${order.outlet_code})`);
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/orders/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = updateOrderSchema.parse(req.body);
      const order = await store.updateOrder(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('orders', 'update_order', req.authCtx!, `PO ${order.order_no} diperbarui`);
      res.json(order);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = cancelDocumentSchema.parse(req.body);
      const order = await store.cancelOrder(req.authCtx!, String(req.params.id), parsed.reason);
      realtime.broadcastDataChange('orders', 'cancel_order', req.authCtx!, `PO ${order.order_no} dibatalkan`);
      res.json(order);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/orders/:id/fulfill-from-stock', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = fulfillOrderFromStockSchema.parse(req.body);
      const order = await store.fulfillOrderFromStock(
        req.authCtx!,
        String(req.params.id),
        parsed,
        getIdempotencyKey(req)
      );
      realtime.broadcastDataChange(
        'orders',
        'fulfill_order_from_stock',
        req.authCtx!,
        `PO ${order.order_no} dipenuhi dari stok gudang (${order.status})`
      );
      realtime.broadcastDataChange('inventory', 'fulfill_order_from_stock', req.authCtx!, `Alokasi stok bebas ke ${order.order_no}`);
      realtime.broadcastDataChange('production', 'fulfill_order_from_stock', req.authCtx!, `Kebutuhan produksi ${order.order_no} diperbarui`);
      res.json(order);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // PRODUCTION BATCHES
  // =========================================================================
  app.get('/api/production-batches', requireAuth, (req, res) => {
    const rawQc = typeof req.query.qcFilter === 'string' ? req.query.qcFilter : 'all';
    const qcFilter: 'all' | 'good' | 'reject' =
      rawQc === 'good' || rawQc === 'reject' ? rawQc : 'all';
    const result = store.listProductionBatches(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      createdBy: typeof req.query.createdBy === 'string' ? req.query.createdBy : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      qcFilter,
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 10,
    });
    res.json(result);
  });

  app.post('/api/production-batches', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = postProductionBatchSchema.parse(req.body);
      const batch = await store.postProductionBatch(req.authCtx!, parsed, getIdempotencyKey(req));
      realtime.broadcastDataChange('production', 'post_production_batch', req.authCtx!, `Batch produksi ${batch.batch_no} diposting`);
      realtime.broadcastDataChange('inventory', 'production_good', req.authCtx!, `Stok masuk dari ${batch.batch_no}`);
      realtime.broadcastDataChange('raw_materials', 'production_usage', req.authCtx!, `Bahan baku terpotong oleh ${batch.batch_no}`);
      res.status(201).json(batch);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/production-batches/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = masterUpdateBatchSchema.parse(req.body);
      const batch = await store.masterUpdateProductionBatch(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('production', 'master_update_production_batch', req.authCtx!, `Batch ${batch.batch_no} diperbarui`);
      realtime.broadcastDataChange('inventory', 'master_batch_edit', req.authCtx!, `Koreksi stok dari ${batch.batch_no}`);
      realtime.broadcastDataChange('raw_materials', 'production_usage_update', req.authCtx!, `Pemakaian bahan baku disinkronkan ulang (${batch.batch_no})`);
      res.json(batch);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/production-batches/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const result = await store.voidProductionBatch(req.authCtx!, String(req.params.id), reason);
      realtime.broadcastDataChange('production', 'void_production_batch', req.authCtx!, `Batch ${result.batch_no} dihapus`);
      realtime.broadcastDataChange('inventory', 'void_production_batch', req.authCtx!, `Stok disesuaikan setelah hapus ${result.batch_no}`);
      realtime.broadcastDataChange('raw_materials', 'production_usage_void', req.authCtx!, `Bahan baku dikembalikan dari hapus ${result.batch_no}`);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // INVENTORY LEDGER & ADJUSTMENTS
  // =========================================================================
  app.get('/api/inventory/balances', requireAuth, (req, res) => {
    const result = store.getInventoryBalances(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 10,
    });
    res.json(result);
  });

  app.get('/api/inventory/movements', requireAuth, (req, res) => {
    const result = store.listInventoryMovements(req.authCtx!, {
      productId: typeof req.query.productId === 'string' ? req.query.productId : undefined,
      movementType: (typeof req.query.movementType === 'string' ? req.query.movementType : '') as InventoryMovementType | '',
      createdBy: typeof req.query.createdBy === 'string' ? req.query.createdBy : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 10,
    });
    res.json(result);
  });

  app.post('/api/inventory/adjustments', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = adjustInventorySchema.parse(req.body);
      const result = await store.adjustInventory(req.authCtx!, parsed, getIdempotencyKey(req));
      realtime.broadcastDataChange('inventory', 'adjust_inventory', req.authCtx!, `Adjustment stok ${result.movement.product_name} (${result.movement.qty_delta > 0 ? '+' : ''}${result.movement.qty_delta})`);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // SHIPMENTS (SURAT JALAN / SJ)
  // =========================================================================
  app.get('/api/shipments', requireAuth, (req, res) => {
    const rawView = typeof req.query.view === 'string' ? req.query.view : undefined;
    const view =
      rawView === 'active' ||
        rawView === 'archived' ||
        rawView === 'archived_delivered' ||
        rawView === 'archived_cancelled' ||
        rawView === 'all'
        ? rawView
        : undefined;
    const result = store.listShipments(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
      status: (typeof req.query.status === 'string' ? req.query.status : '') as ShipmentStatus | '',
      view,
      createdBy: typeof req.query.createdBy === 'string' ? req.query.createdBy : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 10,
    });
    res.json(result);
  });

  app.get('/api/shipments/:id', requireAuth, (req, res, next) => {
    try {
      res.json(store.getShipmentById(req.authCtx!, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/shipments/:id/pdf', requireAuth, async (req, res, next) => {
    try {
      const sj = store.getShipmentById(req.authCtx!, String(req.params.id));
      const settings = store.getSettings();
      const pdfBuf = await buildShipmentPdfBuffer(
        sj,
        settings.company_name || 'Jakarta Cheese Factory',
        formatJakartaDateTime(new Date().toISOString())
      );
      const safeFileNo = sj.shipment_no.replace(/[^a-zA-Z0-9_-]/g, '-');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileNo}.pdf"`);
      res.send(pdfBuf);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/shipments/:id/draft', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = updateDraftShipmentSchema.parse(req.body);
      const sj = await store.updateDraftShipment(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange(
        'shipments',
        'update_draft_shipment',
        req.authCtx!,
        parsed.dispatch_immediately
          ? `Draft ${sj.shipment_no} diperbarui & langsung di-dispatch`
          : `Draft ${sj.shipment_no} diperbarui`
      );
      if (parsed.dispatch_immediately) {
        realtime.broadcastDataChange('inventory', 'shipment', req.authCtx!, `Stok terpotong via ${sj.shipment_no}`);
        realtime.broadcastDataChange('orders', 'dispatch_shipment', req.authCtx!, `Progress PO diperbarui (${sj.shipment_no})`);
      }
      res.json(sj);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/shipments', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = createShipmentSchema.parse(req.body);
      const shipment = await store.createShipment(req.authCtx!, parsed, getIdempotencyKey(req));
      realtime.broadcastDataChange('shipments', 'create_shipment', req.authCtx!, `Surat Jalan ${shipment.shipment_no} dibuat`);
      if (parsed.dispatch_immediately) {
        realtime.broadcastDataChange('inventory', 'dispatch_shipment', req.authCtx!, `Stok keluar via ${shipment.shipment_no}`);
        realtime.broadcastDataChange('orders', 'dispatch_shipment', req.authCtx!, `Status PO diperbarui via ${shipment.shipment_no}`);
      }
      res.status(201).json(shipment);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/shipments/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = masterUpdateShipmentSchema.parse(req.body);
      const shipment = await store.masterUpdateShipment(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('shipments', 'master_update_shipment', req.authCtx!, `Master memperbarui SJ ${shipment.shipment_no}`);
      res.json(shipment);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/shipments/:id/dispatch', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const shipment = await store.dispatchShipment(
        req.authCtx!,
        String(req.params.id),
        getIdempotencyKey(req)
      );
      realtime.broadcastDataChange('shipments', 'dispatch_shipment', req.authCtx!, `${shipment.shipment_no} telah di-dispatch`);
      realtime.broadcastDataChange('inventory', 'dispatch_shipment', req.authCtx!, `Stok keluar via ${shipment.shipment_no}`);
      realtime.broadcastDataChange('orders', 'dispatch_shipment', req.authCtx!, `Progres pengiriman PO diperbarui`);
      res.json(shipment);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/shipments/:id/deliver', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = markDeliveredSchema.parse(req.body);
      const shipment = await store.markShipmentDelivered(
        req.authCtx!,
        String(req.params.id),
        parsed.received_by_name
      );
      realtime.broadcastDataChange('shipments', 'mark_shipment_delivered', req.authCtx!, `${shipment.shipment_no} diterima oleh ${shipment.received_by_name}`);
      realtime.broadcastDataChange('outlet_inventory', 'receive_shipment', req.authCtx!, `Stok toko ${shipment.outlet_code ?? ''} bertambah dari ${shipment.shipment_no}`);
      res.json(shipment);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/shipments/:id/cancel', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = cancelDocumentSchema.parse(req.body);
      const shipment = await store.cancelShipment(req.authCtx!, String(req.params.id), parsed.reason);
      realtime.broadcastDataChange('shipments', 'cancel_shipment', req.authCtx!, `${shipment.shipment_no} dibatalkan`);
      realtime.broadcastDataChange('inventory', 'cancel_shipment', req.authCtx!, `Pembalik stok jika SJ sudah dispatch`);
      res.json(shipment);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // REPORTS (Standard + Master Comprehensive) & SAFE CSV EXPORT
  // =========================================================================
  app.get('/api/reports', requireAuth, (req, res, next) => {
    try {
      const today = getJakartaDateParts().isoDate;
      const type = String(req.query.type || 'orders');
      const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : `${today.slice(0, 7)}-01`;
      const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : today;

      if (['master_executive', 'master_users', 'master_feed', 'master_branches'].includes(type)) {
        const data = store.getMasterReportData(
          req.authCtx!,
          {
            type: type as 'master_executive' | 'master_users' | 'master_feed' | 'master_branches',
            dateFrom,
            dateTo,
            createdBy: typeof req.query.createdBy === 'string' ? req.query.createdBy : undefined,
          },
          (uid) => realtime.isUserOnline(uid),
          (uid) => realtime.getLastSeen(uid)
        );
        return res.json(data);
      }

      if (!['orders', 'production', 'inventory', 'shipments'].includes(type)) {
        throw new DomainError(400, 'INVALID_REPORT_TYPE', 'Jenis laporan tidak valid');
      }
      const data = store.getReportData(req.authCtx!, {
        type: type as 'orders' | 'production' | 'inventory' | 'shipments',
        dateFrom,
        dateTo,
        timeFrom: typeof req.query.timeFrom === 'string' && req.query.timeFrom ? req.query.timeFrom : undefined,
        timeTo: typeof req.query.timeTo === 'string' && req.query.timeTo ? req.query.timeTo : undefined,
      });
      return res.json(data);
    } catch (err) {
      return next(err);
    }
  });

  // Entity edit history (clickable from AuthorBadge)
  app.get('/api/edit-history', requireAuth, (req, res, next) => {
    try {
      const entityTable = typeof req.query.entityTable === 'string' ? req.query.entityTable : '';
      const entityId = typeof req.query.entityId === 'string' ? req.query.entityId : '';
      if (!entityTable || !entityId) {
        throw new DomainError(400, 'INVALID_PARAMS', 'entityTable dan entityId wajib diisi');
      }
      res.json({ data: store.getEntityEditHistory(req.authCtx!, entityTable, entityId) });
    } catch (err) {
      next(err);
    }
  });

  // Direct Dashboard Analytics PDF download
  app.get('/api/dashboard/pdf', requireAuth, async (req, res, next) => {
    try {
      const today = getJakartaDateParts().isoDate;
      const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : `${today.slice(0, 7)}-01`;
      const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : today;
      const paperSize = (typeof req.query.paperSize === 'string' ? req.query.paperSize : 'A4_LANDSCAPE') as PdfPaperSize;
      const dash = store.getDashboardSummary(req.authCtx!, {
        dateFrom,
        dateTo,
        onlineUsersCount: realtime.getOnlineUserIds().length,
      });
      const settings = store.getSettings();
      const meta = {
        companyName: settings.company_name || 'Jakarta Cheese Factory',
        reportTitle: 'Laporan Ringkasan Dashboard Operasional & Analitik WMS',
        generatedAtWib: formatJakartaDateTime(new Date().toISOString()),
        dateFrom: dash.period_start,
        dateTo: dash.period_end,
        picName: req.authCtx!.fullName,
        picEmail: req.authCtx!.email,
        picRoles: req.authCtx!.roles.join(', '),
      };
      const sheets = [
        {
          id: 'kpi',
          sheetName: 'KPI_Ringkasan',
          title: 'Ringkasan KPI Operasional & Analitik Reject',
          headers: ['Indikator', 'Nilai', 'Keterangan'],
          rows: [
            ['Pesanan Cabang Aktif', dash.active_orders, `Menunggu: ${dash.waiting_production}, Produksi: ${dash.in_production}, Siap Kirim: ${dash.ready_to_ship}, Parsial: ${dash.partial_orders}`],
            ['Total Produksi Bagus', dash.period_good_qty, 'Total output bagus periode'],
            ['Total Reject QC', dash.period_reject_qty, 'Tidak menambah stok gudang'],
            ['Persentase Reject (%)', `${dash.reject_rate_pct}%`, 'Rasio reject terhadap total output produksi'],
            ['Stok Di Bawah Batas Aman', dash.low_stock_count + dash.out_of_stock_count, `Menipis: ${dash.low_stock_count} SKU, Habis: ${dash.out_of_stock_count} SKU`],
            ['Pengiriman Hari Ini', dash.shipped_today, 'Surat Jalan dispatched / delivered hari ini'],
            ...(dash.loss_report
              ? [
                  [
                    'Total Kerugian Periode (HPP Hari Kejadian)',
                    formatIdr(dash.loss_report.total_loss_idr),
                    `Reject QC: ${formatIdr(dash.loss_report.production_reject_loss_idr)} | Susut Bahan: ${formatIdr(dash.loss_report.raw_material_loss_idr)} | Hilang/Rusak Cabang & Gudang: ${formatIdr(dash.loss_report.branch_and_warehouse_loss_idr)}`,
                  ],
                ]
              : []),
          ],
        },
        ...(dash.loss_report
          ? [
              {
                id: 'loss_audit',
                sheetName: 'Laporan_Kerugian_HPP',
                title: 'Laporan Kerugian & Audit Kehilangan / Reject (Berdasarkan HPP di Hari Kejadian)',
                headers: [
                  'Tanggal & Jam',
                  'Kategori',
                  'Lokasi & Ref',
                  'Barang / Bahan',
                  'Qty',
                  'HPP Hari Itu',
                  'Total Rugi (Rp)',
                  'Alasan & PIC',
                ],
                rows: [
                  ...dash.loss_report.events.map((ev) => [
                    `${ev.event_date} ${ev.event_time_wib}`,
                    ev.source_label,
                    `${ev.location} (${ev.ref_no})`,
                    ev.item_name,
                    `${ev.qty_lost} ${ev.unit}`,
                    `${formatIdr(ev.hpp_unit_on_date_idr)}/${ev.unit}`,
                    formatIdr(ev.loss_value_idr),
                    `${ev.reason || '-'} — ${ev.pic_name}`,
                  ]),
                  [
                    'TOTAL',
                    `${dash.loss_report.total_events} Kejadian`,
                    '-',
                    'Akumulasi Kerugian Periode',
                    '-',
                    '-',
                    formatIdr(dash.loss_report.total_loss_idr),
                    'Master & Supervisor',
                  ],
                ],
              },
            ]
          : []),
        {
          id: 'trend',
          sheetName: 'Tren_Harian',
          title: 'Tren Harian: PO Dipesan vs Produksi Bagus vs Reject',
          headers: ['Tanggal', 'PO Dipesan', 'Produksi Bagus', 'Reject QC', 'Rasio Reject (%)'],
          rows: dash.daily_trend.map((d) => {
            const tot = d.good_qty + d.reject_qty;
            const rPct = tot > 0 ? Math.round((d.reject_qty / tot) * 1000) / 10 : 0;
            return [d.label, d.ordered_qty, d.good_qty, d.reject_qty, `${rPct}%`];
          }),
        },
        {
          id: 'plan',
          sheetName: 'Plan_Produksi',
          title: 'Plan Produksi Berdasarkan PO Aktif (% Pencapaian)',
          headers: ['SKU', 'Nama Barang', 'Jumlah PO', 'Kebutuhan PO', 'Tercapai', 'Sisa Produksi', '% Tercapai'],
          rows: dash.production_plan.map((p) => [
            p.sku ?? '-',
            p.product_name,
            p.po_count,
            `${p.ordered_qty} ${p.base_unit}`,
            p.achieved_qty,
            p.remaining_qty,
            `${p.achievement_pct}%`,
          ]),
        },
        {
          id: 'low_stock',
          sheetName: 'Batas_Aman',
          title: 'Daftar Barang Di Bawah Batas Aman (Safety Stock)',
          headers: ['SKU', 'Nama Barang', 'Stok Fisik', 'Stok Bebas', 'In-Transit', 'Batas Aman', 'Status'],
          rows: dash.low_stock_items.map((b) => [
            b.sku ?? '-',
            b.product_name,
            b.on_hand,
            b.free_stock,
            b.in_transit_qty,
            b.minimum_stock,
            b.status,
          ]),
        },
      ];
      const pdfBuf = await buildCorporatePdfBuffer(meta, sheets, paperSize);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="cheeseops-dashboard-${dash.period_start}_${dash.period_end}.pdf"`
      );
      res.send(pdfBuf);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/reports/export', requireAuth, exportRateLimiter, (req, res, next) => {
    try {
      const today = getJakartaDateParts().isoDate;
      const type = String(req.query.type || 'orders');
      const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : `${today.slice(0, 7)}-01`;
      const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : today;

      const allTypes = [
        'orders',
        'production',
        'inventory',
        'shipments',
        'master_executive',
        'master_users',
        'master_feed',
        'master_branches',
      ];
      if (!allTypes.includes(type)) {
        throw new DomainError(400, 'INVALID_REPORT_TYPE', 'Jenis laporan tidak valid');
      }

      // Require export permission for sensitive reports
      if (!req.authCtx!.roles.some((r) => ['master', 'admin', 'supervisor', 'warehouse', 'shipping'].includes(r))) {
        throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin ekspor CSV');
      }

      let csv = '';
      if (['master_executive', 'master_users', 'master_feed', 'master_branches'].includes(type)) {
        const mReport = store.getMasterReportData(
          req.authCtx!,
          {
            type: type as 'master_executive' | 'master_users' | 'master_feed' | 'master_branches',
            dateFrom,
            dateTo,
            createdBy: typeof req.query.createdBy === 'string' ? req.query.createdBy : undefined,
          },
          (uid) => realtime.isUserOnline(uid),
          (uid) => realtime.getLastSeen(uid)
        );
        if (mReport.type === 'master_branches') {
          const rows = (mReport.rows as OutletBranchSummary[]).map((b) => [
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
          ]);
          csv = buildSafeCsv(
            ['Kode Cabang', 'Nama Cabang', 'Daerah', 'Stok Fisik Gudang Cabang', 'Stok In-Transit (Dalam Perjalanan)', 'Penerimaan Pusat (GRN)', 'Penjualan Harian', 'Pengeluaran Non-Penjualan', 'SKU Di Bawah Batas Aman', 'SKU Habis', 'SJ Menunggu ACC', 'PO Aktif'],
            rows
          );
        } else if (mReport.type === 'master_executive') {
          const rows = (mReport.rows as MasterOutletSummaryRow[]).map((r) => [
            r.outlet_code,
            r.outlet_name,
            r.order_count,
            r.total_ordered,
            r.total_allocated,
            r.total_shipped,
            `${r.fulfillment_pct}%`,
          ]);
          csv = buildSafeCsv(
            ['Kode Outlet', 'Nama Outlet', 'Jumlah PO', 'Total Dipesan', 'Total Teralokasi', 'Total Terkirim', 'Rasio Pemenuhan'],
            rows
          );
        } else if (mReport.type === 'master_users') {
          const rows = (mReport.rows as MasterUserActivityRow[]).map((r) => [
            r.full_name,
            r.email,
            r.roles.join(', '),
            r.department ?? '',
            r.is_active ? 'Aktif' : 'Nonaktif',
            r.orders_created,
            r.orders_qty_total,
            r.batches_created,
            r.production_good_qty,
            r.production_reject_qty,
            r.shipments_created,
            r.shipments_qty_total,
            r.adjustments_created,
            r.total_inputs,
          ]);
          csv = buildSafeCsv(
            ['Nama User', 'Email', 'Role', 'Bagian', 'Status', 'PO Dibuat', 'Qty PO', 'Batch Produksi', 'Prod Bagus', 'Prod Reject', 'SJ Dibuat', 'Qty SJ', 'Adjustment', 'Total Input'],
            rows
          );
        } else {
          const rows = (mReport.rows as MasterInputFeedRow[]).map((r) => [
            r.created_at,
            r.module,
            r.ref_no,
            r.business_date,
            r.summary,
            r.actor_name,
            r.actor_role,
            r.updated_by_name ?? '',
          ]);
          csv = buildSafeCsv(
            ['Waktu Input', 'Modul', 'No Referensi', 'Tanggal Bisnis', 'Ringkasan', 'Diinput Oleh', 'Role', 'Terakhir Diedit Oleh'],
            rows
          );
        }
      } else {
        const report = store.getReportData(req.authCtx!, {
          type: type as 'orders' | 'production' | 'inventory' | 'shipments',
          dateFrom,
          dateTo,
        });

        if (report.type === 'orders') {
          const rows = (report.rows as ReturnType<typeof store.listOrders>['data']).map((o) => [
            o.order_no,
            o.order_date,
            o.outlet_code,
            o.outlet_name,
            o.created_by_name ?? '',
            o.status,
            o.total_ordered_qty,
            o.total_allocated_qty,
            o.total_shipped_qty,
            o.total_remaining_production,
            o.total_remaining_ship,
            o.notes ?? '',
          ]);
          csv = buildSafeCsv(
            ['No PO', 'Tanggal PO', 'Kode Outlet', 'Nama Outlet', 'Diinput Oleh', 'Status', 'Dipesan', 'Teralokasi', 'Terkirim', 'Sisa Produksi', 'Sisa Kirim', 'Catatan'],
            rows
          );
        } else if (report.type === 'production') {
          const rows = (report.rows as Array<Record<string, unknown>>).map((r) => [
            r.batch_no,
            r.production_date,
            `${r.production_time ?? ''} WIB`,
            r.pic_name,
            r.created_by_name ?? '',
            r.updated_by_name ?? r.created_by_name ?? '',
            r.product_name,
            r.unit,
            r.good_qty,
            r.reject_qty,
            r.reject_reason,
            r.allocated_qty,
            r.free_stock_qty,
            r.notes,
          ]);
          csv = buildSafeCsv(
            ['No Batch', 'Tanggal', 'Jam Produksi (WIB)', 'PIC Produksi', 'Dibuat Oleh', 'PIC Edit Terakhir', 'Produk', 'Satuan', 'Hasil Bagus', 'Reject', 'Alasan Reject', 'Teralokasi PO', 'Stok Bebas', 'Catatan'],
            rows
          );
        } else if (report.type === 'inventory') {
          const rows = (report.rows as Array<Record<string, unknown>>).map((r) => [
            r.sku ?? '',
            r.product_name,
            r.category_name ?? '',
            r.base_unit,
            r.on_hand,
            r.minimum_stock,
            r.status,
            r.period_opening,
            r.period_production_good,
            r.period_adjustment_in,
            r.period_dispatched,
            r.period_adjustment_out,
          ]);
          csv = buildSafeCsv(
            ['SKU', 'Produk', 'Kategori', 'Satuan', 'Saldo Akhir', 'Min Stok', 'Status', 'Saldo Awal Periode', 'Produksi Bagus', 'Adj/Retur Masuk', 'Dispatch', 'Adj Keluar'],
            rows
          );
        } else {
          const rows = (report.rows as ReturnType<typeof store.listShipments>['data']).map((s) => [
            s.shipment_no,
            s.shipment_date,
            s.outlet_code ?? '',
            s.outlet_name ?? '',
            s.created_by_name ?? '',
            s.status,
            s.order_nos.join('; '),
            s.items.reduce((sum, i) => sum + i.qty, 0),
            s.pic_name_snapshot,
            s.received_by_name ?? '',
            s.additional_notes ?? '',
          ]);
          csv = buildSafeCsv(
            ['No SJ', 'Tanggal Kirim', 'Kode Outlet', 'Outlet Tujuan', 'Diinput Oleh', 'Status', 'Nomor PO Terkait', 'Total Qty', 'PIC Kirim', 'Penerima', 'Catatan'],
            rows
          );
        }
      }

      store.recordExportAudit(req.authCtx!, type, dateFrom, dateTo);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="cheeseops-${type}-${dateFrom}_${dateTo}.csv"`
      );
      res.send(csv);
    } catch (err) {
      next(err);
    }
  });

  // Tab-level PDF / Excel download (accessible by Admin, Supervisor, Master with reports:export)
  app.get('/api/reports/export-tab', requireAuth, async (req, res, next) => {
    try {
      const type = String(req.query.type || 'orders');
      const today = getJakartaDateParts().isoDate;
      const dateFrom = String(req.query.dateFrom || `${today.slice(0, 7)}-01`);
      const dateTo = String(req.query.dateTo || today);
      const timeFrom = req.query.timeFrom ? String(req.query.timeFrom) : undefined;
      const timeTo = req.query.timeTo ? String(req.query.timeTo) : undefined;
      const format = String(req.query.format || 'pdf') === 'excel' ? 'excel' : 'pdf';
      const paperSize = (String(req.query.paperSize || 'A4_LANDSCAPE') as
        | 'A4_PORTRAIT'
        | 'A4_LANDSCAPE'
        | 'F4_LANDSCAPE'
        | 'LETTER_LANDSCAPE');
      const createdBy = req.query.createdBy ? String(req.query.createdBy) : undefined;

      if (
        ![
          'orders',
          'production',
          'inventory',
          'shipments',
          'master_executive',
          'master_branches',
          'master_users',
          'master_feed',
        ].includes(type)
      ) {
        res.status(400).json({ error: 'Jenis laporan tidak valid' });
        return;
      }

      if (!req.authCtx!.roles.some((r) => ['master', 'admin', 'supervisor', 'warehouse', 'shipping'].includes(r))) {
        throw new DomainError(403, 'FORBIDDEN', 'Role Anda tidak memiliki izin unduh laporan');
      }

      const tabTitles: Record<string, string> = {
        orders: 'Rekap Pesanan Cabang (PO)',
        production: 'Laporan Produksi & Quality Control (QC)',
        inventory: 'Rekap Mutasi & Saldo Stok Gudang',
        shipments: 'Rekap Pengiriman & Surat Jalan (SJ)',
        master_executive: 'Ringkasan Eksekutif Master per Cabang',
        master_branches: 'Laporan Stok & Operasional Semua Daerah / Toko',
        master_users: 'Laporan Kinerja Per Akun User',
        master_feed: 'Audit Feed Semua Inputan User',
      };

      const settings = store.getSettings();
      const timeRangeLabel =
        type === 'production' && (timeFrom || timeTo)
          ? `${timeFrom || '00:00'} s/d ${timeTo || '23:59'} WIB`
          : undefined;

      const meta = {
        companyName: settings.company_name || 'Jakarta Cheese Factory',
        reportTitle: tabTitles[type] || 'Laporan Operasional CheeseOps',
        generatedAtWib: formatJakartaDateTime(new Date().toISOString()),
        dateFrom,
        dateTo,
        timeRangeLabel,
        picName: req.authCtx!.fullName,
        picEmail: req.authCtx!.email,
        picRoles: req.authCtx!.roles.join(', '),
      };

      let headers: string[] = [];
      let rows: Array<Array<string | number | null | undefined>> = [];

      if (type.startsWith('master_')) {
        const mReport = store.getMasterReportData(
          req.authCtx!,
          {
            type: type as 'master_executive' | 'master_branches' | 'master_users' | 'master_feed',
            dateFrom,
            dateTo,
            createdBy,
          },
          (uid) => realtime.isUserOnline(uid),
          (uid) => realtime.getLastSeen(uid)
        );
        if (type === 'master_branches') {
          headers = ['Kode', 'Cabang / Daerah', 'Stok Fisik', 'In-Transit', 'Terima GRN', 'Penjualan', 'Non-Sale', 'SJ Pending', 'PO Aktif'];
          rows = (mReport.rows as OutletBranchSummary[]).map((b) => [
            b.outlet_code,
            b.outlet_name,
            b.total_on_hand,
            b.in_transit_qty,
            b.period_received_qty,
            b.period_daily_sales_qty,
            b.period_non_sale_out_qty,
            b.pending_incoming_shipments,
            b.active_orders_count,
          ]);
        } else if (type === 'master_executive') {
          headers = ['Kode', 'Nama Outlet', 'Jml PO', 'Dipesan', 'Teralokasi', 'Terkirim', 'Pemenuhan (%)'];
          rows = (mReport.rows as MasterOutletSummaryRow[]).map((r) => [
            r.outlet_code,
            r.outlet_name,
            r.order_count,
            r.total_ordered,
            r.total_allocated,
            r.total_shipped,
            `${r.fulfillment_pct}%`,
          ]);
        } else if (type === 'master_users') {
          headers = ['Nama User', 'Role', 'PO', 'Batch Prod', 'Bagus', 'Reject', 'SJ', 'Total Input'];
          rows = (mReport.rows as MasterUserActivityRow[]).map((u) => [
            u.full_name,
            u.roles.join(', '),
            u.orders_created,
            u.batches_created,
            u.production_good_qty,
            u.production_reject_qty,
            u.shipments_created,
            u.total_inputs,
          ]);
        } else {
          headers = ['Waktu Input', 'Modul', 'No Referensi', 'Ringkasan', 'Diinput Oleh', 'Edit Terakhir'];
          rows = (mReport.rows as MasterInputFeedRow[]).map((r) => [
            formatJakartaDateTime(r.created_at),
            r.module,
            r.ref_no,
            r.summary,
            r.actor_name,
            r.updated_by_name ?? r.actor_name,
          ]);
        }
      } else {
        const report = store.getReportData(req.authCtx!, {
          type: type as 'orders' | 'production' | 'inventory' | 'shipments',
          dateFrom,
          dateTo,
          timeFrom,
          timeTo,
        });
        if (report.type === 'orders') {
          headers = ['No PO', 'Tanggal', 'Outlet', 'Status', 'Pesan', 'Alokasi', 'Terkirim', 'Sisa Kirim', 'Diinput Oleh'];
          rows = (report.rows as ReturnType<typeof store.listOrders>['data']).map((o) => [
            o.order_no,
            o.order_date,
            `${o.outlet_code} - ${o.outlet_name}`,
            o.status,
            o.total_ordered_qty,
            o.total_allocated_qty,
            o.total_shipped_qty,
            o.total_remaining_ship,
            o.created_by_name ?? '',
          ]);
        } else if (report.type === 'production') {
          const prodRows = report.rows as Array<Record<string, unknown>>;
          headers = ['No Batch', 'Tanggal', 'Jam (WIB)', 'Produk', 'Bagus', 'Reject', 'Alasan Reject', 'Alokasi PO', 'Stok Bebas', 'PIC'];
          rows = prodRows.map((r) => [
            String(r.batch_no ?? ''),
            String(r.production_date ?? ''),
            `${String(r.production_time ?? '07:00')} WIB`,
            String(r.product_name ?? ''),
            Number(r.good_qty ?? 0),
            Number(r.reject_qty ?? 0),
            String(r.reject_reason ?? ''),
            Number(r.allocated_qty ?? 0),
            Number(r.free_stock_qty ?? 0),
            String(r.pic_name ?? ''),
          ]);
          const totGood = Number(report.totals.total_good ?? 0);
          const totRej = Number(report.totals.total_reject ?? 0);
          const rejPct = Number(report.totals.reject_rate_pct ?? 0);
          rows.push([
            'TOTAL OUTPUT',
            `${dateFrom} s/d ${dateTo}`,
            timeRangeLabel || 'Semua Jam',
            `${prodRows.length} item batch (Total: ${totGood + totRej})`,
            totGood,
            totRej,
            `Reject: ${rejPct}%`,
            prodRows.reduce((s, r) => s + Number(r.allocated_qty ?? 0), 0),
            prodRows.reduce((s, r) => s + Number(r.free_stock_qty ?? 0), 0),
            '',
          ]);
        } else if (report.type === 'inventory') {
          headers = ['SKU', 'Produk', 'Satuan', 'Saldo Awal', 'Prod +', 'Adj +', 'Dispatch -', 'Adj -', 'Saldo Akhir', 'Status'];
          rows = (report.rows as Array<Record<string, unknown>>).map((r) => [
            String(r.sku ?? ''),
            String(r.product_name ?? ''),
            String(r.base_unit ?? ''),
            Number(r.period_opening ?? 0),
            Number(r.period_production_good ?? 0),
            Number(r.period_adjustment_in ?? 0),
            Number(r.period_dispatched ?? 0),
            Number(r.period_adjustment_out ?? 0),
            Number(r.on_hand ?? 0),
            String(r.status ?? ''),
          ]);
        } else {
          headers = ['No SJ', 'Tanggal', 'Outlet', 'Status', 'PO Terkait', 'Total Qty', 'PIC Kirim', 'Penerima'];
          rows = (report.rows as ReturnType<typeof store.listShipments>['data']).map((s) => [
            s.shipment_no,
            s.shipment_date,
            `${s.outlet_code ?? ''} - ${s.outlet_name ?? ''}`,
            s.status,
            s.order_nos.join(', '),
            s.items.reduce((sum, i) => sum + i.qty, 0),
            s.pic_name_snapshot,
            s.received_by_name ?? 'Belum ACC',
          ]);
        }
      }

      const sheets = [
        {
          id: type,
          sheetName: type.slice(0, 28),
          title: tabTitles[type] || type,
          headers,
          rows,
        },
      ];

      store.recordExportAudit(req.authCtx!, `${type}_${format}`, dateFrom, dateTo);

      if (format === 'excel') {
        const xml = buildExcelXmlWorkbook(meta, sheets);
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cheeseops-${type}-${dateFrom}_${dateTo}.xls"`
        );
        res.send(xml);
      } else {
        const pdfBuf = await buildCorporatePdfBuffer(meta, sheets, paperSize);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cheeseops-${type}-${dateFrom}_${dateTo}.pdf"`
        );
        res.send(pdfBuf);
      }
    } catch (err) {
      next(err);
    }
  });

  // Master & Supervisor: Multi-dataset full database report export (PDF, Excel multi-sheet, or CSV)
  app.post('/api/reports/export-database', requireAuth, async (req, res, next) => {
    try {
      const parsed = databaseExportRequestSchema.parse(req.body);
      const { meta, sheets } = store.generateDatabaseExportBundle(
        req.authCtx!,
        parsed,
        (uid) => realtime.isUserOnline(uid),
        (uid) => realtime.getLastSeen(uid)
      );
      const stamp = getJakartaDateParts().isoDate;
      if (parsed.format === 'pdf') {
        const pdfBuf = await buildCorporatePdfBuffer(meta, sheets, parsed.paperSize);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cheeseops-laporan-${parsed.dateFrom}_${parsed.dateTo}-${stamp}.pdf"`
        );
        res.send(pdfBuf);
      } else if (parsed.format === 'csv') {
        const csv = buildCombinedCsv(meta, sheets);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cheeseops-database-${parsed.dateFrom}_${parsed.dateTo}-${stamp}.csv"`
        );
        res.send(csv);
      } else {
        const xml = buildExcelXmlWorkbook(meta, sheets);
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cheeseops-database-${parsed.dateFrom}_${parsed.dateTo}-${stamp}.xls"`
        );
        res.send(xml);
      }
    } catch (err) {
      next(err);
    }
  });

  // Preview JSON datasets for interactive Print/Paper-Setup PDF view
  app.post('/api/reports/export-database/preview', requireAuth, (req, res, next) => {
    try {
      const parsed = databaseExportRequestSchema.parse(req.body);
      const { meta, sheets } = store.generateDatabaseExportBundle(
        req.authCtx!,
        parsed,
        (uid) => realtime.isUserOnline(uid),
        (uid) => realtime.getLastSeen(uid)
      );
      res.json({ meta, sheets });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/reports/download-history', requireAuth, (req, res, next) => {
    try {
      res.json({ data: store.listReportDownloadHistory(req.authCtx!) });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // COURIERS / MASTER PENGIRIM (Dropdown Surat Jalan, diatur di Pengaturan)
  // =========================================================================
  app.get('/api/couriers', requireAuth, (req, res, next) => {
    try {
      const includeInactive = req.query.includeInactive === 'true';
      res.json({ data: store.listCouriers(req.authCtx!, includeInactive) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/couriers', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = createCourierSchema.parse(req.body);
      const courier = store.createCourier(req.authCtx!, parsed);
      realtime.broadcastDataChange('couriers', 'create_courier', req.authCtx!, `Pengirim ${courier.name} ditambahkan`);
      res.status(201).json(courier);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/couriers/:id', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = updateCourierSchema.parse(req.body);
      const courier = store.updateCourier(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('couriers', 'update_courier', req.authCtx!, `Pengirim ${courier.name} diperbarui`);
      res.json(courier);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/couriers/:id', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const result = store.deleteCourier(req.authCtx!, String(req.params.id));
      realtime.broadcastDataChange('couriers', 'delete_courier', req.authCtx!, `Pengirim ${result.name} dihapus`);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // RAW MATERIALS (BAHAN BAKU), PURCHASES (AVERAGE COST IDR), BOM & REPORTS
  // =========================================================================
  app.get('/api/raw-materials', requireAuth, (req, res, next) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const includeInactive = req.query.includeInactive === 'true';
      res.json(store.listRawMaterials(req.authCtx!, { search, category, status, includeInactive }));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/raw-materials', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = createRawMaterialSchema.parse(req.body);
      const created = store.createRawMaterial(req.authCtx!, parsed);
      realtime.broadcastDataChange(
        'raw_materials',
        'create_raw_material',
        req.authCtx!,
        `Bahan baku ${created.name} ditambahkan`
      );
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/raw-materials/:id', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = updateRawMaterialSchema.parse(req.body);
      const updated = store.updateRawMaterial(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange(
        'raw_materials',
        'update_raw_material',
        req.authCtx!,
        `Bahan baku ${updated.name} diperbarui`
      );
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/raw-materials/purchases', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = recordRawMaterialPurchaseSchema.parse(req.body);
      const result = store.recordRawMaterialPurchase(req.authCtx!, parsed);
      realtime.broadcastDataChange(
        'raw_materials',
        'purchase_raw_material',
        req.authCtx!,
        `Pembelian ${result.material.name} (${result.purchase.qty} ${result.material.unit})`
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/raw-materials/purchases/batch', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = recordRawMaterialPurchaseBatchSchema.parse(req.body);
      const result = store.recordRawMaterialPurchaseBatch(req.authCtx!, parsed);
      realtime.broadcastDataChange(
        'raw_materials',
        'purchase_raw_material_batch',
        req.authCtx!,
        `Pembelian nota ${result.count} bahan baku (${formatIdr(result.total_cost_idr)})`
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/raw-materials/usage', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = recordRawMaterialUsageSchema.parse(req.body);
      const result = store.recordRawMaterialUsage(req.authCtx!, parsed);
      realtime.broadcastDataChange(
        'raw_materials',
        'usage_raw_material',
        req.authCtx!,
        `Mutasi bahan baku ${result.material.name}`
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/raw-materials/stock-opname', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = rawMaterialStockOpnameSchema.parse(req.body);
      const result = store.recordRawMaterialStockOpname(req.authCtx!, parsed);
      realtime.broadcastDataChange(
        'raw_materials',
        'raw_material_stock_opname',
        req.authCtx!,
        `Stock Opname Bahan Baku (${result.adjusted_count} item disesuaikan)`
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/recipes', requireAuth, (req, res, next) => {
    try {
      res.json({ data: store.listProductRecipes(req.authCtx!) });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/recipes/:productId', requireAuth, mutationRateLimiter, (req, res, next) => {
    try {
      const parsed = saveProductRecipeSchema.parse(req.body);
      const updated = store.saveProductRecipe(req.authCtx!, String(req.params.productId), parsed.items);
      realtime.broadcastDataChange(
        'raw_materials',
        'save_recipe',
        req.authCtx!,
        `Resep bahan baku ${updated.product_name} diperbarui`
      );
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/raw-materials/report', requireAuth, (req, res, next) => {
    try {
      const month = typeof req.query.month === 'string' && req.query.month ? req.query.month : undefined;
      const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : undefined;
      const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : undefined;
      const rawGran = typeof req.query.granularity === 'string' ? req.query.granularity : 'daily';
      const granularity: RawMaterialReportGranularity =
        rawGran === 'weekly' || rawGran === 'monthly' ? rawGran : 'daily';
      res.json(store.getRawMaterialReport(req.authCtx!, { month, dateFrom, dateTo, granularity }));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/raw-materials/report/export', requireAuth, async (req, res, next) => {
    try {
      const month = typeof req.query.month === 'string' && req.query.month ? req.query.month : undefined;
      const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : undefined;
      const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : undefined;
      const rawGran = typeof req.query.granularity === 'string' ? req.query.granularity : 'daily';
      const granularity: RawMaterialReportGranularity =
        rawGran === 'weekly' || rawGran === 'monthly' ? rawGran : 'daily';
      const format = req.query.format === 'excel' ? 'excel' : 'pdf';
      const paperSize = (typeof req.query.paperSize === 'string' ? req.query.paperSize : 'A4_LANDSCAPE') as PdfPaperSize;

      const report = store.getRawMaterialReport(req.authCtx!, { month, dateFrom, dateTo, granularity });
      const settings = store.getSettings();
      const granTitle =
        granularity === 'weekly' ? 'Mingguan' : granularity === 'monthly' ? 'Bulanan' : 'Harian';
      const meta = {
        companyName: settings.company_name || 'Jakarta Cheese Factory',
        reportTitle: `Laporan Matriks Bahan Baku FIFO, SO & Valuasi HPP (${granTitle})`,
        generatedAtWib: formatJakartaDateTime(new Date().toISOString()),
        dateFrom: report.date_from,
        dateTo: report.date_to,
        picName: req.authCtx!.fullName,
        picEmail: req.authCtx!.email,
        picRoles: req.authCtx!.roles.join(', '),
      };
      const sheets = store.buildRawMaterialExportSheets(report, format);

      if (format === 'excel') {
        const xml = buildExcelXmlWorkbook(meta, sheets);
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cheeseops-bahan-baku-${report.date_from}_${report.date_to}.xls"`
        );
        res.send(xml);
      } else {
        const pdfBuf = await buildCorporatePdfBuffer(meta, sheets, paperSize);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="cheeseops-bahan-baku-${report.date_from}_${report.date_to}.pdf"`
        );
        res.send(pdfBuf);
      }
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // REGIONAL BRANCH / STORE PORTAL ENDPOINTS (Scoped strictly to branch user's outlet)
  // =========================================================================
  app.post('/api/outlet/stock-opname', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = outletStockOpnameSchema.parse(req.body);
      const result = await store.recordOutletStockOpname(req.authCtx!, parsed, getIdempotencyKey(req));
      realtime.broadcastDataChange(
        'outlet_inventory',
        'outlet_stock_opname',
        req.authCtx!,
        `Cabang ${result.outlet_code} menyelesaikan Stock Opname (${result.so_ref}, ${result.adjusted_count} SKU disesuaikan)`
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/branches/non-sale-losses', requireAuth, (req, res, next) => {
    try {
      const result = store.listBranchNonSaleLosses(req.authCtx!, {
        outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
        movementType: (typeof req.query.movementType === 'string' ? req.query.movementType : '') as OutletMovementType | '',
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 10,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/outlet/overview', requireAuth, (req, res, next) => {
    try {
      const data = store.getOutletPortalOverview(req.authCtx!, {
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/outlet/inventory', requireAuth, (req, res, next) => {
    try {
      const result = store.getOutletInventoryBalances(req.authCtx!, {
        outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 10,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/outlet/movements', requireAuth, (req, res, next) => {
    try {
      const result = store.listOutletMovements(req.authCtx!, {
        outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        movementType: (typeof req.query.movementType === 'string' ? req.query.movementType : '') as OutletMovementType | '',
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 10,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/outlet/stock-usage', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = outletRecordStockUsageSchema.parse(req.body);
      const result = await store.recordOutletStockUsage(req.authCtx!, parsed, getIdempotencyKey(req));
      realtime.broadcastDataChange(
        'outlet_inventory',
        'outlet_stock_usage',
        req.authCtx!,
        `Cabang ${result.outlet_code} mencatat ${parsed.movement_type === 'daily_sale'
          ? 'penjualan harian'
          : parsed.movement_type === 'opening_store'
            ? 'stok awal cabang'
            : 'mutasi stok toko'
        } (${parsed.items.length} SKU)`
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/outlet/orders', requireAuth, (req, res, next) => {
    try {
      const result = store.listOutletOrders(req.authCtx!, {
        outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: (typeof req.query.status === 'string' ? req.query.status : '') as OrderOperationalStatus | '',
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 10,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/outlet/orders', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = outletRequestOrderSchema.parse(req.body);
      const order = await store.createOutletOrderRequest(req.authCtx!, parsed, getIdempotencyKey(req));
      realtime.broadcastDataChange(
        'orders',
        'outlet_create_order',
        req.authCtx!,
        `Permintaan barang baru dari cabang ${order.outlet_code} (${order.order_no})`
      );
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/outlet/shipments', requireAuth, (req, res, next) => {
    try {
      const result = store.listOutletShipments(req.authCtx!, {
        outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
        status: (typeof req.query.status === 'string' ? req.query.status : '') as ShipmentStatus | '',
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 10,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/outlet/shipments/:id/receive', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = outletReceiveShipmentSchema.parse(req.body);
      const shipment = await store.outletReceiveShipment(
        req.authCtx!,
        String(req.params.id),
        parsed.received_by_name,
        parsed.notes
      );
      realtime.broadcastDataChange(
        'shipments',
        'outlet_receive_shipment',
        req.authCtx!,
        `${shipment.shipment_no} dikonfirmasi diterima cabang ${shipment.outlet_code ?? ''}`
      );
      realtime.broadcastDataChange(
        'orders',
        'outlet_receive_shipment',
        req.authCtx!,
        `Status pelacakan PO cabang ${shipment.outlet_code ?? ''} diperbarui (Diterima)`
      );
      realtime.broadcastDataChange(
        'outlet_inventory',
        'receive_shipment',
        req.authCtx!,
        `Stok toko ${shipment.outlet_code ?? ''} bertambah dari ${shipment.shipment_no}`
      );
      res.json(shipment);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // MASTER / SUPERVISOR: ALL-BRANCHES & CENTRAL WAREHOUSE MONITORING
  // =========================================================================
  app.get('/api/branches/overview', requireAuth, (req, res, next) => {
    try {
      const today = getJakartaDateParts().isoDate;
      const dateFrom =
        typeof req.query.dateFrom === 'string' && req.query.dateFrom
          ? req.query.dateFrom
          : `${today.slice(0, 7)}-01`;
      const dateTo =
        typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : today;
      const overview = store.getMasterBranchOverview(
        req.authCtx!,
        { dateFrom, dateTo },
        (uid) => realtime.isUserOnline(uid),
        (uid) => realtime.getLastSeen(uid)
      );
      res.json(overview);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/branches/:outletId/inventory', requireAuth, (req, res, next) => {
    try {
      const result = store.getOutletInventoryBalances(req.authCtx!, {
        outletId: String(req.params.outletId),
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 10,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/branches/:outletId/movements', requireAuth, (req, res, next) => {
    try {
      const result = store.listOutletMovements(req.authCtx!, {
        outletId: String(req.params.outletId),
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        movementType: (typeof req.query.movementType === 'string' ? req.query.movementType : '') as OutletMovementType | '',
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 10,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // WHATSAPP-STYLE INTERNAL CHAT ENDPOINTS
  // =========================================================================
  app.get('/api/chat/contacts', requireAuth, (req, res, next) => {
    try {
      const contacts = store.listChatContacts(
        req.authCtx!,
        (uid) => realtime.isUserOnline(uid),
        (uid) => realtime.getLastSeen(uid)
      );
      const totalUnread = contacts.reduce((s, c) => s + c.unread_count, 0);
      res.json({ data: contacts, total_unread: totalUnread });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/chat/messages/:peerId', requireAuth, (req, res, next) => {
    try {
      const result = store.listChatMessages(req.authCtx!, String(req.params.peerId), {
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 40,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/chat/messages', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = sendChatMessageSchema.parse(req.body);
      const isRecipientOnline = realtime.isUserOnline(parsed.recipient_id);
      const msg = await store.sendChatMessage(req.authCtx!, parsed, isRecipientOnline);

      // Push instantaneously to both recipient and sender's active tabs
      realtime.sendToUsers([msg.sender_id, msg.recipient_id], {
        type: 'chat:message',
        message: msg,
      });
      res.status(201).json(msg);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/chat/messages/:peerId/read', requireAuth, (req, res, next) => {
    try {
      const result = store.markConversationRead(req.authCtx!, String(req.params.peerId));
      if (result.messageIds.length > 0) {
        realtime.sendToUsers([result.senderId, req.authCtx!.userId], {
          type: 'chat:status',
          message_ids: result.messageIds,
          status: 'read',
          by_user_id: req.authCtx!.userId,
          peer_user_id: result.senderId,
          timestamp: result.timestamp,
        });
      }
      res.json({ ok: true, count: result.messageIds.length });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/chat/typing', requireAuth, (req, res, next) => {
    try {
      const parsed = chatTypingSchema.parse(req.body);
      realtime.sendToUser(parsed.to_user_id, {
        type: 'chat:typing',
        from_user_id: req.authCtx!.userId,
        from_user_name: req.authCtx!.fullName,
        to_user_id: parsed.to_user_id,
        is_typing: parsed.is_typing,
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/chat/messages/:messageId/react', requireAuth, (req, res, next) => {
    try {
      const parsed = chatReactionSchema.parse(req.body);
      const updated = store.toggleChatReaction(req.authCtx!, String(req.params.messageId), parsed.emoji);
      realtime.sendToUsers([updated.sender_id, updated.recipient_id], {
        type: 'chat:reaction',
        message_id: updated.id,
        reactions: updated.reactions,
        sender_id: updated.sender_id,
        recipient_id: updated.recipient_id,
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/chat/files/:fileId', requireAuthWithQueryToken, (req, res, next) => {
    try {
      const file = store.getChatFile(String(req.params.fileId));
      if (!file) {
        throw new DomainError(404, 'FILE_NOT_FOUND', 'Lampiran tidak ditemukan');
      }
      res.setHeader('Content-Type', file.mime_type);
      const disposition =
        req.query.download === '1'
          ? `attachment; filename="${file.file_name}"`
          : `inline; filename="${file.file_name}"`;
      res.setHeader('Content-Disposition', disposition);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(file.buffer);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // MASTER & ADMIN: USERS, ROLES, SETTINGS & AUDIT LOG
  // =========================================================================
  app.get('/api/admin/users', requireAuth, (req, res, next) => {
    try {
      const rawGroup = typeof req.query.group === 'string' ? req.query.group : 'all';
      const group = (rawGroup === 'central' || rawGroup === 'branch' ? rawGroup : 'all') as 'all' | 'central' | 'branch';
      const paged = store.listUsersPaginated(
        req.authCtx!,
        {
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          role: (typeof req.query.role === 'string' ? req.query.role : '') as AppRole | '',
          group,
          page: Number(req.query.page) || 1,
          pageSize: Number(req.query.pageSize) || 10,
        },
        (uid) => realtime.isUserOnline(uid),
        (uid) => realtime.getLastSeen(uid)
      );
      res.json(paged);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/master/users', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = masterCreateUserSchema.parse(req.body);
      const created = await store.masterCreateUser(req.authCtx!, parsed);
      realtime.broadcastDataChange(
        'users',
        'master_create_user',
        req.authCtx!,
        `Akun baru ${created.full_name} berhasil dibuka oleh ${req.authCtx!.fullName}`
      );
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  // Pending Account Registration Approval Queue (Master: all roles; Supervisor: Cabang / Toko)
  app.get('/api/admin/pending-users', requireAuth, (req, res, next) => {
    try {
      res.json({ data: store.listPendingRegistrations(req.authCtx!) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/:id/approve', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const targetId = String(req.params.id);
      const role = typeof req.body?.role === 'string' ? (req.body.role as AppRole) : undefined;
      const outletId =
        typeof req.body?.outlet_id === 'string' && req.body.outlet_id.trim()
          ? req.body.outlet_id.trim()
          : req.body?.outlet_id === null
            ? null
            : undefined;

      const approved = await store.approveRegistration(req.authCtx!, targetId, {
        role,
        outlet_id: outletId,
      });

      // Sync approved status & role to Supabase DB when configured
      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
      if (supabaseUrl && serviceKey) {
        try {
          const sbAdmin = createClient(supabaseUrl, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          await sbAdmin
            .from('profiles')
            .update({
              is_active: true,
              approval_status: 'approved',
              outlet_id: approved.outlet_id,
              department: approved.department,
            })
            .eq('user_id', approved.user_id);
          if (approved.roles[0]) {
            await sbAdmin.from('user_roles').insert({
              user_id: approved.user_id,
              role: approved.roles[0],
              granted_by: req.authCtx!.userId,
            });
          }
        } catch {
          // Non-fatal if Supabase schema hasn't synced this user_id
        }
      }

      realtime.broadcastDataChange(
        'users',
        'approve_user_registration',
        req.authCtx!,
        `Akun ${approved.full_name} disetujui & diaktifkan`
      );
      res.json(approved);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/:id/reject', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const targetId = String(req.params.id);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const rejected = await store.rejectRegistration(req.authCtx!, targetId, reason);

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
      if (supabaseUrl && serviceKey) {
        try {
          const sbAdmin = createClient(supabaseUrl, serviceKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          await sbAdmin
            .from('profiles')
            .update({
              is_active: false,
              approval_status: 'rejected',
              rejection_reason: rejected.rejection_reason,
            })
            .eq('user_id', rejected.user_id);
        } catch {
          // ignore
        }
      }

      realtime.broadcastDataChange(
        'users',
        'reject_user_registration',
        req.authCtx!,
        `Pengajuan akun ${rejected.full_name} ditolak`
      );
      res.json(rejected);
    } catch (err) {
      next(err);
    }
  });

  // Supervisor & Master: Open regional Branch / Store account (strictly role = 'outlet')
  app.post('/api/branch-accounts', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = masterCreateUserSchema.parse({
        ...(req.body ?? {}),
        roles: ['outlet'],
      });
      const created = await store.masterCreateUser(req.authCtx!, {
        ...parsed,
        roles: ['outlet'],
      });
      realtime.broadcastDataChange(
        'users',
        'create_branch_account',
        req.authCtx!,
        `Akun cabang ${created.outlet_code ?? ''} (${created.full_name}) dibuka oleh ${req.authCtx!.fullName}`
      );
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/master/users/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = masterUpdateUserSchema.parse(req.body);
      const updated = await store.masterUpdateUser(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('users', 'master_update_user', req.authCtx!, `Master memperbarui akun ${updated.full_name}`);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/master/users/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim().length >= 3
        ? req.body.reason.trim()
        : 'Penghapusan/penonaktifan akun oleh Master';
      const result = await store.masterDeleteUser(req.authCtx!, String(req.params.id), reason);
      realtime.broadcastDataChange('users', 'master_delete_user', req.authCtx!, `Master menghapus/menonaktifkan akun`);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/:id/roles/grant', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = roleChangeSchema.parse(req.body);
      const updated = await store.grantRole(req.authCtx!, String(req.params.id), parsed.role, parsed.reason);
      realtime.broadcastDataChange('users', 'grant_role', req.authCtx!, `Role ${parsed.role} diberikan ke ${updated.full_name}`);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/users/:id/roles/revoke', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = roleChangeSchema.parse(req.body);
      const updated = await store.revokeRole(req.authCtx!, String(req.params.id), parsed.role, parsed.reason);
      realtime.broadcastDataChange('users', 'revoke_role', req.authCtx!, `Role ${parsed.role} dicabut dari ${updated.full_name}`);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/users/:id/active', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const isActive = Boolean(req.body?.is_active);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
      if (reason.trim().length < 5) {
        throw new DomainError(400, 'REASON_REQUIRED', 'Alasan perubahan status akun minimal 5 karakter');
      }
      const updated = await store.setUserActive(req.authCtx!, String(req.params.id), isActive, reason);
      realtime.broadcastDataChange('users', 'set_user_active', req.authCtx!, `Status akun ${updated.full_name} diubah`);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/settings', requireAuth, (_req, res) => {
    res.json(store.getSettings());
  });

  app.patch('/api/settings', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = updateSettingsSchema.parse(req.body);
      const updated = await store.updateSettings(req.authCtx!, parsed);
      realtime.broadcastDataChange('settings', 'update_app_settings', req.authCtx!, `Pengaturan sistem diperbarui`);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/audit-logs', requireAuth, (req, res, next) => {
    try {
      const result = store.listAuditLogs(req.authCtx!, {
        entityTable: typeof req.query.entityTable === 'string' ? req.query.entityTable : undefined,
        action: typeof req.query.action === 'string' ? req.query.action : undefined,
        actorUserId: typeof req.query.actorUserId === 'string' ? req.query.actorUserId : undefined,
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 15,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // SAFE CENTRAL ERROR HANDLER (Never leaks SQL errors or stack traces)
  // =========================================================================
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {}),
      });
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return res.status(400).json({
        error: first?.message || 'Input tidak valid',
        code: 'VALIDATION_ERROR',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof Error && err.message.includes('CORS')) {
      return res.status(403).json({ error: err.message, code: 'CORS_DENIED' });
    }
    safeLog('error', 'unhandled_api_error', {
      path: req.path,
      method: req.method,
      requestId: req.authCtx?.requestId,
    });
    return res.status(500).json({
      error: 'Terjadi kesalahan internal pada server. Silakan coba lagi atau hubungi admin.',
      code: 'INTERNAL_ERROR',
    });
  });

  return { app, store, realtime };
}

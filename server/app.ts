import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import {
  adjustInventorySchema,
  cancelDocumentSchema,
  chatReactionSchema,
  chatTypingSchema,
  createOrderSchema,
  createOutletSchema,
  createProductSchema,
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
  postProductionBatchSchema,
  roleChangeSchema,
  sendChatMessageSchema,
  updateOrderSchema,
  updateOutletSchema,
  updateOwnProfileSchema,
  updateProductSchema,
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
  ShipmentStatus,
} from '@shared/types.ts';
import { buildSafeCsv, getJakartaDateParts } from '@shared/utils.ts';
import {
  signSessionToken,
  verifySessionToken,
  type AuthenticatedContext,
} from './auth.ts';
import { RealtimeHub } from './realtime.ts';
import { buildCombinedCsv, buildExcelXmlWorkbook } from './exportBuilder.ts';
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

  app.post('/api/auth/login', authRateLimiter, (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) {
      return res.status(400).json({ error: 'Email dan kata sandi wajib diisi' });
    }
    const user = store.authenticate(email, password);
    if (!user) {
      safeLog('warn', 'auth_login_failed', { ipHash: hashIp(req.ip) });
      // Generic message — never reveals whether email exists
      return res.status(401).json({ error: 'Email atau kata sandi tidak valid' });
    }
    const token = signSessionToken(user.user_id, user.email);
    safeLog('info', 'auth_login_success', { userId: user.user_id, roles: user.roles });
    return res.json({ token, user });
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
    const result = store.listProductionBatches(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      createdBy: typeof req.query.createdBy === 'string' ? req.query.createdBy : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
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
      res.status(201).json(batch);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/production-batches/:id', requireAuth, mutationRateLimiter, async (req, res, next) => {
    try {
      const parsed = masterUpdateBatchSchema.parse(req.body);
      const batch = await store.masterUpdateProductionBatch(req.authCtx!, String(req.params.id), parsed);
      realtime.broadcastDataChange('production', 'master_update_production_batch', req.authCtx!, `Master memperbarui batch ${batch.batch_no}`);
      realtime.broadcastDataChange('inventory', 'master_batch_edit', req.authCtx!, `Koreksi stok dari ${batch.batch_no}`);
      res.json(batch);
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
    const result = store.listShipments(req.authCtx!, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      outletId: typeof req.query.outletId === 'string' ? req.query.outletId : undefined,
      status: (typeof req.query.status === 'string' ? req.query.status : '') as ShipmentStatus | '',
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
      });
      return res.json(data);
    } catch (err) {
      return next(err);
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

  // Master & Supervisor: Multi-dataset full database report export (Excel multi-sheet or CSV)
  app.post('/api/reports/export-database', requireAuth, (req, res, next) => {
    try {
      const parsed = databaseExportRequestSchema.parse(req.body);
      const { meta, sheets } = store.generateDatabaseExportBundle(
        req.authCtx!,
        parsed,
        (uid) => realtime.isUserOnline(uid),
        (uid) => realtime.getLastSeen(uid)
      );
      const stamp = getJakartaDateParts().isoDate;
      if (parsed.format === 'csv') {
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

  app.get('/api/reports/download-history', requireAuth, (req, res, next) => {
    try {
      res.json({ data: store.listReportDownloadHistory(req.authCtx!) });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================================
  // REGIONAL BRANCH / STORE PORTAL ENDPOINTS (Scoped strictly to branch user's outlet)
  // =========================================================================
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
        `Cabang ${result.outlet_code} mencatat ${
          parsed.movement_type === 'daily_sale'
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
      const paged = store.listUsersPaginated(
        req.authCtx!,
        {
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          role: (typeof req.query.role === 'string' ? req.query.role : '') as AppRole | '',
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
      realtime.broadcastDataChange('users', 'master_create_user', req.authCtx!, `Akun baru ${created.full_name} ditambahkan oleh Master`);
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

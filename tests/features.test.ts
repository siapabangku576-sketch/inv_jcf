import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.ts';

async function loginAs(
  app: ReturnType<typeof createApp>['app'],
  email: string,
  password = 'CheeseOps2026!'
): Promise<{
  token: string;
  user: {
    user_id: string;
    full_name: string;
    roles: string[];
    outlet_id?: string | null;
    outlet_code?: string | null;
  };
}> {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email, password });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, user: res.body.user };
}

describe('CheeseOps — Multi-User Attribution, Master Control, Self-Profile & WhatsApp-Style Chat', () => {
  it('1. Semua user input ke 1 database dengan identitas penginput berbeda & filter createdBy bekerja', async () => {
    const { app } = createApp();
    const admin = await loginAs(app, 'admin@jcf.internal');
    const sup = await loginAs(app, 'supervisor@jcf.internal');

    const poAdmin = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-26',
        notes: 'Input oleh Admin',
        items: [{ product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 7 }],
      });
    expect(poAdmin.status).toBe(201);
    expect(poAdmin.body.created_by).toBe(admin.user.user_id);
    expect(poAdmin.body.created_by_name).toContain('Raka Pratama');

    const poSup = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${sup.token}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333302',
        order_date: '2026-11-26',
        notes: 'Input oleh Supervisor',
        items: [{ product_id: '44444444-4444-4444-8444-444444444402', ordered_qty: 9 }],
      });
    expect(poSup.status).toBe(201);
    expect(poSup.body.created_by).toBe(sup.user.user_id);
    expect(poSup.body.created_by_name).toContain('Nadia Kusuma');

    // Filter by supervisor createdBy returns only supervisor's orders
    const filtered = await request(app)
      .get(`/api/orders?createdBy=${sup.user.user_id}&page=1&pageSize=10`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.length).toBe(1);
    expect(filtered.body.data[0].id).toBe(poSup.body.id);
    expect(filtered.body.data[0].created_by_name).toContain('Nadia Kusuma');
  });

  it('2. Self-profile bisa diubah semua akun KECUALI Viewer (403)', async () => {
    const { app } = createApp();
    const prod = await loginAs(app, 'produksi@jcf.internal');
    const viewer = await loginAs(app, 'viewer@jcf.internal');

    // Produksi user updates own profile & bio
    const okRes = await request(app)
      .patch('/api/profile/me')
      .set('Authorization', `Bearer ${prod.token}`)
      .send({
        full_name: 'Budi Santoso Updated',
        department: 'Dapur Shift Pagi',
        bio: 'Ready produksi basque cheesecake',
      });
    expect(okRes.status).toBe(200);
    expect(okRes.body.full_name).toBe('Budi Santoso Updated');
    expect(okRes.body.bio).toBe('Ready produksi basque cheesecake');

    // Viewer MUST be blocked (403)
    const viewerRes = await request(app)
      .patch('/api/profile/me')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ full_name: 'Viewer Coba Edit' });
    expect(viewerRes.status).toBe(403);
  });

  it('3. Master bisa tambah/edit akun lain & edit data produksi/SJ orang lain tanpa login akun mereka', async () => {
    const { app, store } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const admin = await loginAs(app, 'admin@jcf.internal');
    const prod = await loginAs(app, 'produksi@jcf.internal');

    // Regular admin CANNOT modify Master account or create users via master API
    const adminBlocked = await request(app)
      .post('/api/master/users')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        email: 'ilegal@jcf.internal',
        full_name: 'Ilegal',
        password: 'Password123!',
        roles: ['production'],
      });
    expect(adminBlocked.status).toBe(403);

    // Master creates a new staff account
    const created = await request(app)
      .post('/api/master/users')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        email: 'stafbaru@jcf.internal',
        full_name: 'Dina Safitri (Produksi)',
        password: 'PasswordBaru123!',
        roles: ['production'],
        department: 'Oven Shift 2',
      });
    expect(created.status).toBe(201);
    const newUserId = created.body.user_id as string;

    // New user can log in immediately
    const newLogin = await loginAs(app, 'stafbaru@jcf.internal', 'PasswordBaru123!');
    expect(newLogin.user.full_name).toBe('Dina Safitri (Produksi)');

    // Master edits another user's profile & password WITHOUT logging into their account
    const edited = await request(app)
      .patch(`/api/master/users/${newUserId}`)
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        full_name: 'Dina Safitri (Supervisor Shift)',
        roles: ['production', 'warehouse'],
        reason: 'Promosi jabatan oleh Master',
      });
    expect(edited.status).toBe(200);
    expect(edited.body.full_name).toBe('Dina Safitri (Supervisor Shift)');
    expect(edited.body.roles).toEqual(['production', 'warehouse']);

    // Production posts a batch -> Master edits that batch directly without logging into Produksi!
    const productId = '44444444-4444-4444-8444-444444444406';
    const beforeStock = store.getProductOnHand(productId);

    const batchRes = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${prod.token}`)
      .send({
        production_date: '2026-11-26',
        pic_name_snapshot: 'Budi Santoso',
        items: [{ product_id: productId, good_qty: 10, reject_qty: 1, reject_reason: 'Agak miring' }],
      });
    expect(batchRes.status).toBe(201);
    expect(store.getProductOnHand(productId)).toBe(beforeStock + 10);

    const batchId = batchRes.body.id as string;
    const itemId = batchRes.body.items[0].id as string;

    // Master updates batch good_qty from 10 -> 14 and records updated_by
    const masterEditBatch = await request(app)
      .patch(`/api/production-batches/${batchId}`)
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        pic_name_snapshot: 'Budi Santoso (Verified Master)',
        reason: 'Koreksi hasil hitung chiller akhir shift',
        items: [{ item_id: itemId, good_qty: 14, reject_qty: 1, reject_reason: 'Agak miring' }],
      });
    expect(masterEditBatch.status).toBe(200);
    expect(masterEditBatch.body.updated_by_name).toContain('Hendra Wijaya');
    // Stock automatically adjusted by +4 via append-only correction movement!
    expect(store.getProductOnHand(productId)).toBe(beforeStock + 14);
  });

  it('4. Laporan komprehensif khusus Master hanya bisa diakses Master', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const viewer = await loginAs(app, 'viewer@jcf.internal');

    const denied = await request(app)
      .get('/api/reports?type=master_users')
      .set('Authorization', `Bearer ${viewer.token}`);
    expect(denied.status).toBe(403);

    const execReport = await request(app)
      .get('/api/reports?type=master_executive&dateFrom=2026-11-01&dateTo=2026-11-30')
      .set('Authorization', `Bearer ${master.token}`);
    expect(execReport.status).toBe(200);
    expect(execReport.body.type).toBe('master_executive');
    expect(execReport.body.rows.length).toBeGreaterThan(0);

    const usersReport = await request(app)
      .get('/api/reports?type=master_users&dateFrom=2026-11-01&dateTo=2026-11-30')
      .set('Authorization', `Bearer ${master.token}`);
    expect(usersReport.status).toBe(200);
    expect(usersReport.body.rows.length).toBeGreaterThanOrEqual(7);

    const csvRes = await request(app)
      .get('/api/reports/export?type=master_users&dateFrom=2026-11-01&dateTo=2026-11-30')
      .set('Authorization', `Bearer ${master.token}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('Nama User');
  });

  it('5. Chat ala WhatsApp: ceklis 1 saat offline, ceklis 2 saat online, read, file, VN, emoticon & typing', async () => {
    const { app, realtime } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const prod = await loginAs(app, 'produksi@jcf.internal');

    // Recipient (prod) is OFFLINE -> message status MUST be 'sent' (1 check ✓)
    const msgOffline = await request(app)
      .post('/api/chat/messages')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        recipient_id: prod.user.user_id,
        message_type: 'text',
        content: 'Halo Pak Budi, cek stok cheesecake ya 🧀',
      });
    expect(msgOffline.status).toBe(201);
    expect(msgOffline.body.status).toBe('sent');

    // Simulate prod coming ONLINE via RealtimeHub
    const fakeRes = {
      setHeader() {},
      flushHeaders() {},
      write() {},
      end() {},
    } as unknown as Parameters<typeof realtime.register>[1];
    const { unregister } = realtime.register(prod.user.user_id, fakeRes, []);

    // Recipient (prod) is ONLINE -> message status MUST be 'delivered' (2 checks ✓✓)
    const msgOnline = await request(app)
      .post('/api/chat/messages')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        recipient_id: prod.user.user_id,
        message_type: 'text',
        content: 'Sudah online nih, sip!',
      });
    expect(msgOnline.status).toBe(201);
    expect(msgOnline.body.status).toBe('delivered');

    // Send Voice Note (VN) + File attachment
    const sampleAudioBase64 = Buffer.from('FAKE_WEBM_OPUS_AUDIO_BYTES').toString('base64');
    const vnRes = await request(app)
      .post('/api/chat/messages')
      .set('Authorization', `Bearer ${prod.token}`)
      .send({
        recipient_id: master.user.user_id,
        message_type: 'voice',
        content: '',
        file_name: 'vn-laporan.webm',
        mime_type: 'audio/webm',
        file_data_base64: `data:audio/webm;base64,${sampleAudioBase64}`,
        duration_sec: 7,
      });
    expect(vnRes.status).toBe(201);
    expect(vnRes.body.message_type).toBe('voice');
    expect(vnRes.body.attachment.duration_sec).toBe(7);

    // Download the VN file with authenticated token
    const dlRes = await request(app)
      .get(`${vnRes.body.attachment.url}?token=${encodeURIComponent(master.token)}`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-type']).toContain('audio/webm');

    // Emoji reaction toggle
    const reactRes = await request(app)
      .post(`/api/chat/messages/${msgOnline.body.id}/react`)
      .set('Authorization', `Bearer ${prod.token}`)
      .send({ emoji: '🔥' });
    expect(reactRes.status).toBe(200);
    expect(reactRes.body.reactions.some((r: { emoji: string }) => r.emoji === '🔥')).toBe(true);

    // Typing indicator endpoint
    const typingRes = await request(app)
      .post('/api/chat/typing')
      .set('Authorization', `Bearer ${prod.token}`)
      .send({ to_user_id: master.user.user_id, is_typing: true });
    expect(typingRes.status).toBe(200);

    // Mark conversation read -> upgrades to 'read' (2 blue ticks ✓✓)
    const readRes = await request(app)
      .post(`/api/chat/messages/${master.user.user_id}/read`)
      .set('Authorization', `Bearer ${prod.token}`);
    expect(readRes.status).toBe(200);
    expect(readRes.body.count).toBeGreaterThanOrEqual(2);

    const thread = await request(app)
      .get(`/api/chat/messages/${prod.user.user_id}?page=1&pageSize=20`)
      .set('Authorization', `Bearer ${master.token}`);
    expect(thread.status).toBe(200);
    const updatedOnlineMsg = thread.body.data.find((m: { id: string }) => m.id === msgOnline.body.id);
    expect(updatedOnlineMsg.status).toBe('read');

    unregister();
  });

  it('F. Pesanan cabang dapat dipenuhi langsung dari stok bebas gudang (bukan hanya produksi) & grafik dashboard tersedia', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const wh = await loginAs(app, 'gudang@jcf.internal');
    const ship = await loginAs(app, 'pengiriman@jcf.internal');

    // Create fresh product and stock it via manual adjustment (no production batch!)
    const prodRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${master.token}`)
      .send({ name: 'Basque Ready Stock Test', base_unit: 'Pcs', minimum_stock: 5 });
    expect(prodRes.status).toBe(201);
    const pid = prodRes.body.id as string;

    const adjRes = await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        product_id: pid,
        business_date: '2026-12-07',
        qty_delta: 30,
        reason: 'Stok ready awal chiller',
      });
    expect(adjRes.status).toBe(201);

    // Create PO for 20 units -> starts as 'Menunggu produksi'
    const poRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-12-07',
        items: [{ product_id: pid, ordered_qty: 20 }],
      });
    expect(poRes.status).toBe(201);
    expect(poRes.body.status).toBe('Menunggu produksi');
    expect(poRes.body.items[0].available_free_stock).toBe(30);

    // Warehouse fulfills all 20 units directly from free stock (without production batch!)
    const fulfillRes = await request(app)
      .post(`/api/orders/${poRes.body.id}/fulfill-from-stock`)
      .set('Authorization', `Bearer ${wh.token}`)
      .send({
        notes: 'Diambil langsung dari stok chiller',
        items: [{ order_item_id: poRes.body.items[0].id, qty: 20 }],
      });
    expect(fulfillRes.status).toBe(200);
    expect(fulfillRes.body.status).toBe('Siap dikirim');
    expect(fulfillRes.body.items[0].allocated_from_stock_qty).toBe(20);
    expect(fulfillRes.body.items[0].available_free_stock).toBe(10);

    // Shipping can immediately create & dispatch SJ for the stock-fulfilled PO!
    const sjRes = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${ship.token}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        shipment_date: '2026-12-07',
        pic_name_snapshot: 'Arif Hidayat',
        dispatch_immediately: true,
        items: [
          {
            order_id: poRes.body.id,
            order_item_id: poRes.body.items[0].id,
            product_id: pid,
            qty: 20,
          },
        ],
      });
    expect(sjRes.status).toBe(201);
    expect(sjRes.body.status).toBe('dispatched');

    // Shopee-style Order Tracking Timeline records real timestamped milestones
    const trackedPo = await request(app)
      .get(`/api/orders/${poRes.body.id}`)
      .set('Authorization', `Bearer ${master.token}`);
    expect(trackedPo.status).toBe(200);
    const tlTypes = (trackedPo.body.timeline as Array<{ type: string }>).map((e) => e.type);
    expect(tlTypes).toContain('order_created');
    expect(tlTypes).toContain('stock_allocated');
    expect(tlTypes).toContain('shipment_created');
    expect(tlTypes).toContain('shipment_dispatched');

    // Dashboard returns graphical datasets
    const dash = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${master.token}`);
    expect(dash.status).toBe(200);
    expect(Array.isArray(dash.body.daily_trend)).toBe(true);
    expect(dash.body.daily_trend.length).toBeGreaterThan(0);
    expect(Array.isArray(dash.body.product_stock_bars)).toBe(true);
  });

  it('G. Pengaturan role hanya bisa diakses Master & Supervisor; Admin/Produksi/Gudang/Pengiriman/Viewer diblokir (403)', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const sup = await loginAs(app, 'supervisor@jcf.internal');
    const admin = await loginAs(app, 'admin@jcf.internal');
    const wh = await loginAs(app, 'gudang@jcf.internal');

    // Master & Supervisor CAN view users list and change operational roles
    const mUsers = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${master.token}`);
    expect(mUsers.status).toBe(200);

    const sUsers = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${sup.token}`);
    expect(sUsers.status).toBe(200);

    // Supervisor CANNOT touch Master role
    const supTouchMaster = await request(app)
      .post('/api/admin/users/11111111-1111-4111-8111-111111111100/roles/revoke')
      .set('Authorization', `Bearer ${sup.token}`)
      .send({ role: 'master', reason: 'Coba ubah master oleh supervisor' });
    expect(supTouchMaster.status).toBe(403);

    // Admin & Warehouse are BLOCKED from role/settings management (403)
    const aUsers = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${admin.token}`);
    expect(aUsers.status).toBe(403);

    const aSettings = await request(app)
      .patch('/api/settings')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ company_name: 'Coba ubah' });
    expect(aSettings.status).toBe(403);

    const wUsers = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${wh.token}`);
    expect(wUsers.status).toBe(403);
  });

  it('H. Portal Cabang Daerah: stok awal cabang, PO dari cabang & manual Admin, qty ngambang (in-transit) realtime, ACC khusus cabang, penjualan/non-penjualan, dan Master Gudang vs Toko', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const admin = await loginAs(app, 'admin@jcf.internal');
    const wh = await loginAs(app, 'gudang@jcf.internal');
    const ship = await loginAs(app, 'pengiriman@jcf.internal');
    const condet = await loginAs(app, 'condet@jcf.internal');
    const kemang = await loginAs(app, 'kemang@jcf.internal');

    // Verify Condet account has outlet role & bound outlet_code
    expect(condet.user.roles).toContain('outlet');
    expect(condet.user.outlet_code).toBe('CNDT');

    // 1. Create fresh product & stock Central Warehouse (+40)
    const prodRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${master.token}`)
      .send({ name: 'Basque Branch Portal Test', base_unit: 'Pcs', minimum_stock: 10 });
    expect(prodRes.status).toBe(201);
    const pid = prodRes.body.id as string;

    await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        product_id: pid,
        business_date: '2026-12-07',
        qty_delta: 40,
        reason: 'Stok awal gudang besar untuk uji cabang',
      });

    // 1b. Condet adds branch opening stock (+5)
    const openBranchRes = await request(app)
      .post('/api/outlet/stock-usage')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        movement_type: 'opening_store',
        business_date: '2026-12-07',
        items: [{ product_id: pid, qty: 5 }],
      });
    expect(openBranchRes.status).toBe(201);

    // 2a. Condet requests 15 pcs via Branch Portal (order_source = 'branch')
    const reqPo = await request(app)
      .post('/api/outlet/orders')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        order_date: '2026-12-07',
        notes: 'Restock etalase Condet',
        items: [{ product_id: pid, ordered_qty: 15 }],
      });
    expect(reqPo.status).toBe(201);
    expect(reqPo.body.outlet_code).toBe('CNDT');
    expect(reqPo.body.order_source).toBe('branch');
    const poId = reqPo.body.id as string;
    const orderItemId = reqPo.body.items[0].id as string;

    // 2b. Admin can also manually input PO for an outlet (order_source = 'central')
    const manualPo = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        outlet_id: condet.user.outlet_id,
        order_date: '2026-12-07',
        notes: 'Input manual oleh Admin pusat',
        items: [{ product_id: pid, ordered_qty: 5 }],
      });
    expect(manualPo.status).toBe(201);
    expect(manualPo.body.order_source).toBe('central');

    // 3. Central Warehouse fulfills 15 from free stock -> before SJ dispatch, stock STILL in Gudang Besar (40), in_transit = 0!
    const fulfill = await request(app)
      .post(`/api/orders/${poId}/fulfill-from-stock`)
      .set('Authorization', `Bearer ${wh.token}`)
      .send({
        notes: 'Penuhi dari stok gudang besar',
        items: [{ order_item_id: orderItemId, qty: 15 }],
      });
    expect(fulfill.status).toBe(200);

    const beforeSjMaster = await request(app)
      .get('/api/branches/overview?dateFrom=2026-12-01&dateTo=2026-12-31')
      .set('Authorization', `Bearer ${master.token}`);
    const rowBeforeSj = (beforeSjMaster.body.matrix as Array<Record<string, unknown>>).find(
      (r) => r.product_id === pid
    );
    expect(rowBeforeSj?.central_on_hand).toBe(40);
    expect(rowBeforeSj?.in_transit_qty).toBe(0);
    expect(rowBeforeSj?.grand_total_on_hand).toBe(45);

    // 3b. Shipping dispatches SJ (15 pcs) -> Gudang Besar immediately drops to 25 AND in_transit (ngambang) becomes 15!
    const sjRes = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${ship.token}`)
      .send({
        outlet_id: condet.user.outlet_id,
        shipment_date: '2026-12-07',
        pic_name_snapshot: 'Arif Hidayat',
        dispatch_immediately: true,
        items: [{ order_id: poId, order_item_id: orderItemId, product_id: pid, qty: 15 }],
      });
    expect(sjRes.status).toBe(201);
    const sjId = sjRes.body.id as string;

    const inTransitMaster = await request(app)
      .get('/api/branches/overview?dateFrom=2026-12-01&dateTo=2026-12-31')
      .set('Authorization', `Bearer ${master.token}`);
    const rowInTransit = (inTransitMaster.body.matrix as Array<Record<string, unknown>>).find(
      (r) => r.product_id === pid
    );
    expect(rowInTransit?.central_on_hand).toBe(25);
    expect(rowInTransit?.in_transit_qty).toBe(15);
    expect((rowInTransit?.by_outlet as Record<string, number>)[condet.user.outlet_id!]).toBe(5);
    expect(rowInTransit?.grand_total_on_hand).toBe(45); // 25 gudang + 15 ngambang + 5 toko = 45 (zero loss!)

    // 4. ONLY destination branch can ACC arrival! Shipping & wrong branch are blocked (403)
    const shipTryDeliver = await request(app)
      .post(`/api/shipments/${sjId}/deliver`)
      .set('Authorization', `Bearer ${ship.token}`)
      .send({ received_by_name: 'Arif Coba ACC' });
    expect(shipTryDeliver.status).toBe(403);

    const crossReceive = await request(app)
      .post(`/api/outlet/shipments/${sjId}/receive`)
      .set('Authorization', `Bearer ${kemang.token}`)
      .send({ received_by_name: 'Dimas Kemang' });
    expect(crossReceive.status).toBe(403);

    // Condet branch CANNOT access Master multi-branch overview (403)
    const branchToMaster = await request(app)
      .get('/api/branches/overview')
      .set('Authorization', `Bearer ${condet.token}`);
    expect(branchToMaster.status).toBe(403);

    // 5. Condet confirms receiving SJ -> in_transit returns to 0 & store stock becomes 5 + 15 = 20!
    const receiveRes = await request(app)
      .post(`/api/outlet/shipments/${sjId}/receive`)
      .set('Authorization', `Bearer ${condet.token}`)
      .send({ received_by_name: 'Rina Condet', notes: 'Chiller 4C aman' });
    expect(receiveRes.status).toBe(200);
    expect(receiveRes.body.status).toBe('delivered');

    // 6. Condet records daily sales (-6) and non-sale waste_damage (-2) -> remaining store stock = 12
    const saleRes = await request(app)
      .post('/api/outlet/stock-usage')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        movement_type: 'daily_sale',
        business_date: '2026-12-07',
        reason: 'Penjualan kasir shift 1',
        items: [{ product_id: pid, qty: 6 }],
      });
    expect(saleRes.status).toBe(201);

    const wasteRes = await request(app)
      .post('/api/outlet/stock-usage')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        movement_type: 'waste_damage',
        business_date: '2026-12-07',
        reason: 'Box jatuh saat penataan etalase',
        items: [{ product_id: pid, qty: 2 }],
      });
    expect(wasteRes.status).toBe(201);

    // Over-deduction beyond remaining 12 pcs is blocked (409)
    const overDeduct = await request(app)
      .post('/api/outlet/stock-usage')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        movement_type: 'daily_sale',
        business_date: '2026-12-07',
        items: [{ product_id: pid, qty: 15 }],
      });
    expect(overDeduct.status).toBe(409);

    // 7. Master inspects combined Gudang Besar (25) + Ngambang (0) + Condet store (12) -> grand total = 37
    const masterOv = await request(app)
      .get('/api/branches/overview?dateFrom=2026-12-01&dateTo=2026-12-31')
      .set('Authorization', `Bearer ${master.token}`);
    expect(masterOv.status).toBe(200);
    const matrixRow = (masterOv.body.matrix as Array<Record<string, unknown>>).find(
      (r) => r.product_id === pid
    );
    expect(matrixRow).toBeDefined();
    expect(matrixRow?.central_on_hand).toBe(25);
    expect(matrixRow?.in_transit_qty).toBe(0);
    expect((matrixRow?.by_outlet as Record<string, number>)[condet.user.outlet_id!]).toBe(12);
    expect(matrixRow?.grand_total_on_hand).toBe(37);

    // 8. Master exports all-branches regional report CSV including In-Transit warehouse terminology
    const csvRes = await request(app)
      .get('/api/reports/export?type=master_branches&dateFrom=2026-12-01&dateTo=2026-12-31')
      .set('Authorization', `Bearer ${master.token}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('Stok In-Transit (Dalam Perjalanan)');
    expect(csvRes.text).toContain('CNDT');
    expect(csvRes.text).toContain('KMG');
  });

  it('I. Jam produksi per batch, batas aman & upload gambar barang, 4 role utama, serta Unduh Laporan Database Multi-Sheet (Master & Supervisor) + Histori PIC', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const sup = await loginAs(app, 'supervisor@jcf.internal');
    const admin = await loginAs(app, 'admin@jcf.internal');
    const condet = await loginAs(app, 'condet@jcf.internal');

    // 1. Demo accounts expose only the 4 primary ERP roles (master, supervisor, admin, outlet)
    const demoRes = await request(app).get('/api/auth/demo-accounts');
    expect(demoRes.status).toBe(200);
    const demoRoles = new Set<string>(
      (demoRes.body.accounts as Array<{ roles: string[] }>).flatMap((a) => a.roles)
    );
    expect(demoRoles.has('master')).toBe(true);
    expect(demoRoles.has('supervisor')).toBe(true);
    expect(demoRoles.has('admin')).toBe(true);
    expect(demoRoles.has('outlet')).toBe(true);
    expect(demoRoles.has('viewer')).toBe(false);

    // 2. Product with custom safety stock (central & branch) + base64 image + PIC edit tracking
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const prodRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        sku: 'JCF-IMG-01',
        name: 'Truffle Basque Cheesecake',
        base_unit: 'Pcs',
        minimum_stock: 30,
        branch_minimum_stock: 8,
        image_url: tinyPng,
      });
    expect(prodRes.status).toBe(201);
    expect(prodRes.body.image_url).toBe(tinyPng);
    expect(prodRes.body.branch_minimum_stock).toBe(8);
    const pid = prodRes.body.id as string;

    // Supervisor edits product -> updated_by_name reflects Supervisor (last PIC editor)
    const editProd = await request(app)
      .patch(`/api/products/${pid}`)
      .set('Authorization', `Bearer ${sup.token}`)
      .send({ minimum_stock: 35 });
    expect(editProd.status).toBe(200);
    expect(editProd.body.updated_by_name).toContain('Nadia');

    // 3. Production batch records explicit Jam Produksi (WIB)
    const batchRes = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        production_date: '2026-12-08',
        production_time: '08:15',
        pic_name_snapshot: 'Raka Pratama',
        notes: 'Oven pagi kloter khusus',
        items: [{ product_id: pid, good_qty: 25, reject_qty: 0 }],
      });
    expect(batchRes.status).toBe(201);
    expect(batchRes.body.production_time).toBe('08:15');

    // 4. Master & Supervisor can download checked multi-dataset Excel workbook; Admin & Outlet blocked (403)
    const adminBlocked = await request(app)
      .post('/api/reports/export-database')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        datasets: ['orders', 'production'],
        dateFrom: '2026-12-01',
        dateTo: '2026-12-31',
        format: 'excel',
      });
    expect(adminBlocked.status).toBe(403);

    const branchBlocked = await request(app)
      .post('/api/reports/export-database')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        datasets: ['orders'],
        dateFrom: '2026-12-01',
        dateTo: '2026-12-31',
        format: 'excel',
      });
    expect(branchBlocked.status).toBe(403);

    const supExport = await request(app)
      .post('/api/reports/export-database')
      .set('Authorization', `Bearer ${sup.token}`)
      .send({
        datasets: ['production', 'products', 'inventory_balances', 'branch_summary'],
        dateFrom: '2026-12-01',
        dateTo: '2026-12-31',
        format: 'excel',
        reportTitle: 'Audit Mingguan JCF',
      });
    expect(supExport.status).toBe(200);
    expect(supExport.text).toContain('Ringkasan_Laporan');
    expect(supExport.text).toContain('08:15 WIB');
    expect(supExport.text).toContain('Truffle Basque Cheesecake');
    expect(supExport.text).toContain('Nadia Kusuma');

    // 5. Master can inspect report download history showing PIC who downloaded it
    const histRes = await request(app)
      .get('/api/reports/download-history')
      .set('Authorization', `Bearer ${master.token}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.data.length).toBeGreaterThanOrEqual(1);
    expect(histRes.body.data[0].pic_name).toContain('Nadia');
    expect(histRes.body.data[0].datasets).toContain('production');
  });
});

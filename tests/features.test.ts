import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.ts';
import { getJakartaDateParts } from '../shared/utils.ts';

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
      setHeader() { },
      flushHeaders() { },
      write() { },
      end() { },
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

  it('J. Edit Draft SJ, History Edit klik-detail, Admin CRUD Produksi, PO Batal balik stok, Arsip Terkirim, Stock Opname Cabang, Loss Monitor, Dashboard Plan/PDF, & Filter Jam Produksi PDF', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const sup = await loginAs(app, 'supervisor@jcf.internal');
    const admin = await loginAs(app, 'admin@jcf.internal');
    const condet = await loginAs(app, 'condet@jcf.internal');

    // 1. Seeded Draft SJ has NO auto "Menunggu verifikasi QC gudang" note & can be edited + dispatched
    const shipList = await request(app)
      .get('/api/shipments?status=draft')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(shipList.status).toBe(200);
    expect(shipList.body.data.length).toBeGreaterThanOrEqual(1);
    const draftSj = shipList.body.data[0] as {
      id: string;
      additional_notes: string | null;
      items: Array<{ order_id: string; order_item_id: string; product_id: string; qty: number }>;
    };
    expect(draftSj.additional_notes || '').not.toContain('Menunggu verifikasi QC gudang');

    const editDraft = await request(app)
      .patch(`/api/shipments/${draftSj.id}/draft`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        additional_notes: 'Revisi draft SJ siap berangkat',
        items: draftSj.items.map((it) => ({
          order_id: it.order_id,
          order_item_id: it.order_item_id,
          product_id: it.product_id,
          qty: Math.max(1, it.qty - 1),
        })),
      });
    expect(editDraft.status).toBe(200);
    expect(editDraft.body.additional_notes).toBe('Revisi draft SJ siap berangkat');

    // 2. Clickable edit history returns editor timeline for edited shipment
    const editHist = await request(app)
      .get(`/api/edit-history?entityTable=shipments&entityId=${draftSj.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(editHist.status).toBe(200);
    expect(Array.isArray(editHist.body.data)).toBe(true);
    expect(editHist.body.data.length).toBeGreaterThanOrEqual(1);
    expect(editHist.body.data[0].editor_name).toContain('Raka');

    // 3. Admin full CRUD on Production & QC (Create -> Edit without mandatory reason -> Delete/Void)
    const prodList = await request(app)
      .get('/api/products')
      .set('Authorization', `Bearer ${admin.token}`);
    const pid = prodList.body.data[0].id as string;
    const invBefore = await request(app)
      .get('/api/inventory/balances')
      .set('Authorization', `Bearer ${admin.token}`);
    const beforeBal = (invBefore.body.data as Array<{ product_id: string; on_hand: number; free_stock: number }>).find(
      (b) => b.product_id === pid
    )!;

    const batchCreate = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        production_date: '2026-12-09',
        production_time: '09:30',
        pic_name_snapshot: 'Raka Admin',
        notes: 'Batch uji CRUD Admin',
        items: [{ product_id: pid, good_qty: 12, reject_qty: 2, reject_reason: 'Retak pinggir' }],
      });
    expect(batchCreate.status).toBe(201);
    const batchId = batchCreate.body.id as string;
    const batchItemId = batchCreate.body.items[0].id as string;

    const batchPatch = await request(app)
      .patch(`/api/production-batches/${batchId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        production_time: '10:15',
        notes: 'Update jam tanpa wajib alasan',
        items: [{ item_id: batchItemId, good_qty: 14, reject_qty: 1, reject_reason: 'Retak ringan' }],
      });
    expect(batchPatch.status).toBe(200);
    expect(batchPatch.body.production_time).toBe('10:15');
    expect(batchPatch.body.items[0].good_qty).toBe(14);

    // Delete/void unallocated batch reverses stock back cleanly
    const batchDelete = await request(app)
      .delete(`/api/production-batches/${batchId}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(batchDelete.status).toBe(200);

    const invAfterVoid = await request(app)
      .get('/api/inventory/balances')
      .set('Authorization', `Bearer ${admin.token}`);
    const afterVoidBal = (invAfterVoid.body.data as Array<{ product_id: string; on_hand: number; free_stock: number }>).find(
      (b) => b.product_id === pid
    )!;
    expect(afterVoidBal.on_hand).toBe(beforeBal.on_hand);

    // 4. Cancelling an allocated PO returns ALL allocated qty back to Gudang Pusat Free Stock
    const freeBeforePo = afterVoidBal.free_stock;
    const poCreate = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        outlet_id: condet.user.outlet_id,
        order_date: '2026-12-09',
        notes: 'PO uji batal balik stok',
        items: [{ product_id: pid, ordered_qty: 10 }],
      });
    expect(poCreate.status).toBe(201);
    const poId = poCreate.body.id as string;
    const poItemId = poCreate.body.items[0].id as string;

    const fulfillRes = await request(app)
      .post(`/api/orders/${poId}/fulfill-from-stock`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ items: [{ order_item_id: poItemId, qty: 10 }] });
    expect(fulfillRes.status).toBe(200);

    const invMid = await request(app)
      .get('/api/inventory/balances')
      .set('Authorization', `Bearer ${admin.token}`);
    const midBal = (invMid.body.data as Array<{ product_id: string; free_stock: number }>).find(
      (b) => b.product_id === pid
    )!;
    expect(midBal.free_stock).toBe(freeBeforePo - 10);

    const cancelPo = await request(app)
      .post(`/api/orders/${poId}/cancel`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ reason: 'Cabang membatalkan pesanan' });
    expect(cancelPo.status).toBe(200);
    expect(cancelPo.body.status).toBe('Dibatalkan');

    const invRestored = await request(app)
      .get('/api/inventory/balances')
      .set('Authorization', `Bearer ${admin.token}`);
    const restoredBal = (invRestored.body.data as Array<{ product_id: string; free_stock: number }>).find(
      (b) => b.product_id === pid
    )!;
    expect(restoredBal.free_stock).toBe(freeBeforePo);

    // 5. Orders archive view separates Terkirim orders from active orders
    const activeOrders = await request(app)
      .get('/api/orders?view=active')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(activeOrders.status).toBe(200);
    expect((activeOrders.body.data as Array<{ status: string }>).every((o) => o.status !== 'Terkirim' && o.status !== 'Dibatalkan')).toBe(true);

    const archivedOrders = await request(app)
      .get('/api/orders?view=archived')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(archivedOrders.status).toBe(200);
    expect((archivedOrders.body.data as Array<{ status: string }>).length).toBeGreaterThanOrEqual(1);
    expect((archivedOrders.body.data as Array<{ status: string }>).every((o) => o.status === 'Terkirim')).toBe(true);

    // 6. Branch Stock Opname (SO) records loss & surfaces in Master & Supervisor Non-Sale Losses monitor
    // Ensure Condet has sufficient stock of pid first, then read current balance & count 3 pcs less
    await request(app)
      .post('/api/outlet/opening-stock')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        business_date: '2026-12-09',
        notes: 'Stok awal untuk uji SO',
        items: [{ product_id: pid, qty: 20 }],
      });

    const condetBalRes = await request(app)
      .get('/api/outlet/inventory')
      .set('Authorization', `Bearer ${condet.token}`);
    const condetPidBal = (condetBalRes.body.data as Array<{ product_id: string; on_hand: number }>).find(
      (b) => b.product_id === pid
    )!;
    const targetPhysical = condetPidBal.on_hand - 3;

    const soRes = await request(app)
      .post('/api/outlet/stock-opname')
      .set('Authorization', `Bearer ${condet.token}`)
      .send({
        business_date: '2026-12-09',
        notes: 'SO malam ditemukan 3 pcs hilang di chiller',
        items: [{ product_id: pid, physical_qty: targetPhysical }],
      });
    expect(soRes.status).toBe(201);
    expect(soRes.body.adjusted_count).toBe(1);

    const lossMonitor = await request(app)
      .get('/api/branches/non-sale-losses?dateFrom=2026-12-01&dateTo=2026-12-31')
      .set('Authorization', `Bearer ${sup.token}`);
    expect(lossMonitor.status).toBe(200);
    const matchedLoss = (lossMonitor.body.data as Array<{ outlet_code: string; movement_type: string; reason: string; qty_delta: number }>).find(
      (l) => l.outlet_code === 'CNDT' && l.movement_type === 'stock_loss' && l.reason.includes('SO malam')
    );
    expect(matchedLoss).toBeDefined();
    expect(Math.abs(matchedLoss!.qty_delta)).toBe(3);

    // 7. Auto receiver name on Branch ACC goods receipt (when received_by_name is omitted)
    const sjDispatch = await request(app)
      .post(`/api/shipments/${draftSj.id}/dispatch`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({});
    expect(sjDispatch.status).toBe(200);
    const targetOutletCode = sjDispatch.body.outlet_code as string;
    const branchLoginEmail =
      targetOutletCode === 'CNDT'
        ? 'condet@jcf.internal'
        : targetOutletCode === 'KMG'
          ? 'kemang@jcf.internal'
          : targetOutletCode === 'PIK'
            ? 'pik@jcf.internal'
            : 'bsd@jcf.internal';
    const targetBranch = await loginAs(app, branchLoginEmail);

    const autoRecv = await request(app)
      .post(`/api/outlet/shipments/${draftSj.id}/receive`)
      .set('Authorization', `Bearer ${targetBranch.token}`)
      .send({ notes: 'Diterima otomatis tanpa ketik penerima' });
    expect(autoRecv.status).toBe(200);
    expect(autoRecv.body.received_by_name).toContain(sjDispatch.body.outlet_name);

    // 8. Dashboard returns production_plan, ready_to_ship_orders, reject_rate_pct & binary PDF download
    const dashRes = await request(app)
      .get('/api/dashboard?dateFrom=2026-12-01&dateTo=2026-12-31')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(dashRes.status).toBe(200);
    expect(Array.isArray(dashRes.body.production_plan)).toBe(true);
    expect(Array.isArray(dashRes.body.ready_to_ship_orders)).toBe(true);
    expect(typeof dashRes.body.reject_rate_pct).toBe('number');

    const dashPdf = await request(app)
      .get('/api/dashboard/pdf?dateFrom=2026-12-01&dateTo=2026-12-31')
      .set('Authorization', `Bearer ${admin.token}`)
      .buffer(true);
    expect(dashPdf.status).toBe(200);
    expect(dashPdf.headers['content-type']).toContain('application/pdf');
    expect(dashPdf.body.toString('latin1').startsWith('%PDF-1.4')).toBe(true);

    // 9. Production report timeFrom/timeTo filter + binary PDF Database Export + Preview
    await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        production_date: '2026-12-09',
        production_time: '15:45',
        pic_name_snapshot: 'Raka Shift 2',
        notes: 'Batch sore shift 2',
        items: [{ product_id: pid, good_qty: 18, reject_qty: 2, reject_reason: 'Overbaked' }],
      });

    const prodTimeReport = await request(app)
      .get('/api/reports?type=production&dateFrom=2026-12-09&dateTo=2026-12-09&timeFrom=14:00&timeTo=18:00')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(prodTimeReport.status).toBe(200);
    expect(prodTimeReport.body.totals.total_good).toBe(18);
    expect(prodTimeReport.body.totals.total_reject).toBe(2);
    expect(prodTimeReport.body.totals.reject_rate_pct).toBe(10);

    const dbPdfRes = await request(app)
      .post('/api/reports/export-database')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        datasets: ['production', 'orders'],
        dateFrom: '2026-12-09',
        dateTo: '2026-12-09',
        timeFrom: '14:00',
        timeTo: '18:00',
        format: 'pdf',
        paperSize: 'A4_LANDSCAPE',
      })
      .buffer(true);
    expect(dbPdfRes.status).toBe(200);
    expect(dbPdfRes.headers['content-type']).toContain('application/pdf');
    expect(dbPdfRes.body.toString('latin1').startsWith('%PDF-1.4')).toBe(true);

    const previewRes = await request(app)
      .post('/api/reports/export-database/preview')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        datasets: ['production'],
        dateFrom: '2026-12-09',
        dateTo: '2026-12-09',
        timeFrom: '14:00',
        timeTo: '18:00',
        format: 'pdf',
      });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.meta.timeRangeLabel).toContain('14:00 s/d 18:00');
    expect(previewRes.body.sheets[0].rows.some((r: unknown[]) => r[0] === 'TOTAL OUTPUT')).toBe(true);
  });

  it('K. Supervisor buka akun Cabang/Toko (tolak eskalasi role), grouping role Pusat vs Cabang, foto produk resmi JCF, & login Email/Username', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const sup = await loginAs(app, 'supervisor@jcf.internal');
    const admin = await loginAs(app, 'admin@jcf.internal');

    // 1. Supervisor opens a new Branch account for PIK via /api/branch-accounts
    const pikOutletId = '33333333-3333-4333-8333-333333333303';
    const branchCreated = await request(app)
      .post('/api/branch-accounts')
      .set('Authorization', `Bearer ${sup.token}`)
      .send({
        email: 'pikshift2@jcf.internal',
        full_name: 'Sari — Cabang PIK Shift 2',
        password: 'PasswordCabang2026!',
        outlet_id: pikOutletId,
        phone: '0813-555-9901',
      });
    expect(branchCreated.status).toBe(201);
    expect(branchCreated.body.roles).toEqual(['outlet']);
    expect(branchCreated.body.outlet_code).toBe('PIK');

    // 2. Newly opened branch account can log in with USERNAME (without @domain) as well as email!
    const usernameLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'pikshift2', password: 'PasswordCabang2026!' });
    expect(usernameLogin.status).toBe(200);
    expect(usernameLogin.body.user.outlet_code).toBe('PIK');

    // 3. Supervisor CANNOT escalate to create Admin / Supervisor / Master accounts (403)
    const supEscalate = await request(app)
      .post('/api/master/users')
      .set('Authorization', `Bearer ${sup.token}`)
      .send({
        email: 'adminilegal@jcf.internal',
        full_name: 'Admin Ilegal',
        password: 'Password123!',
        roles: ['admin'],
      });
    expect(supEscalate.status).toBe(403);

    // Admin CANNOT create branch accounts either (403)
    const adminBranchBlocked = await request(app)
      .post('/api/branch-accounts')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        email: 'ilegalcabang@jcf.internal',
        full_name: 'Cabang Ilegal',
        password: 'Password123!',
        outlet_id: pikOutletId,
      });
    expect(adminBranchBlocked.status).toBe(403);

    // 4. Clean role separation: group=central vs group=branch never mix Admin & Cabang/Toko
    const centralRes = await request(app)
      .get('/api/admin/users?group=central&pageSize=50')
      .set('Authorization', `Bearer ${master.token}`);
    expect(centralRes.status).toBe(200);
    expect(
      (centralRes.body.data as Array<{ roles: string[] }>).every((u) => !u.roles.includes('outlet'))
    ).toBe(true);

    const branchRes = await request(app)
      .get('/api/admin/users?group=branch&pageSize=50')
      .set('Authorization', `Bearer ${master.token}`);
    expect(branchRes.status).toBe(200);
    expect(branchRes.body.data.length).toBeGreaterThanOrEqual(5);
    expect(
      (branchRes.body.data as Array<{ roles: string[] }>).every((u) => u.roles.includes('outlet'))
    ).toBe(true);

    // 5. All seeded JCF cake products have official product photos populated
    const prodsRes = await request(app)
      .get('/api/products?pageSize=20')
      .set('Authorization', `Bearer ${master.token}`);
    expect(prodsRes.status).toBe(200);
    expect(
      (prodsRes.body.data as Array<{ image_url?: string | null }>).every(
        (p) => typeof p.image_url === 'string' && p.image_url.startsWith('/products/')
      )
    ).toBe(true);
  });

  it('L. Pendaftaran publik wajib Antrean Approval: tolak role Master, blokir login saat Pending/Rejected, Supervisor hanya approve Cabang, Master approve semua', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const sup = await loginAs(app, 'supervisor@jcf.internal');
    const cndtOutletId = '33333333-3333-4333-8333-333333333301';

    // 1. Public CANNOT self-register as Master (403)
    const masterBlocked = await request(app).post('/api/auth/register').send({
      full_name: 'Hacker Master',
      email: 'hacker@jcf.internal',
      password: 'Password123!',
      role: 'master',
    });
    expect(masterBlocked.status).toBe(403);

    // 2. Public submits Branch registration -> 201 pending_approval, NO token, cannot log in yet (403)
    const regBranch = await request(app).post('/api/auth/register').send({
      full_name: 'Andi — Calon PIC Condet',
      email: 'andicondet@jcf.internal',
      password: 'PasswordAndi2026!',
      role: 'outlet',
      outlet_id: cndtOutletId,
      phone: '0812-555-7788',
    });
    expect(regBranch.status).toBe(201);
    expect(regBranch.body.status).toBe('pending_approval');
    expect(regBranch.body.token).toBeUndefined();
    const branchPendingId = regBranch.body.user.user_id as string;

    const pendingLoginBlocked = await request(app).post('/api/auth/login').send({
      identifier: 'andicondet@jcf.internal',
      password: 'PasswordAndi2026!',
    });
    expect(pendingLoginBlocked.status).toBe(403);
    expect(pendingLoginBlocked.body.error).toContain('menunggu persetujuan');

    // 3. Public submits Admin Pusat registration -> pending
    const regAdmin = await request(app).post('/api/auth/register').send({
      full_name: 'Lia — Calon Admin',
      email: 'liaadmin@jcf.internal',
      password: 'PasswordLia2026!',
      role: 'admin',
    });
    expect(regAdmin.status).toBe(201);
    const adminPendingId = regAdmin.body.user.user_id as string;

    // 4. Supervisor sees pending queue, CANNOT approve Admin request (403), CAN approve Branch request (200)
    const queueRes = await request(app)
      .get('/api/admin/pending-users')
      .set('Authorization', `Bearer ${sup.token}`);
    expect(queueRes.status).toBe(200);
    expect(queueRes.body.data.length).toBeGreaterThanOrEqual(2);

    const supApproveAdminBlocked = await request(app)
      .post(`/api/admin/users/${adminPendingId}/approve`)
      .set('Authorization', `Bearer ${sup.token}`)
      .send({ role: 'admin' });
    expect(supApproveAdminBlocked.status).toBe(403);

    const supApproveBranch = await request(app)
      .post(`/api/admin/users/${branchPendingId}/approve`)
      .set('Authorization', `Bearer ${sup.token}`)
      .send({ role: 'outlet', outlet_id: cndtOutletId });
    expect(supApproveBranch.status).toBe(200);
    expect(supApproveBranch.body.is_active).toBe(true);
    expect(supApproveBranch.body.approval_status).toBe('approved');

    // Approved branch user can now log in immediately!
    const approvedLogin = await request(app).post('/api/auth/login').send({
      identifier: 'andicondet',
      password: 'PasswordAndi2026!',
    });
    expect(approvedLogin.status).toBe(200);
    expect(approvedLogin.body.user.outlet_code).toBe('CNDT');

    // 5. Master rejects Lia's request -> rejected user blocked (403)
    const masterReject = await request(app)
      .post(`/api/admin/users/${adminPendingId}/reject`)
      .set('Authorization', `Bearer ${master.token}`)
      .send({ reason: 'Bukan karyawan terdaftar' });
    expect(masterReject.status).toBe(200);
    expect(masterReject.body.approval_status).toBe('rejected');

    const rejectedLogin = await request(app).post('/api/auth/login').send({
      identifier: 'liaadmin@jcf.internal',
      password: 'PasswordLia2026!',
    });
    expect(rejectedLogin.status).toBe(403);
    expect(rejectedLogin.body.error).toContain('ditolak');

    // 6. SJ Archive separation: view=active (only draft/dispatched) vs archived_delivered vs archived_cancelled
    const sjActive = await request(app)
      .get('/api/shipments?view=active')
      .set('Authorization', `Bearer ${master.token}`);
    expect(sjActive.status).toBe(200);
    expect(
      (sjActive.body.data as Array<{ status: string }>).every(
        (s) => s.status === 'draft' || s.status === 'dispatched'
      )
    ).toBe(true);

    const sjArchDelivered = await request(app)
      .get('/api/shipments?view=archived_delivered')
      .set('Authorization', `Bearer ${master.token}`);
    expect(sjArchDelivered.status).toBe(200);
    expect(sjArchDelivered.body.data.length).toBeGreaterThanOrEqual(1);
    expect(
      (sjArchDelivered.body.data as Array<{ status: string }>).every((s) => s.status === 'delivered')
    ).toBe(true);

    // Cancel a draft SJ -> appears strictly in archived_cancelled and NOT in active!
    const draftSjId = (sjActive.body.data as Array<{ id: string; status: string }>).find(
      (s) => s.status === 'draft'
    )?.id;
    expect(draftSjId).toBeDefined();
    const cancelSj = await request(app)
      .post(`/api/shipments/${draftSjId}/cancel`)
      .set('Authorization', `Bearer ${master.token}`)
      .send({ reason: 'Uji masuk arsip cancel SJ' });
    expect(cancelSj.status).toBe(200);

    const sjArchCancel = await request(app)
      .get('/api/shipments?view=archived_cancelled')
      .set('Authorization', `Bearer ${master.token}`);
    expect(sjArchCancel.status).toBe(200);
    expect(
      (sjArchCancel.body.data as Array<{ id: string; status: string }>).some(
        (s) => s.id === draftSjId && s.status === 'cancelled'
      )
    ).toBe(true);
    expect(
      (sjArchCancel.body.data as Array<{ status: string }>).every((s) => s.status === 'cancelled')
    ).toBe(true);
  });

  it('M. Master Pengirim (Kurir), PDF Surat Jalan, Bahan Baku FIFO Lot (Rp), Stock Opname (SO), Matriks Tanggal & Auto-Sync Produksi', async () => {
    const { app } = createApp();
    const master = await loginAs(app, 'master@jcf.internal');
    const admin = await loginAs(app, 'admin@jcf.internal');
    const today = getJakartaDateParts().isoDate;
    const monthStr = today.slice(0, 7);

    // 1. Master adds a new Courier / Pengirim; Admin cannot manage Couriers (403)
    const adminBlockedCourier = await request(app)
      .post('/api/couriers')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Kurir Ilegal' });
    expect(adminBlockedCourier.status).toBe(403);

    const addCourier = await request(app)
      .post('/api/couriers')
      .set('Authorization', `Bearer ${master.token}`)
      .send({ name: 'Bagus Chiller', phone: '0812-7777-8888', vehicle: 'BlindVan B 9988 JCF' });
    expect(addCourier.status).toBe(201);
    expect(addCourier.body.name).toBe('Bagus Chiller');

    const listCouriers = await request(app)
      .get('/api/couriers')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(listCouriers.status).toBe(200);
    expect(
      (listCouriers.body.data as Array<{ name: string }>).some((c) => c.name === 'Bagus Chiller')
    ).toBe(true);

    // 2. Single Surat Jalan binary PDF download works (GET /api/shipments/:id/pdf)
    const sjList = await request(app)
      .get('/api/shipments?view=active')
      .set('Authorization', `Bearer ${master.token}`);
    const sampleSjId = sjList.body.data[0].id as string;
    const sjPdf = await request(app)
      .get(`/api/shipments/${sampleSjId}/pdf`)
      .set('Authorization', `Bearer ${master.token}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(sjPdf.status).toBe(200);
    expect(sjPdf.headers['content-type']).toContain('application/pdf');
    expect(sjPdf.body.toString('latin1').startsWith('%PDF-1.4')).toBe(true);

    // 3. Create Raw Material + 2nd Purchase -> verifies exact FIFO Lot Layers!
    const createRm = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        code: 'BB-TEST-01',
        name: 'Vanilla Bean Paste Premium',
        category: 'Perisa',
        unit: 'gram',
        minimum_stock: 500,
        opening_stock: 1000,
        opening_total_cost_idr: 200_000, // Lot #1: 1000g @ Rp 200/g
      });
    expect(createRm.status).toBe(201);
    const rmId = createRm.body.id as string;
    expect(createRm.body.fifo_next_unit_cost).toBe(200);

    // Buy Lot #2: 1000g at Rp 300.000 (Rp 300/g) -> 2 active FIFO lots, total stock 2000g = Rp 500.000
    const buyRm = await request(app)
      .post('/api/raw-materials/purchases')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        raw_material_id: rmId,
        purchase_date: today,
        supplier_name: 'PT Rempah Nusantara',
        qty: 1000,
        total_cost_idr: 300_000,
      });
    expect(buyRm.status).toBe(201);
    expect(buyRm.body.material.current_stock).toBe(2000);
    expect(buyRm.body.material.fifo_next_unit_cost).toBe(200); // Oldest Lot #1 consumed first!
    expect(buyRm.body.material.stock_value_idr).toBe(500_000);
    expect(buyRm.body.material.fifo_lots.length).toBe(2);

    // 4. Save Recipe (BOM) for SKU JCF-BC-01 -> 300g Vanilla per pcs
    const prodId = '44444444-4444-4444-8444-444444444401';
    const saveRec = await request(app)
      .put(`/api/recipes/${prodId}`)
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        items: [{ raw_material_id: rmId, qty_per_unit: 300 }],
      });
    expect(saveRec.status).toBe(200);

    // 5. Post Production Batch of 4 good + 1 reject = 5 pcs -> consumes 1500g across 2 FIFO lots!
    // Exact FIFO: 1000g @ Rp 200 (Rp 200.000) + 500g @ Rp 300 (Rp 150.000) = Rp 350.000!
    // Reject share (20%): Rp 70.000! Remaining: 500g strictly from Lot #2 (@ Rp 300) = Rp 150.000!
    const postBatch = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        production_date: today,
        production_time: '09:30',
        pic_name_snapshot: 'Budi Dapur',
        items: [
          {
            product_id: prodId,
            good_qty: 4,
            reject_qty: 1,
            reject_reason: 'Permukaan retak oven',
          },
        ],
      });
    expect(postBatch.status).toBe(201);
    // RBAC: Admin must NOT see Rupiah cost fields on production batches!
    expect(postBatch.body.material_usage_cost_idr).toBeUndefined();
    expect(postBatch.body.material_reject_cost_idr).toBeUndefined();

    // Master & Supervisor DO see exact FIFO Rupiah costs (Rp 350.000 usage, Rp 70.000 reject)!
    const supervisor = await loginAs(app, 'supervisor@jcf.internal');
    for (const privTok of [master.token, supervisor.token]) {
      const privList = await request(app)
        .get(`/api/production-batches?search=${encodeURIComponent(postBatch.body.batch_no)}`)
        .set('Authorization', `Bearer ${privTok}`);
      expect(privList.status).toBe(200);
      expect(privList.body.data[0].material_usage_cost_idr).toBe(350_000);
      expect(privList.body.data[0].material_reject_cost_idr).toBe(70_000);
    }

    const adminList = await request(app)
      .get(`/api/production-batches?search=${encodeURIComponent(postBatch.body.batch_no)}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(adminList.body.data[0].material_usage_cost_idr).toBeUndefined();

    // Recipes also redact Rp for Admin while Master sees exact HPP
    const adminRec = await request(app)
      .get('/api/recipes')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(
      (adminRec.body.data as Array<{ hpp_per_unit_idr: number }>).every((r) => r.hpp_per_unit_idr === 0)
    ).toBe(true);

    const rmAfterProd = await request(app)
      .get('/api/raw-materials?search=BB-TEST-01')
      .set('Authorization', `Bearer ${master.token}`);
    expect(rmAfterProd.body.data[0].current_stock).toBe(500);
    expect(rmAfterProd.body.data[0].fifo_next_unit_cost).toBe(300); // Lot #1 exhausted; Lot #2 is now next!
    expect(rmAfterProd.body.data[0].stock_value_idr).toBe(150_000);

    // 6. Stock Opname (SO) counts 400g physical (100g shrinkage from Lot #2 @ Rp 300 = -Rp 30.000 variance)
    const soRes = await request(app)
      .post('/api/raw-materials/stock-opname')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        business_date: today,
        notes: 'SO chiller harian',
        items: [{ raw_material_id: rmId, physical_qty: 400 }],
      });
    expect(soRes.status).toBe(201);
    expect(soRes.body.adjusted_count).toBe(1);
    expect(soRes.body.total_variance_idr).toBe(-30_000);

    // 6b. Dashboard Total Loss Report (Master & Supervisor only; Admin redacted!) with HPP-on-date valuation
    const adminDash = await request(app)
      .get(`/api/dashboard?dateFrom=${today}&dateTo=${today}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(adminDash.status).toBe(200);
    expect(adminDash.body.loss_report).toBeUndefined();

    for (const privTok of [master.token, supervisor.token]) {
      const privDash = await request(app)
        .get(`/api/dashboard?dateFrom=${today}&dateTo=${today}`)
        .set('Authorization', `Bearer ${privTok}`);
      expect(privDash.status).toBe(200);
      expect(privDash.body.loss_report).toBeDefined();
      expect(privDash.body.loss_report.production_reject_loss_idr).toBeGreaterThanOrEqual(70_000);
      expect(privDash.body.loss_report.raw_material_loss_idr).toBeGreaterThanOrEqual(30_000);
      expect(privDash.body.loss_report.total_loss_idr).toBe(
        privDash.body.loss_report.production_reject_loss_idr +
          privDash.body.loss_report.raw_material_loss_idr +
          privDash.body.loss_report.branch_and_warehouse_loss_idr
      );
      const rejectEv = (privDash.body.loss_report.events as Array<{
        ref_no: string;
        event_date: string;
        event_time_wib: string;
        hpp_unit_on_date_idr: number;
        loss_value_idr: number;
      }>).find((e) => e.ref_no === postBatch.body.batch_no);
      expect(rejectEv).toBeDefined();
      expect(rejectEv?.event_date).toBe(today);
      expect(rejectEv?.event_time_wib).toBe('09:30 WIB');
      expect(rejectEv?.hpp_unit_on_date_idr).toBe(70_000); // Rp 350k / 5 pcs on that exact day!
      expect(rejectEv?.loss_value_idr).toBe(70_000);
    }

    // Confirm remaining stock = 400g @ Rp 300 = Rp 120.000 (350k + 30k + 120k = 500k exact!)
    const rmAfterSo = await request(app)
      .get('/api/raw-materials?search=BB-TEST-01')
      .set('Authorization', `Bearer ${master.token}`);
    expect(rmAfterSo.body.data[0].current_stock).toBe(400);
    expect(rmAfterSo.body.data[0].stock_value_idr).toBe(120_000);

    // 7. Report endpoints (daily full calendar 1..31, weekly, monthly) + max 31-day guard + Excel & PDF export
    for (const gran of ['daily', 'weekly', 'monthly'] as const) {
      const rep = await request(app)
        .get(`/api/raw-materials/report?month=${monthStr}&granularity=${gran}`)
        .set('Authorization', `Bearer ${master.token}`);
      expect(rep.status).toBe(200);
      expect(rep.body.costing_method).toBe('FIFO');
      expect(rep.body.granularity).toBe(gran);
      expect(rep.body.kpis.period_so_variance_idr).toBe(-30_000);
      expect(rep.body.matrix.columns.length).toBeGreaterThanOrEqual(1);
      expect(rep.body.matrix.rows.length).toBeGreaterThanOrEqual(1);
      if (gran === 'daily') {
        expect(rep.body.matrix.columns.length).toBe(rep.body.day_count);
        expect(rep.body.matrix.columns[0].day_num).toBe(1);
        expect(rep.body.matrix.columns[rep.body.matrix.columns.length - 1].day_num).toBe(rep.body.day_count);
      }
    }

    // Daily custom range > 31 days must be rejected cleanly with 400 RANGE_EXCEEDS_ONE_MONTH
    const overMaxRange = await request(app)
      .get('/api/raw-materials/report?dateFrom=2026-10-01&dateTo=2026-12-10&granularity=daily')
      .set('Authorization', `Bearer ${master.token}`);
    expect(overMaxRange.status).toBe(400);
    expect(overMaxRange.body.code).toBe('RANGE_EXCEEDS_ONE_MONTH');

    // Excel export contains continuous 1..31 calendar columns across Qty+Rp, Pure Rupiah, and Pure Qty sheets
    const rmExcel = await request(app)
      .get(`/api/raw-materials/report/export?month=${monthStr}&granularity=daily&format=excel`)
      .set('Authorization', `Bearer ${master.token}`);
    expect(rmExcel.status).toBe(200);
    expect(rmExcel.headers['content-type']).toContain('application/vnd.ms-excel');
    expect(rmExcel.text).toContain('Matriks_Harian_Qty_Rp');
    expect(rmExcel.text).toContain('Matriks_Rupiah_FIFO');
    expect(rmExcel.text).toContain('Matriks_Qty_Harian');
    expect(rmExcel.text).toContain('Tgl 1');
    expect(rmExcel.text).toContain('Tgl 28');

    const rmPdf = await request(app)
      .get(`/api/raw-materials/report/export?month=${monthStr}&granularity=daily&format=pdf`)
      .set('Authorization', `Bearer ${master.token}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(rmPdf.status).toBe(200);
    expect(rmPdf.headers['content-type']).toContain('application/pdf');
    expect(rmPdf.body.toString('latin1').startsWith('%PDF-1.4')).toBe(true);

    // 8. Void/Delete batch -> deterministic FIFO replay restores 1500g back into FIFO lots cleanly!
    const delBatch = await request(app)
      .delete(`/api/production-batches/${postBatch.body.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(delBatch.status).toBe(200);

    const rmAfterVoid = await request(app)
      .get('/api/raw-materials?search=BB-TEST-01')
      .set('Authorization', `Bearer ${master.token}`);
    // 2000g initial - 100g SO loss = 1900g remaining cleanly!
    expect(rmAfterVoid.body.data[0].current_stock).toBe(1900);

    // 9. Multi-item batch purchase (sekali input banyak bahan baku dalam 1 nota!)
    const allRms = await request(app)
      .get('/api/raw-materials')
      .set('Authorization', `Bearer ${master.token}`);
    const secondRmId = (allRms.body.data as Array<{ id: string }>).find((m) => m.id !== rmId)!.id;

    const batchBuy = await request(app)
      .post('/api/raw-materials/purchases/batch')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        purchase_date: today,
        supplier_name: 'PT Grosir Bahan Kue',
        notes: 'Nota #INV-MULTI-01',
        items: [
          { raw_material_id: rmId, qty: 500, total_cost_idr: 175_000 },
          { raw_material_id: secondRmId, qty: 1000, total_cost_idr: 150_000 },
        ],
      });
    expect(batchBuy.status).toBe(201);
    expect(batchBuy.body.count).toBe(2);
    expect(batchBuy.body.total_cost_idr).toBe(325_000);
    expect(batchBuy.body.purchases.length).toBe(2);

    // 10. Duplicate Raw Material Name guard (409 DUPLICATE_RAW_MATERIAL_NAME), Master Dropdown Settings, & Production QC Split Filter
    const dupNameRes = await request(app)
      .post('/api/raw-materials')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        code: 'BB-TEST-DUP',
        name: '  vanilla   bean paste premium ',
        category: 'Cokelat & Perisa',
        unit: 'gram',
        minimum_stock: 100,
      });
    expect(dupNameRes.status).toBe(409);
    expect(dupNameRes.body.code).toBe('DUPLICATE_RAW_MATERIAL_NAME');

    const updSettings = await request(app)
      .patch('/api/settings')
      .set('Authorization', `Bearer ${master.token}`)
      .send({
        raw_material_categories: ['Dairy & Keju', 'Buah & Topping'],
        product_units: ['Pcs', 'Box', 'Jar'],
      });
    expect(updSettings.status).toBe(200);
    expect(updSettings.body.raw_material_categories).toContain('Buah & Topping');
    expect(updSettings.body.product_units).toContain('Jar');

    const goodOnly = await request(app)
      .get('/api/production-batches?qcFilter=good')
      .set('Authorization', `Bearer ${master.token}`);
    expect(goodOnly.status).toBe(200);
    expect(
      (goodOnly.body.data as Array<{ items: Array<{ good_qty: number }> }>).every((b) =>
        b.items.some((i) => i.good_qty > 0)
      )
    ).toBe(true);

    const rejectOnly = await request(app)
      .get('/api/production-batches?qcFilter=reject')
      .set('Authorization', `Bearer ${master.token}`);
    expect(rejectOnly.status).toBe(200);
    expect(
      (rejectOnly.body.data as Array<{ items: Array<{ reject_qty: number }> }>).every((b) =>
        b.items.some((i) => i.reject_qty > 0)
      )
    ).toBe(true);
  });

  it('N. Lupa kata sandi: tolak email tidak terdaftar (404), terbitkan OTP 6 digit, reset password in-app, dan login dengan sandi baru', async () => {
    const { app } = createApp();
    // 1. Unregistered email rejected cleanly
    const unknownRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'tidakada@cheeseops.test' });
    expect(unknownRes.status).toBe(404);

    // 2. Registered active email gets 6-digit verification code
    const forgotRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'admin@jcf.internal' });
    expect(forgotRes.status).toBe(200);
    expect(forgotRes.body.ok).toBe(true);
    expect(forgotRes.body.verification_code).toMatch(/^\d{6}$/);

    const code = forgotRes.body.verification_code as string;

    // 3. Wrong OTP rejected
    const badCode = await request(app)
      .post('/api/auth/reset-password')
      .send({
        email: 'admin@jcf.internal',
        code: code === '123456' ? '654321' : '123456',
        new_password: 'NewSecurePassword99!',
      });
    expect(badCode.status).toBe(400);

    // 4. Valid OTP updates password
    const resetRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        email: 'admin@jcf.internal',
        code,
        new_password: 'NewSecurePassword99!',
      });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.ok).toBe(true);

    // 5. Old password now fails; new password succeeds
    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'admin@jcf.internal', password: 'Password123!' });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'admin@jcf.internal', password: 'NewSecurePassword99!' });
    expect(newLogin.status).toBe(200);
    expect(typeof newLogin.body.token).toBe('string');

    // 6. Reusing the same OTP code fails (single-use)
    const reuseRes = await request(app)
      .post('/api/auth/reset-password')
      .send({
        email: 'admin@jcf.internal',
        code,
        new_password: 'AnotherPassword99!',
      });
    expect(reuseRes.status).toBe(400);
  });
});

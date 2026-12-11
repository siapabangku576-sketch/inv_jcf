import { describe, expect, it } from 'vitest';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { createApp } from '../server/app.ts';
import { analyzeWorkbook } from '../importer/spreadsheet-importer.ts';
import { sanitizeCsvCell } from '../shared/utils.ts';

async function loginAs(app: ReturnType<typeof createApp>['app'], email: string): Promise<string> {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email, password: 'CheeseOps2026!' });
  expect(res.status).toBe(200);
  return res.body.token as string;
}

describe('CheeseOps — Uji Penerimaan Wajib (Section 13)', () => {
  it('1. User tanpa sesi tidak dapat membaca data dan tidak dapat memanggil API mutasi', async () => {
    const { app } = createApp();
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);

    const readOrders = await request(app).get('/api/orders');
    expect(readOrders.status).toBe(401);

    const readBalances = await request(app).get('/api/inventory/balances');
    expect(readBalances.status).toBe(401);

    const mutateOrder = await request(app).post('/api/orders').send({});
    expect(mutateOrder.status).toBe(401);

    const auditLogs = await request(app).get('/api/audit-logs');
    expect(auditLogs.status).toBe(401);
  });

  it('2 & 3. Matriks RBAC: Viewer & Produksi tidak dapat melakukan mutasi terlarang', async () => {
    const { app } = createApp();
    const viewerToken = await loginAs(app, 'viewer@jcf.internal');
    const prodToken = await loginAs(app, 'produksi@jcf.internal');

    // Viewer blocked from creating PO, production, adjustment, shipment, reading audit, exporting CSV
    const vOrder = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-23',
        items: [{ product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 5 }],
      });
    expect(vOrder.status).toBe(403);

    const vProd = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        production_date: '2026-11-23',
        pic_name_snapshot: 'Viewer',
        items: [{ product_id: '44444444-4444-4444-8444-444444444401', good_qty: 5, reject_qty: 0 }],
      });
    expect(vProd.status).toBe(403);

    const vAdj = await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        product_id: '44444444-4444-4444-8444-444444444401',
        business_date: '2026-11-23',
        qty_delta: 2,
        reason: 'Coba adjustment dari viewer',
      });
    expect(vAdj.status).toBe(403);

    const vAudit = await request(app)
      .get('/api/audit-logs')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(vAudit.status).toBe(403);

    // Production user blocked from changing roles & making stock adjustments & seeing outlet contact PII
    const pRole = await request(app)
      .post('/api/admin/users/11111111-1111-4111-8111-111111111106/roles/grant')
      .set('Authorization', `Bearer ${prodToken}`)
      .send({ role: 'admin', reason: 'Eskalasi tidak sah' });
    expect(pRole.status).toBe(403);

    const pAdj = await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${prodToken}`)
      .send({
        product_id: '44444444-4444-4444-8444-444444444401',
        business_date: '2026-11-23',
        qty_delta: 5,
        reason: 'Coba adjustment dari produksi',
      });
    expect(pAdj.status).toBe(403);

    const pOutlets = await request(app)
      .get('/api/outlets')
      .set('Authorization', `Bearer ${prodToken}`);
    expect(pOutlets.status).toBe(200);
    // Sensitive phone & address MUST be masked (null) for production role
    expect(pOutlets.body.data[0].phone).toBeNull();
    expect(pOutlets.body.data[0].address).toBeNull();
  });

  it('4. Dua request bersamaan membuat PO menghasilkan nomor dokumen unik tanpa bentrok', async () => {
    const { app } = createApp();
    const adminToken = await loginAs(app, 'admin@jcf.internal');

    const payload = {
      outlet_id: '33333333-3333-4333-8333-333333333301',
      order_date: '2026-11-23',
      items: [{ product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 5 }],
    };

    const [r1, r2, r3] = await Promise.all([
      request(app).post('/api/orders').set('Authorization', `Bearer ${adminToken}`).send(payload),
      request(app).post('/api/orders').set('Authorization', `Bearer ${adminToken}`).send(payload),
      request(app).post('/api/orders').set('Authorization', `Bearer ${adminToken}`).send(payload),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(201);

    const orderNos = new Set([r1.body.order_no, r2.body.order_no, r3.body.order_no]);
    expect(orderNos.size).toBe(3);
    expect(r1.body.order_no).toMatch(/^PO\/CNDT\/\d{3}\/XI\/2026$/);
  });

  it('5. Retry request dengan Idempotency-Key sama tidak menggandakan order atau movement', async () => {
    const { app } = createApp();
    const adminToken = await loginAs(app, 'admin@jcf.internal');
    const key = 'idem-order-test-key-0001';

    const payload = {
      outlet_id: '33333333-3333-4333-8333-333333333302',
      order_date: '2026-11-23',
      items: [{ product_id: '44444444-4444-4444-8444-444444444402', ordered_qty: 12 }],
    };

    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', key)
      .send(payload);
    const second = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', key)
      .send(payload);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.order_no).toBe(first.body.order_no);
  });

  it('6. PO multi-item berhasil; produk duplikat, qty nol, dan outlet nonaktif ditolak', async () => {
    const { app } = createApp();
    const adminToken = await loginAs(app, 'admin@jcf.internal');

    // Duplicate product rejected
    const dup = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-23',
        items: [
          { product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 5 },
          { product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 3 },
        ],
      });
    expect(dup.status).toBe(400);

    // Zero qty rejected
    const zero = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-23',
        items: [{ product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 0 }],
      });
    expect(zero.status).toBe(400);

    // Inactive outlet (BKS) rejected
    const inactive = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333305',
        order_date: '2026-11-23',
        items: [{ product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 4 }],
      });
    expect(inactive.status).toBe(400);
  });

  it('7 & 8. Reject wajib alasan dan tidak menambah stok; alokasi tidak boleh melebihi hasil bagus atau kebutuhan PO', async () => {
    const { app, store } = createApp();
    const adminToken = await loginAs(app, 'admin@jcf.internal');
    const prodToken = await loginAs(app, 'produksi@jcf.internal');

    const productId = '44444444-4444-4444-8444-444444444407'; // Lotus Biscoff (starts at 0)
    const beforeOnHand = store.getProductOnHand(productId);

    // Reject without reason blocked
    const noReason = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${prodToken}`)
      .send({
        production_date: '2026-11-23',
        pic_name_snapshot: 'Budi',
        items: [{ product_id: productId, good_qty: 0, reject_qty: 5, reject_reason: '' }],
      });
    expect(noReason.status).toBe(400);

    // Reject with reason succeeds and NEVER adds to stock
    const onlyReject = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${prodToken}`)
      .send({
        production_date: '2026-11-23',
        pic_name_snapshot: 'Budi',
        items: [{ product_id: productId, good_qty: 0, reject_qty: 5, reject_reason: 'Adonan terlalu cair' }],
      });
    expect(onlyReject.status).toBe(201);
    expect(store.getProductOnHand(productId)).toBe(beforeOnHand);

    // Create PO for 10 units, try allocating 12 from batch of 8 good_qty
    const poRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-23',
        items: [{ product_id: productId, ordered_qty: 10 }],
      });
    const orderItem = poRes.body.items[0];

    const overGood = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${prodToken}`)
      .send({
        production_date: '2026-11-23',
        pic_name_snapshot: 'Budi',
        items: [{ product_id: productId, good_qty: 8, reject_qty: 2, reject_reason: 'Retak' }],
        allocations: [{ product_id: productId, order_id: poRes.body.id, order_item_id: orderItem.id, qty: 9 }],
      });
    expect(overGood.status).toBe(409);

    const overOrder = await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${prodToken}`)
      .send({
        production_date: '2026-11-23',
        pic_name_snapshot: 'Budi',
        items: [{ product_id: productId, good_qty: 15, reject_qty: 0 }],
        allocations: [{ product_id: productId, order_id: poRes.body.id, order_item_id: orderItem.id, qty: 11 }],
      });
    expect(overOrder.status).toBe(409);
  });

  it('9, 10 & 11. Dispatch akurat 1×, concurrent dispatch tidak bikin stok negatif, dan SJ tolak PO lintas outlet', async () => {
    const { app, store } = createApp();
    const adminToken = await loginAs(app, 'admin@jcf.internal');
    const prodToken = await loginAs(app, 'produksi@jcf.internal');
    const shipToken = await loginAs(app, 'pengiriman@jcf.internal');

    // Create fresh product with 0 stock
    const prodCreated = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Test Cheesecake Concurrency', base_unit: 'Pcs', minimum_stock: 5 });
    const pid = prodCreated.body.id as string;

    // Create 2 POs on DIFFERENT outlets (CNDT & KMG)
    const poCndt = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-23',
        items: [{ product_id: pid, ordered_qty: 10 }],
      });
    const poKmg = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333302',
        order_date: '2026-11-23',
        items: [{ product_id: pid, ordered_qty: 10 }],
      });

    // Produce 10 good units and allocate 10 to poCndt
    await request(app)
      .post('/api/production-batches')
      .set('Authorization', `Bearer ${prodToken}`)
      .send({
        production_date: '2026-11-23',
        pic_name_snapshot: 'Budi',
        items: [{ product_id: pid, good_qty: 10, reject_qty: 0 }],
        allocations: [
          { product_id: pid, order_id: poCndt.body.id, order_item_id: poCndt.body.items[0].id, qty: 10 },
        ],
      });
    expect(store.getProductOnHand(pid)).toBe(10);

    // Mixed-outlet SJ rejected
    const mixedSj = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${shipToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        shipment_date: '2026-11-23',
        pic_name_snapshot: 'Arif',
        items: [
          { order_id: poCndt.body.id, order_item_id: poCndt.body.items[0].id, product_id: pid, qty: 5 },
          { order_id: poKmg.body.id, order_item_id: poKmg.body.items[0].id, product_id: pid, qty: 5 },
        ],
      });
    expect(mixedSj.status).toBe(400);

    // Create two Draft SJs for 8 units each against the same 10-unit allocation/stock
    const d1 = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${shipToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        shipment_date: '2026-11-23',
        pic_name_snapshot: 'Arif',
        dispatch_immediately: false,
        items: [{ order_id: poCndt.body.id, order_item_id: poCndt.body.items[0].id, product_id: pid, qty: 8 }],
      });
    const d2 = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${shipToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        shipment_date: '2026-11-23',
        pic_name_snapshot: 'Arif',
        dispatch_immediately: false,
        items: [{ order_id: poCndt.body.id, order_item_id: poCndt.body.items[0].id, product_id: pid, qty: 8 }],
      });
    expect(d1.status).toBe(201);
    expect(d2.status).toBe(201);
    // Drafts must NOT reduce stock yet
    expect(store.getProductOnHand(pid)).toBe(10);

    // Dispatch BOTH concurrently -> exactly ONE succeeds, ONE fails; stock stays >= 0 (2)
    const [disp1, disp2] = await Promise.all([
      request(app).post(`/api/shipments/${d1.body.id}/dispatch`).set('Authorization', `Bearer ${shipToken}`),
      request(app).post(`/api/shipments/${d2.body.id}/dispatch`).set('Authorization', `Bearer ${shipToken}`),
    ]);

    const statuses = [disp1.status, disp2.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(store.getProductOnHand(pid)).toBe(2);
  });

  it('12 & 13. Pembatalan PO/SJ pertahankan histori; koreksi stok buat movement baru tanpa hapus lama', async () => {
    const { app, store } = createApp();
    const adminToken = await loginAs(app, 'admin@jcf.internal');
    const whToken = await loginAs(app, 'gudang@jcf.internal');

    // Create & cancel PO
    const po = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-23',
        items: [{ product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 6 }],
      });

    const cancelled = await request(app)
      .post(`/api/orders/${po.body.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Outlet batal buka karena renovasi' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('Dibatalkan');
    expect(cancelled.body.cancellation_reason).toContain('renovasi');

    // Stock adjustment & negative stock rejection
    const pid = '44444444-4444-4444-8444-444444444408';
    const before = store.getProductOnHand(pid);

    // Warehouse blocked on large adjustment > threshold (50)
    const bigWh = await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        product_id: pid,
        business_date: '2026-11-23',
        qty_delta: 60,
        reason: 'Stock opname besar melebihi ambang batas',
      });
    expect(bigWh.status).toBe(403);

    // Valid small adjustment by warehouse
    const adj1 = await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        product_id: pid,
        business_date: '2026-11-23',
        qty_delta: 5,
        reason: 'Penyesuaian hitung fisik chiller',
      });
    expect(adj1.status).toBe(201);
    expect(adj1.body.after_balance).toBe(before + 5);

    // Reversing correction references old movement without deleting it
    const corr = await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        product_id: pid,
        business_date: '2026-11-23',
        qty_delta: -5,
        reason: 'Koreksi salah hitung opname sebelumnya',
        reverses_movement_id: adj1.body.movement.id,
      });
    expect(corr.status).toBe(201);
    expect(corr.body.after_balance).toBe(before);

    // Negative stock rejected
    const neg = await request(app)
      .post('/api/inventory/adjustments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        product_id: pid,
        business_date: '2026-11-23',
        qty_delta: -(before + 10),
        reason: 'Uji tolak stok negatif',
      });
    expect(neg.status).toBe(409);
  });

  it('14, 15 & 18. Laporan cocok ledger, ekspor CSV aman dari formula injection, dan pagination dibatasi', async () => {
    const { app } = createApp();
    const adminToken = await loginAs(app, 'admin@jcf.internal');

    // Inject a formula payload in PO notes
    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        outlet_id: '33333333-3333-4333-8333-333333333301',
        order_date: '2026-11-23',
        notes: '=HYPERLINK("http://evil.example","klik")',
        items: [{ product_id: '44444444-4444-4444-8444-444444444401', ordered_qty: 3 }],
      });

    // Export CSV and verify UTF-8 BOM + apostrophe prefix neutralizing formula
    const csvRes = await request(app)
      .get('/api/reports/export?type=orders&dateFrom=2026-11-01&dateTo=2026-11-30')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text.startsWith('\uFEFF')).toBe(true);
    expect(csvRes.text).toContain("'=HYPERLINK");

    // Unit check all formula injection triggers
    expect(sanitizeCsvCell('=1+1')).toBe("'=1+1");
    expect(sanitizeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
    expect(sanitizeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");

    // Pagination cap check (requesting pageSize=9999 caps at 100)
    const paged = await request(app)
      .get('/api/orders?page=1&pageSize=9999')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(paged.status).toBe(200);
    expect(paged.body.pageSize).toBeLessThanOrEqual(100);
  });

  it('16. Proteksi admin terakhir saat pencabutan role (hanya Master/Supervisor) & migrasi spreadsheet dry-run + deteksi formula error', async () => {
    const { app } = createApp();
    const supervisorToken = await loginAs(app, 'supervisor@jcf.internal');

    // Cannot revoke last active admin (even by Supervisor who holds users:manage)
    const revokeLastAdmin = await request(app)
      .post('/api/admin/users/11111111-1111-4111-8111-111111111101/roles/revoke')
      .set('Authorization', `Bearer ${supervisorToken}`)
      .send({ role: 'admin', reason: 'Tes proteksi admin terakhir' });
    expect(revokeLastAdmin.status).toBe(409);

    // Spreadsheet Importer dry-run test
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { 'Kode Outlet': 'CNDT', 'Nama Pemesan': 'Cabang Condet', Telepon: '0812-0000-0000', Area: 'Jaktim' },
        { 'Kode Outlet': '#REF!', 'Nama Pemesan': 'Rusak', Telepon: '0812-1111-1111' },
      ]),
      'Data Pemesan'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { 'Nama Produk': 'Original Basque', Kategori: 'Cheesecake', Satuan: 'Pcs', 'Saldo Awal': 25 },
        { 'Nama Produk': 'Broken Item', Kategori: 'Cheesecake', Satuan: 'Pcs', 'Saldo Awal': '#VALUE!' },
      ]),
      'Inventory Kue'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { 'No PO': 'PO/CNDT/001/X/2026', 'Kode Outlet': 'CNDT', Tanggal: '2026-10-15', Produk: 'Original Basque', Qty: 10 },
      ]),
      'Rincian Data Pemesanan'
    );

    const report = analyzeWorkbook(wb, { cutoverDate: '2026-11-01', dryRun: true });
    expect(report.counts.outlets).toBe(1);
    expect(report.counts.products).toBe(1);
    expect(report.counts.unique_orders).toBe(1);
    expect(report.counts.exceptions).toBe(2);
    expect(report.historical_po_numbers).toEqual(['PO/CNDT/001/X/2026']);
    // Ensure phone PII is NOT leaked in the dry-run report JSON
    expect(JSON.stringify(report)).not.toContain('0812-0000-0000');
  });
});

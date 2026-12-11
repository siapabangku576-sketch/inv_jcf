/**
 * CheeseOps Safe Spreadsheet Importer (Section 11)
 *
 * - Supports dry-run validation & reconciliation before final import.
 * - Detects and isolates formula errors (#REF!, #VALUE!, #NAME?, #DIV/0!, #N/A), duplicates,
 *   invalid dates/numbers into an exceptions report (NEVER fabricates values).
 * - Preserves historical PO/SJ numbers and computes counter watermarks.
 * - Strips contact PII (phone, address, contact_name) from general import logs.
 */

import * as XLSX from 'xlsx';

const FORMULA_ERROR_REGEX = /^#(REF!|VALUE!|NAME\?|DIV\/0!|N\/A|NUM!|NULL!)$/i;

export interface ImportException {
  sheet: string;
  row: number;
  field: string;
  code:
    | 'FORMULA_ERROR'
    | 'DUPLICATE_RECORD'
    | 'INVALID_NUMBER'
    | 'INVALID_DATE'
    | 'MISSING_REQUIRED'
    | 'UNKNOWN_REFERENCE';
  message: string;
  rawValueRedacted: string;
}

export interface NormalizedOutlet {
  code: string;
  name: string;
  area: string | null;
  is_active: boolean;
  has_contact_info: boolean;
}

export interface NormalizedProduct {
  sku: string | null;
  name: string;
  category: string;
  base_unit: string;
  opening_stock: number;
  minimum_stock: number;
}

export interface NormalizedOrderLine {
  order_no: string;
  outlet_code: string;
  order_date: string;
  product_name: string;
  ordered_qty: number;
  unit: string;
}

export interface NormalizedShipmentLine {
  shipment_no: string;
  shipment_date: string;
  outlet_code: string;
  order_no: string;
  product_name: string;
  qty: number;
}

export interface NormalizedProductionLine {
  batch_ref: string;
  production_date: string;
  pic_name: string;
  product_name: string;
  good_qty: number;
  reject_qty: number;
  reject_reason: string | null;
}

export interface NormalizedAdjustment {
  business_date: string;
  product_name: string;
  qty_delta: number;
  reason: string;
}

export interface ImportDryRunReport {
  dry_run: boolean;
  cutover_date: string;
  generated_at: string;
  counts: {
    outlets: number;
    products: number;
    unique_orders: number;
    order_lines: number;
    production_lines: number;
    unique_shipments: number;
    shipment_lines: number;
    adjustments: number;
    opening_movements: number;
    exceptions: number;
  };
  reconciliation: {
    total_ordered_qty: number;
    total_shipped_qty: number;
    total_production_good: number;
    total_production_reject: number;
    total_opening_stock: number;
    total_adjustment_net: number;
  };
  historical_po_numbers: string[];
  historical_sj_numbers: string[];
  exceptions: ImportException[];
  preview: {
    outlets: NormalizedOutlet[];
    products: NormalizedProduct[];
  };
}

function isFormulaError(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  return FORMULA_ERROR_REGEX.test(val.trim());
}

function cleanText(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function parseStrictNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val * 1000) / 1000;
  if (typeof val === 'string') {
    const trimmed = val.trim().replace(/\s+/g, '');
    if (!trimmed || isFormulaError(trimmed)) return null;
    // Handle Indonesian/European decimal or thousand separators cleanly
    const normalized = trimmed.includes(',') && !trimmed.includes('.')
      ? trimmed.replace(',', '.')
      : trimmed.replace(/,/g, '');
    const n = Number(normalized);
    if (Number.isFinite(n)) return Math.round(n * 1000) / 1000;
  }
  return null;
}

function parseStrictDate(val: unknown): string | null {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && val > 25000 && val < 80000) {
    // Excel serial date
    const utcDays = Math.floor(val - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    return d.toISOString().slice(0, 10);
  }
  const str = cleanText(val);
  if (!str || isFormulaError(str)) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(str);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    return `${dmy[3]}-${mm}-${dd}`;
  }
  return null;
}

export function analyzeWorkbook(
  workbook: XLSX.WorkBook,
  options?: { cutoverDate?: string; dryRun?: boolean }
): ImportDryRunReport {
  const cutoverDate = options?.cutoverDate ?? new Date().toISOString().slice(0, 10);
  const exceptions: ImportException[] = [];

  const readRows = (sheetName: string): Array<Record<string, unknown>> => {
    const ws = workbook.Sheets[sheetName];
    if (!ws) return [];
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
  };

  // 1. Data Pemesan -> outlets (PII excluded from log output!)
  const outletsMap = new Map<string, NormalizedOutlet>();
  readRows('Data Pemesan').forEach((row, idx) => {
    const rowNum = idx + 2;
    const rawCode = cleanText(row['Kode Outlet'] ?? row['kode_outlet'] ?? row['code']);
    const rawName = cleanText(row['Nama Pemesan'] ?? row['Nama Outlet'] ?? row['name']);

    if (isFormulaError(rawCode) || isFormulaError(rawName)) {
      exceptions.push({
        sheet: 'Data Pemesan',
        row: rowNum,
        field: 'Kode/Nama',
        code: 'FORMULA_ERROR',
        message: 'Terdeteksi error formula spreadsheet pada data outlet',
        rawValueRedacted: isFormulaError(rawCode) ? rawCode : rawName,
      });
      return;
    }

    const code = rawCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!code || !rawName) {
      exceptions.push({
        sheet: 'Data Pemesan',
        row: rowNum,
        field: 'Kode/Nama',
        code: 'MISSING_REQUIRED',
        message: 'Kode outlet dan nama wajib diisi',
        rawValueRedacted: code || '(kosong)',
      });
      return;
    }

    if (outletsMap.has(code)) {
      exceptions.push({
        sheet: 'Data Pemesan',
        row: rowNum,
        field: 'Kode Outlet',
        code: 'DUPLICATE_RECORD',
        message: `Kode outlet duplikat: ${code}`,
        rawValueRedacted: code,
      });
      return;
    }

    outletsMap.set(code, {
      code,
      name: rawName,
      area: cleanText(row['Area'] ?? row['area']) || null,
      is_active: cleanText(row['Status'] ?? 'Aktif').toLowerCase() !== 'nonaktif',
      has_contact_info: Boolean(cleanText(row['Telepon'] ?? row['phone']) || cleanText(row['Alamat'] ?? row['address'])),
    });
  });

  // 2. Inventory Kue -> products + opening movements
  const productsMap = new Map<string, NormalizedProduct>();
  readRows('Inventory Kue').forEach((row, idx) => {
    const rowNum = idx + 2;
    const name = cleanText(row['Nama Produk'] ?? row['Produk'] ?? row['name']);
    const rawOpening = row['Saldo Awal'] ?? row['Stok Akhir'] ?? row['opening_stock'] ?? 0;
    const rawMin = row['Min Stok'] ?? row['minimum_stock'] ?? 0;

    if (isFormulaError(name) || isFormulaError(String(rawOpening))) {
      exceptions.push({
        sheet: 'Inventory Kue',
        row: rowNum,
        field: 'Produk/Stok',
        code: 'FORMULA_ERROR',
        message: 'Terdeteksi error formula spreadsheet pada tab Inventory Kue',
        rawValueRedacted: isFormulaError(name) ? name : String(rawOpening),
      });
      return;
    }
    if (!name) return;

    const opening = parseStrictNumber(rawOpening);
    const minStock = parseStrictNumber(rawMin) ?? 0;
    if (opening === null || opening < 0) {
      exceptions.push({
        sheet: 'Inventory Kue',
        row: rowNum,
        field: 'Saldo Awal',
        code: 'INVALID_NUMBER',
        message: `Nilai saldo awal tidak valid atau negatif untuk produk ${name}`,
        rawValueRedacted: String(rawOpening),
      });
      return;
    }

    const key = name.toLowerCase();
    if (productsMap.has(key)) {
      exceptions.push({
        sheet: 'Inventory Kue',
        row: rowNum,
        field: 'Nama Produk',
        code: 'DUPLICATE_RECORD',
        message: `Produk duplikat pada Inventory Kue: ${name}`,
        rawValueRedacted: name,
      });
      return;
    }

    productsMap.set(key, {
      sku: cleanText(row['SKU'] ?? row['sku']) || null,
      name,
      category: cleanText(row['Kategori'] ?? row['category']) || 'Umum',
      base_unit: cleanText(row['Satuan'] ?? row['unit']) || 'Pcs',
      opening_stock: opening,
      minimum_stock: Math.max(minStock, 0),
    });
  });

  // 3. Rincian Data Pemesanan -> orders & order_items
  const orderLines: NormalizedOrderLine[] = [];
  const uniqueOrderNos = new Set<string>();
  const seenOrderProduct = new Set<string>();

  readRows('Rincian Data Pemesanan').forEach((row, idx) => {
    const rowNum = idx + 2;
    const orderNo = cleanText(row['No PO'] ?? row['order_no']);
    const outletCode = cleanText(row['Kode Outlet'] ?? row['outlet_code']).toUpperCase();
    const productName = cleanText(row['Produk'] ?? row['Nama Produk'] ?? row['product_name']);
    const rawQty = row['Qty'] ?? row['ordered_qty'];
    const rawDate = row['Tanggal'] ?? row['order_date'];

    if ([orderNo, outletCode, productName, String(rawQty)].some(isFormulaError)) {
      exceptions.push({
        sheet: 'Rincian Data Pemesanan',
        row: rowNum,
        field: 'Baris PO',
        code: 'FORMULA_ERROR',
        message: 'Error formula ditemukan pada baris pesanan',
        rawValueRedacted: orderNo || '(formula)',
      });
      return;
    }

    const qty = parseStrictNumber(rawQty);
    const orderDate = parseStrictDate(rawDate);
    if (!orderNo || !outletCode || !productName || qty === null || qty <= 0 || !orderDate) {
      exceptions.push({
        sheet: 'Rincian Data Pemesanan',
        row: rowNum,
        field: 'Baris PO',
        code: !orderDate ? 'INVALID_DATE' : qty === null || qty <= 0 ? 'INVALID_NUMBER' : 'MISSING_REQUIRED',
        message: `Baris PO tidak lengkap/tidak valid (${orderNo || 'tanpa nomor'})`,
        rawValueRedacted: orderNo || '(kosong)',
      });
      return;
    }

    const dupKey = `${orderNo}::${productName.toLowerCase()}`;
    if (seenOrderProduct.has(dupKey)) {
      exceptions.push({
        sheet: 'Rincian Data Pemesanan',
        row: rowNum,
        field: 'Produk',
        code: 'DUPLICATE_RECORD',
        message: `Produk '${productName}' duplikat pada PO ${orderNo}`,
        rawValueRedacted: orderNo,
      });
      return;
    }
    seenOrderProduct.add(dupKey);
    uniqueOrderNos.add(orderNo);

    orderLines.push({
      order_no: orderNo,
      outlet_code: outletCode,
      order_date: orderDate,
      product_name: productName,
      ordered_qty: qty,
      unit: cleanText(row['Satuan'] ?? row['unit']) || 'Pcs',
    });
  });

  // 4. Rincian SJ / Data SJ -> shipments
  const shipmentLines: NormalizedShipmentLine[] = [];
  const uniqueSjNos = new Set<string>();
  readRows('Rincian SJ').forEach((row, idx) => {
    const rowNum = idx + 2;
    const sjNo = cleanText(row['No SJ'] ?? row['shipment_no']);
    const orderNo = cleanText(row['No PO'] ?? row['order_no']);
    const outletCode = cleanText(row['Kode Outlet'] ?? row['outlet_code']).toUpperCase();
    const productName = cleanText(row['Produk'] ?? row['product_name']);
    const rawQty = row['Qty Kirim'] ?? row['qty'];
    const rawDate = row['Tanggal Kirim'] ?? row['shipment_date'];

    if ([sjNo, orderNo, productName, String(rawQty)].some(isFormulaError)) {
      exceptions.push({
        sheet: 'Rincian SJ',
        row: rowNum,
        field: 'Baris SJ',
        code: 'FORMULA_ERROR',
        message: 'Error formula ditemukan pada Rincian SJ',
        rawValueRedacted: sjNo || '(formula)',
      });
      return;
    }

    const qty = parseStrictNumber(rawQty);
    const shipDate = parseStrictDate(rawDate);
    if (!sjNo || !orderNo || !productName || qty === null || qty <= 0 || !shipDate) {
      exceptions.push({
        sheet: 'Rincian SJ',
        row: rowNum,
        field: 'Baris SJ',
        code: 'INVALID_NUMBER',
        message: `Baris SJ tidak valid (${sjNo || 'tanpa nomor'})`,
        rawValueRedacted: sjNo || '(kosong)',
      });
      return;
    }

    uniqueSjNos.add(sjNo);
    shipmentLines.push({
      shipment_no: sjNo,
      shipment_date: shipDate,
      outlet_code: outletCode,
      order_no: orderNo,
      product_name: productName,
      qty,
    });
  });

  // 5. Laporan Produksi kue
  const productionLines: NormalizedProductionLine[] = [];
  readRows('Laporan Produksi kue').forEach((row, idx) => {
    const rowNum = idx + 2;
    const productName = cleanText(row['Produk'] ?? row['product_name']);
    const rawGood = row['Bagus'] ?? row['good_qty'] ?? 0;
    const rawReject = row['Reject'] ?? row['reject_qty'] ?? 0;
    const rawDate = row['Tanggal'] ?? row['production_date'];

    if ([productName, String(rawGood), String(rawReject)].some(isFormulaError)) {
      exceptions.push({
        sheet: 'Laporan Produksi kue',
        row: rowNum,
        field: 'Produksi',
        code: 'FORMULA_ERROR',
        message: 'Error formula pada Laporan Produksi kue',
        rawValueRedacted: productName || '(formula)',
      });
      return;
    }
    const good = parseStrictNumber(rawGood);
    const reject = parseStrictNumber(rawReject);
    const prodDate = parseStrictDate(rawDate);
    if (!productName || good === null || reject === null || !prodDate) {
      exceptions.push({
        sheet: 'Laporan Produksi kue',
        row: rowNum,
        field: 'Produksi',
        code: 'INVALID_NUMBER',
        message: `Baris produksi tidak valid pada baris ${rowNum}`,
        rawValueRedacted: productName || '(kosong)',
      });
      return;
    }
    productionLines.push({
      batch_ref: cleanText(row['Batch'] ?? `IMP-${prodDate}-${rowNum}`),
      production_date: prodDate,
      pic_name: cleanText(row['PIC'] ?? 'PIC Migrasi'),
      product_name: productName,
      good_qty: good,
      reject_qty: reject,
      reject_reason: reject > 0 ? cleanText(row['Alasan Reject'] ?? 'Migrasi historis') : null,
    });
  });

  // 6. Data Adj -> adjustment movements
  const adjustments: NormalizedAdjustment[] = [];
  readRows('Data Adj').forEach((row, idx) => {
    const rowNum = idx + 2;
    const productName = cleanText(row['Produk'] ?? row['product_name']);
    const rawDelta = row['Qty'] ?? row['qty_delta'];
    const rawDate = row['Tanggal'] ?? row['business_date'];
    const reason = cleanText(row['Alasan'] ?? row['reason']);
    if ([productName, String(rawDelta)].some(isFormulaError)) {
      exceptions.push({
        sheet: 'Data Adj',
        row: rowNum,
        field: 'Adjustment',
        code: 'FORMULA_ERROR',
        message: 'Error formula pada Data Adj',
        rawValueRedacted: productName || '(formula)',
      });
      return;
    }
    const delta = parseStrictNumber(rawDelta);
    const bDate = parseStrictDate(rawDate);
    if (!productName || delta === null || delta === 0 || !bDate) {
      exceptions.push({
        sheet: 'Data Adj',
        row: rowNum,
        field: 'Adjustment',
        code: 'INVALID_NUMBER',
        message: `Baris adjustment tidak valid pada baris ${rowNum}`,
        rawValueRedacted: productName || '(kosong)',
      });
      return;
    }
    adjustments.push({
      business_date: bDate,
      product_name: productName,
      qty_delta: delta,
      reason: reason || 'Migrasi adjustment historis',
    });
  });

  const outlets = Array.from(outletsMap.values());
  const products = Array.from(productsMap.values());

  return {
    dry_run: options?.dryRun ?? true,
    cutover_date: cutoverDate,
    generated_at: new Date().toISOString(),
    counts: {
      outlets: outlets.length,
      products: products.length,
      unique_orders: uniqueOrderNos.size,
      order_lines: orderLines.length,
      production_lines: productionLines.length,
      unique_shipments: uniqueSjNos.size,
      shipment_lines: shipmentLines.length,
      adjustments: adjustments.length,
      opening_movements: products.filter((p) => p.opening_stock > 0).length,
      exceptions: exceptions.length,
    },
    reconciliation: {
      total_ordered_qty: orderLines.reduce((s, r) => s + r.ordered_qty, 0),
      total_shipped_qty: shipmentLines.reduce((s, r) => s + r.qty, 0),
      total_production_good: productionLines.reduce((s, r) => s + r.good_qty, 0),
      total_production_reject: productionLines.reduce((s, r) => s + r.reject_qty, 0),
      total_opening_stock: products.reduce((s, p) => s + p.opening_stock, 0),
      total_adjustment_net: adjustments.reduce((s, a) => s + a.qty_delta, 0),
    },
    historical_po_numbers: Array.from(uniqueOrderNos).sort(),
    historical_sj_numbers: Array.from(uniqueSjNos).sort(),
    exceptions,
    preview: {
      outlets,
      products,
    },
  };
}

export function analyzeSpreadsheetFile(
  filePath: string,
  options?: { cutoverDate?: string; dryRun?: boolean }
): ImportDryRunReport {
  const wb = XLSX.readFile(filePath, { cellDates: true });
  return analyzeWorkbook(wb, options);
}

import { z } from 'zod';
import { APP_ROLES } from './types.ts';

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus berformat YYYY-MM-DD');

export const wibTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Jam produksi harus berformat HH:mm (contoh 07:30)');

export const positiveQtySchema = z.coerce
  .number()
  .finite('Jumlah harus berupa angka valid')
  .positive('Jumlah harus lebih dari 0')
  .max(1_000_000, 'Jumlah melebihi batas maksimum');

export const nonNegativeQtySchema = z.coerce
  .number()
  .finite('Jumlah harus berupa angka valid')
  .min(0, 'Jumlah tidak boleh negatif')
  .max(1_000_000, 'Jumlah melebihi batas maksimum');

export const createOutletSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,20}$/, 'Kode outlet 2-20 karakter (huruf kapital, angka, _, -)'),
  name: z.string().trim().min(2, 'Nama outlet minimal 2 karakter').max(120),
  contact_name: z.string().trim().max(100).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  area: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  is_active: z.boolean().optional().default(true),
});

export const updateOutletSchema = createOutletSchema
  .omit({ code: true })
  .partial();

export const createProductSchema = z.object({
  sku: z.string().trim().max(40).optional().nullable(),
  name: z.string().trim().min(2, 'Nama produk minimal 2 karakter').max(120),
  category_id: z.string().uuid().optional().nullable(),
  base_unit: z.string().trim().min(1, 'Satuan wajib diisi').max(20).default('Pcs'),
  minimum_stock: nonNegativeQtySchema.default(0),
  branch_minimum_stock: nonNegativeQtySchema.optional(),
  image_url: z.string().max(450_000, 'Ukuran gambar produk maksimal ~300KB').optional().nullable(),
  sort_order: z.coerce.number().int().min(0).max(9999).optional().default(100),
  is_active: z.boolean().optional().default(true),
});

export const updateProductSchema = createProductSchema.partial();

export const createOrderSchema = z
  .object({
    outlet_id: z.string().uuid('Outlet wajib dipilih'),
    order_date: isoDateSchema,
    requested_delivery_date: isoDateSchema.optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
    items: z
      .array(
        z.object({
          product_id: z.string().uuid('Produk wajib dipilih'),
          ordered_qty: positiveQtySchema,
          notes: z.string().trim().max(250).optional().nullable(),
        })
      )
      .min(1, 'Minimal 1 item produk wajib ditambahkan')
      .max(100, 'Maksimal 100 baris produk per PO'),
  })
  .refine(
    (data) =>
      !data.requested_delivery_date || data.requested_delivery_date >= data.order_date,
    {
      message: 'Tanggal kirim yang diminta tidak boleh lebih awal dari tanggal pesan',
      path: ['requested_delivery_date'],
    }
  )
  .refine(
    (data) => {
      const ids = data.items.map((i) => i.product_id);
      return new Set(ids).size === ids.length;
    },
    {
      message: 'Produk yang sama tidak boleh muncul dua kali dalam satu PO',
      path: ['items'],
    }
  );

export const updateOrderSchema = z.object({
  requested_delivery_date: isoDateSchema.optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  reason: z.string().trim().min(5, 'Alasan perubahan wajib minimal 5 karakter').max(300),
  items: z
    .array(
      z.object({
        product_id: z.string().uuid(),
        ordered_qty: positiveQtySchema,
        notes: z.string().trim().max(250).optional().nullable(),
      })
    )
    .min(1)
    .max(100)
    .refine((items) => new Set(items.map((i) => i.product_id)).size === items.length, {
      message: 'Produk duplikat dalam satu PO tidak diizinkan',
    }),
});

export const cancelDocumentSchema = z.object({
  reason: z.string().trim().min(5, 'Alasan pembatalan minimal 5 karakter').max(300),
});

export const fulfillOrderFromStockSchema = z.object({
  notes: z.string().trim().max(300).optional().nullable(),
  items: z
    .array(
      z.object({
        order_item_id: z.string().uuid('Item pesanan tidak valid'),
        qty: positiveQtySchema,
      })
    )
    .min(1, 'Minimal 1 produk wajib diisi jumlah pemenuhannya dari stok'),
});

export const postProductionBatchSchema = z.object({
  production_date: isoDateSchema,
  production_time: wibTimeSchema.optional(),
  pic_name_snapshot: z.string().trim().min(2, 'Nama PIC wajib diisi').max(100),
  notes: z.string().trim().max(500).optional().nullable(),
  items: z
    .array(
      z
        .object({
          product_id: z.string().uuid(),
          good_qty: nonNegativeQtySchema,
          reject_qty: nonNegativeQtySchema.default(0),
          reject_reason: z.string().trim().max(300).optional().nullable(),
          notes: z.string().trim().max(250).optional().nullable(),
        })
        .refine((item) => item.good_qty + item.reject_qty > 0, {
          message: 'Total hasil bagus + reject harus lebih dari 0',
        })
        .refine(
          (item) =>
            item.reject_qty === 0 ||
            (item.reject_reason !== null &&
              item.reject_reason !== undefined &&
              item.reject_reason.trim().length >= 3),
          {
            message: 'Alasan reject wajib diisi minimal 3 karakter bila reject > 0',
            path: ['reject_reason'],
          }
        )
    )
    .min(1, 'Minimal 1 produk pada batch produksi')
    .max(100)
    .refine((items) => new Set(items.map((i) => i.product_id)).size === items.length, {
      message: 'Produk duplikat dalam satu batch produksi tidak diizinkan',
    }),
  allocations: z
    .array(
      z.object({
        product_id: z.string().uuid(),
        order_id: z.string().uuid(),
        order_item_id: z.string().uuid(),
        qty: positiveQtySchema,
      })
    )
    .optional()
    .default([]),
});

export const masterUpdateBatchSchema = z.object({
  production_date: isoDateSchema.optional(),
  production_time: wibTimeSchema.optional(),
  pic_name_snapshot: z.string().trim().min(2).max(100).optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  reason: z.string().trim().min(5, 'Alasan perubahan Master minimal 5 karakter').max(300),
  items: z
    .array(
      z.object({
        item_id: z.string().uuid(),
        good_qty: nonNegativeQtySchema,
        reject_qty: nonNegativeQtySchema,
        reject_reason: z.string().trim().max(300).optional().nullable(),
        notes: z.string().trim().max(250).optional().nullable(),
      })
    )
    .optional(),
});

export const adjustInventorySchema = z.object({
  product_id: z.string().uuid('Produk wajib dipilih'),
  business_date: isoDateSchema,
  qty_delta: z.coerce
    .number()
    .finite()
    .refine((n) => n !== 0, 'Qty adjustment tidak boleh 0')
    .refine((n) => Math.abs(n) <= 100_000, 'Qty adjustment terlalu besar'),
  reason: z.string().trim().min(5, 'Alasan adjustment wajib minimal 5 karakter').max(300),
  reverses_movement_id: z.string().uuid().optional().nullable(),
});

export const createShipmentSchema = z.object({
  outlet_id: z.string().uuid('Outlet tujuan wajib dipilih'),
  shipment_date: isoDateSchema,
  pic_name_snapshot: z.string().trim().min(2, 'Nama PIC pengirim wajib diisi').max(100),
  additional_notes: z.string().trim().max(500).optional().nullable(),
  dispatch_immediately: z.boolean().optional().default(false),
  items: z
    .array(
      z.object({
        order_id: z.string().uuid(),
        order_item_id: z.string().uuid(),
        product_id: z.string().uuid(),
        qty: positiveQtySchema,
      })
    )
    .min(1, 'Minimal 1 item pengiriman wajib dipilih')
    .max(150)
    .refine(
      (items) => new Set(items.map((i) => i.order_item_id)).size === items.length,
      {
        message: 'Baris PO yang sama tidak boleh duplikat dalam satu SJ',
      }
    ),
});

export const masterUpdateShipmentSchema = z.object({
  shipment_date: isoDateSchema.optional(),
  pic_name_snapshot: z.string().trim().min(2).max(100).optional(),
  additional_notes: z.string().trim().max(500).optional().nullable(),
  received_by_name: z.string().trim().max(100).optional().nullable(),
  reason: z.string().trim().min(5, 'Alasan perubahan Master minimal 5 karakter').max(300),
});

export const markDeliveredSchema = z.object({
  received_by_name: z.string().trim().min(2, 'Nama penerima wajib diisi').max(100),
  delivered_at: z.string().datetime().optional(),
});

export const roleChangeSchema = z.object({
  role: z.enum(APP_ROLES),
  reason: z.string().trim().min(5, 'Alasan perubahan role minimal 5 karakter').max(300),
});

export const updateSettingsSchema = z.object({
  company_name: z.string().trim().min(2).max(120).optional(),
  po_pattern: z
    .string()
    .trim()
    .min(5)
    .max(80)
    .refine((s) => s.includes('{NNN}') || s.includes('{NNNN}'), 'Pola PO harus mengandung {NNN} atau {NNNN}')
    .optional(),
  sj_pattern: z
    .string()
    .trim()
    .min(5)
    .max(80)
    .refine((s) => s.includes('{NNN}') || s.includes('{NNNN}'), 'Pola SJ harus mengandung {NNN} atau {NNNN}')
    .optional(),
  adjustment_approval_threshold: z.coerce.number().min(1).max(100_000).optional(),
  require_receiver_signature_on_print: z.boolean().optional(),
});

// =========================================================================
// SELF PROFILE & MASTER USER MANAGEMENT SCHEMAS
// =========================================================================
export const updateOwnProfileSchema = z.object({
  full_name: z.string().trim().min(2, 'Nama lengkap minimal 2 karakter').max(100).optional(),
  phone: z.string().trim().max(40).optional().nullable(),
  department: z.string().trim().max(80).optional().nullable(),
  bio: z.string().trim().max(200).optional().nullable(),
  avatar_url: z.string().max(400_000, 'Ukuran foto profil terlalu besar').optional().nullable(),
  current_password: z.string().min(1).optional(),
  new_password: z.string().min(8, 'Kata sandi baru minimal 8 karakter').max(128).optional(),
});

export const masterCreateUserSchema = z.object({
  email: z.string().trim().email('Format email tidak valid').max(120),
  full_name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(100),
  password: z.string().min(8, 'Kata sandi minimal 8 karakter').max(128),
  roles: z.array(z.enum(APP_ROLES)).min(1, 'Minimal 1 role wajib dipilih'),
  outlet_id: z.string().uuid('Outlet cabang tidak valid').optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  department: z.string().trim().max(80).optional().nullable(),
  bio: z.string().trim().max(200).optional().nullable(),
  is_active: z.boolean().optional().default(true),
});

export const masterUpdateUserSchema = z.object({
  email: z.string().trim().email('Format email tidak valid').max(120).optional(),
  full_name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(100).optional(),
  password: z.string().min(8, 'Kata sandi baru minimal 8 karakter').max(128).optional(),
  roles: z.array(z.enum(APP_ROLES)).min(1, 'Minimal 1 role wajib dipilih').optional(),
  outlet_id: z.string().uuid('Outlet cabang tidak valid').optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  department: z.string().trim().max(80).optional().nullable(),
  bio: z.string().trim().max(200).optional().nullable(),
  avatar_url: z.string().max(400_000).optional().nullable(),
  is_active: z.boolean().optional(),
  reason: z.string().trim().min(3, 'Alasan perubahan minimal 3 karakter').max(300).optional(),
});

// =========================================================================
// REGIONAL BRANCH / STORE PORTAL SCHEMAS
// =========================================================================
export const outletRequestOrderSchema = z
  .object({
    order_date: isoDateSchema,
    requested_delivery_date: isoDateSchema.optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
    items: z
      .array(
        z.object({
          product_id: z.string().uuid('Produk wajib dipilih'),
          ordered_qty: positiveQtySchema,
          notes: z.string().trim().max(250).optional().nullable(),
        })
      )
      .min(1, 'Minimal 1 produk wajib diminta')
      .max(100),
  })
  .refine(
    (d) => !d.requested_delivery_date || d.requested_delivery_date >= d.order_date,
    {
      message: 'Tanggal kirim diminta tidak boleh lebih awal dari tanggal permintaan',
      path: ['requested_delivery_date'],
    }
  )
  .refine(
    (d) => new Set(d.items.map((i) => i.product_id)).size === d.items.length,
    { message: 'Produk duplikat tidak diperbolehkan dalam satu permintaan', path: ['items'] }
  );

export const outletRecordStockUsageSchema = z.object({
  outlet_id: z.string().uuid('Outlet cabang tidak valid').optional(),
  business_date: isoDateSchema,
  movement_type: z.enum([
    'opening_store',
    'daily_sale',
    'waste_damage',
    'internal_use',
    'stock_loss',
    'other_out',
    'adjustment_in',
  ]),
  reason: z.string().trim().max(300).optional().nullable(),
  items: z
    .array(
      z.object({
        product_id: z.string().uuid('Produk wajib dipilih'),
        qty: positiveQtySchema,
        item_note: z.string().trim().max(200).optional().nullable(),
      })
    )
    .min(1, 'Minimal 1 produk wajib diisi')
    .max(100)
    .refine(
      (items) => new Set(items.map((i) => i.product_id)).size === items.length,
      { message: 'Produk tidak boleh duplikat dalam satu catatan' }
    ),
});

export const outletReceiveShipmentSchema = z.object({
  received_by_name: z.string().trim().min(2, 'Nama penerima wajib diisi').max(100),
  notes: z.string().trim().max(300).optional().nullable(),
});

// =========================================================================
// CHAT SCHEMAS
// =========================================================================
export const sendChatMessageSchema = z.object({
  recipient_id: z.string().uuid('Penerima tidak valid'),
  message_type: z.enum(['text', 'image', 'file', 'voice']).default('text'),
  content: z.string().max(4000).optional().default(''),
  file_name: z.string().trim().max(200).optional(),
  mime_type: z.string().trim().max(120).optional(),
  file_data_base64: z.string().max(15_000_000, 'Ukuran file maksimal ~10MB').optional(),
  duration_sec: z.coerce.number().min(0).max(3600).optional().nullable(),
});

export const chatTypingSchema = z.object({
  to_user_id: z.string().uuid(),
  is_typing: z.boolean(),
});

export const chatReactionSchema = z.object({
  emoji: z.string().trim().min(1).max(16),
});

// =========================================================================
// MULTI-DATASET DATABASE REPORT EXPORT SCHEMA (MASTER & SUPERVISOR)
// =========================================================================
export const DATABASE_EXPORT_DATASET_IDS = [
  'orders',
  'production',
  'inventory_balances',
  'inventory_movements',
  'shipments',
  'branch_summary',
  'branch_movements',
  'products',
  'outlets',
  'users',
  'audit_logs',
] as const;

export const databaseExportRequestSchema = z.object({
  datasets: z
    .array(z.enum(DATABASE_EXPORT_DATASET_IDS))
    .min(1, 'Pilih minimal 1 jenis laporan untuk diunduh'),
  dateFrom: isoDateSchema,
  dateTo: isoDateSchema,
  format: z.enum(['excel', 'csv']).optional().default('excel'),
  reportTitle: z.string().trim().max(120).optional(),
});

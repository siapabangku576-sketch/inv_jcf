import type { AppSettings } from './types.ts';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  company_name: 'Jakarta Cheese Factory',
  po_pattern: 'PO/{KODE_OUTLET}/{NNN}/{ROMAWI_BULAN}/{TAHUN}',
  sj_pattern: 'SJ/{NNNN}/{ROMAWI_BULAN}/{TAHUN}',
  adjustment_approval_threshold: 50,
  allow_negative_stock: false,
  require_receiver_signature_on_print: true,
  business_timezone: 'Asia/Jakarta',
  raw_material_categories: [
    'Dairy & Keju',
    'Telur & Segar',
    'Bahan Kering',
    'Cokelat & Perisa',
    'Pastry & Crust',
    'Kemasan',
  ],
  product_units: ['Pcs', 'Box', 'Tray', 'Loyang', 'Pack'],
  reject_reasons: [
    'Permukaan retak oven',
    'Gosong / overbaked',
    'Tekstur bantat / kempes',
    'Kemasan rusak / penyok',
    'Bentuk tidak sesuai standar QC',
  ],
  outlet_areas: [
    'Jakarta Timur',
    'Jakarta Selatan',
    'Jakarta Utara',
    'Jakarta Barat',
    'Jakarta Pusat',
    'Tangerang Selatan',
    'Bekasi',
    'Depok',
  ],
};

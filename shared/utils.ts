import type { OrderItemProgress, OrderOperationalStatus, StockHealthStatus } from './types.ts';

const ROMAN_MONTHS = [
  'I', 'II', 'III', 'IV', 'V', 'VI',
  'VII', 'VIII', 'IX', 'X', 'XI', 'XII',
] as const;

export function monthToRoman(month1to12: number): string {
  if (!Number.isInteger(month1to12) || month1to12 < 1 || month1to12 > 12) {
    throw new Error(`Bulan tidak valid: ${month1to12}`);
  }
  return ROMAN_MONTHS[month1to12 - 1];
}

export function getJakartaDateParts(date: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  isoDate: string;
  periodMonth: string;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? '2026');
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? '1');
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return {
    year,
    month,
    day,
    isoDate: `${year}-${mm}-${dd}`,
    periodMonth: `${year}-${mm}-01`,
  };
}

export function parseIsoDateParts(isoDate: string): {
  year: number;
  month: number;
  day: number;
  periodMonth: string;
} {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    throw new Error(`Format tanggal tidak valid (gunakan YYYY-MM-DD): ${isoDate}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return {
    year,
    month,
    day,
    periodMonth: `${match[1]}-${match[2]}-01`,
  };
}

export function formatJakartaDateTime(isoUtc: string | null | undefined): string {
  if (!isoUtc) return '—';
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return isoUtc;
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d) + ' WIB';
}

export function formatJakartaDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!parts) return isoDate;
  const d = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 5, 0, 0));
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function formatDocumentNumber(
  pattern: string,
  params: {
    outletCode?: string;
    seq: number;
    month: number;
    year: number;
  }
): string {
  const roman = monthToRoman(params.month);
  return pattern
    .replaceAll('{KODE_OUTLET}', params.outletCode ?? '')
    .replaceAll('{NNNN}', String(params.seq).padStart(4, '0'))
    .replaceAll('{NNN}', String(params.seq).padStart(3, '0'))
    .replaceAll('{ROMAWI_BULAN}', roman)
    .replaceAll('{TAHUN}', String(params.year));
}

export function roundQty(val: number): number {
  return Math.round(val * 1000) / 1000;
}

/**
 * Computes Order operational status strictly from items, allocations, shipped qty, and cancellation timestamp.
 * Matches Section 4 of CheeseOps specification.
 */
export function computeOrderStatus(
  items: Pick<OrderItemProgress, 'ordered_qty' | 'allocated_good_qty' | 'shipped_qty'>[],
  cancelledAt: string | null
): OrderOperationalStatus {
  const totalOrdered = roundQty(items.reduce((s, i) => s + i.ordered_qty, 0));
  const totalAllocated = roundQty(items.reduce((s, i) => s + i.allocated_good_qty, 0));
  const totalShipped = roundQty(items.reduce((s, i) => s + i.shipped_qty, 0));

  if (cancelledAt && totalShipped === 0) {
    return 'Dibatalkan';
  }

  if (items.length > 0 && items.every((i) => roundQty(i.shipped_qty) >= roundQty(i.ordered_qty))) {
    return 'Terkirim';
  }

  if (totalShipped > 0) {
    return 'Parsial';
  }

  if (totalAllocated <= 0) {
    return 'Menunggu produksi';
  }

  const allProduced =
    items.length > 0 && items.every((i) => roundQty(i.allocated_good_qty) >= roundQty(i.ordered_qty));
  if (allProduced && totalOrdered > 0) {
    return 'Siap dikirim';
  }

  return 'Produksi';
}

export function computeStockStatus(onHand: number, minimumStock: number): StockHealthStatus {
  if (onHand <= 0) return 'HABIS';
  if (onHand <= minimumStock) return 'MENIPIS';
  return 'AMAN';
}

export function computeRawMaterialStatus(
  stock: number,
  minimumStock: number
): 'AMAN' | 'MENIPIS' | 'HABIS' | 'MINUS' {
  if (stock < 0) return 'MINUS';
  if (stock === 0) return 'HABIS';
  if (stock <= minimumStock) return 'MENIPIS';
  return 'AMAN';
}

export function formatIdr(amount: number): string {
  const rounded = Math.round(amount || 0);
  const absFormatted = Math.abs(rounded).toLocaleString('id-ID');
  return rounded < 0 ? `-Rp ${absFormatted}` : `Rp ${absFormatted}`;
}

/**
 * Neutralizes CSV formula injection (Excel / Google Sheets / LibreOffice)
 * Prefixes values starting with =, +, -, @, \t, or \r with a single apostrophe (').
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildSafeCsv(headers: string[], rows: unknown[][]): string {
  const BOM = '\uFEFF';
  const lines = [
    headers.map(sanitizeCsvCell).join(','),
    ...rows.map((row) => row.map(sanitizeCsvCell).join(',')),
  ];
  return BOM + lines.join('\r\n');
}

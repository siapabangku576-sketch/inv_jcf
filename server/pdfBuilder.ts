import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import type { Shipment } from '@shared/types.ts';
import { formatJakartaDate, formatJakartaDateTime } from '@shared/utils.ts';
import type { ExportSheet, ExportWorkbookMeta } from './exportBuilder.ts';

export type PdfPaperSize =
  | 'A4_PORTRAIT'
  | 'A4_LANDSCAPE'
  | 'F4_LANDSCAPE'
  | 'LETTER_LANDSCAPE';

const PAPER_DIMENSIONS: Record<PdfPaperSize, { width: number; height: number; label: string }> = {
  A4_PORTRAIT: { width: 595.28, height: 841.89, label: 'A4 Portrait' },
  A4_LANDSCAPE: { width: 841.89, height: 595.28, label: 'A4 Landscape' },
  F4_LANDSCAPE: { width: 935.43, height: 609.45, label: 'F4 / Folio Landscape' },
  LETTER_LANDSCAPE: { width: 792, height: 612, label: 'Letter Landscape' },
};

// Jakarta Cheese Factory Brand Palette (Obsidian Charcoal + Signature Cheese Gold + Clean Ivory)
const C = {
  obsidian: '#111214',
  charcoal: '#1B1D22',
  charcoalSoft: '#272A32',
  gold: '#E6AE24',
  goldLight: '#F4C954',
  goldDeep: '#A6740A',
  goldTint: '#FDF8E8',
  goldBorder: '#EDD388',
  ivory: '#FAF9F5',
  white: '#FFFFFF',
  border: '#E7E3D9',
  borderSoft: '#EFECE4',
  ink: '#16181D',
  inkSoft: '#3A3E47',
  muted: '#6B707C',
  emeraldBg: '#ECFDF5',
  emeraldText: '#047857',
  emeraldBorder: '#A7F3D0',
  emeraldSolid: '#10B981',
  amberBg: '#FEF8E6',
  amberText: '#9A6700',
  amberBorder: '#F3D27A',
  roseBg: '#FFF1F2',
  roseText: '#BE123C',
  roseBorder: '#FECDD3',
  roseSolid: '#E11D48',
  slateBg: '#F1F5F9',
  slateText: '#334155',
  slateBorder: '#CBD5E1',
};

let cachedJcfLogo: Buffer | null | undefined;
let cachedDaySheetLogo: Buffer | null | undefined;

function loadPublicAsset(filename: string): Buffer | null {
  const candidates = [
    path.resolve(process.cwd(), 'client', 'public', filename),
    path.resolve(process.cwd(), 'dist', filename),
    path.resolve(process.cwd(), 'public', filename),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return fs.readFileSync(p);
      }
    } catch {
      // try next path
    }
  }
  return null;
}

function getJcfLogo(): Buffer | null {
  if (cachedJcfLogo === undefined) {
    cachedJcfLogo = loadPublicAsset('jcf-logo.png');
  }
  return cachedJcfLogo;
}

function getDaySheetLogo(): Buffer | null {
  if (cachedDaySheetLogo === undefined) {
    cachedDaySheetLogo = loadPublicAsset('daysheet-logo.png');
  }
  return cachedDaySheetLogo;
}

function cleanText(input: unknown, preserveNewlines = false): string {
  if (input === null || input === undefined) return '-';
  const raw = String(input)
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00b7/g, ' | ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
  if (preserveNewlines) {
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.replace(/[^\x20-\x7E\xA0-\xFF]/g, '').trim())
      .filter((line) => line.length > 0);
    return lines.length > 0 ? lines.join('\n') : '-';
  }
  const s = raw
    .replace(/\r?\n/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
    .trim();
  return s.length > 0 ? s : '-';
}

function isNumericCell(val: string): boolean {
  const s = val.trim();
  if (!s || s === '-') return false;
  return /^[+-]?\d[\d.,]*(\s*(%|Pcs|Box|Kg|unit|PO|SJ|Batch))?$/i.test(s);
}

interface PillStyle {
  bg: string;
  text: string;
  border: string;
}

function getStatusPillStyle(headerName: string, rawVal: string): PillStyle | null {
  const h = headerName.toLowerCase();
  const isStatusCol =
    h.includes('status') || h.includes('kategori') || h.includes('kondisi') || h.includes('keadaan');
  if (!isStatusCol) return null;

  const v = rawVal.trim().toLowerCase();
  if (!v || v === '-') return null;

  if (
    /^(aman|terkirim|delivered|selesai|aktif|online|disetujui|approved|terpenuhi|normal)$/.test(v) ||
    v.includes('delivered') ||
    v.includes('terkirim') ||
    v.includes('penjualan harian') ||
    v.includes('terima barang')
  ) {
    return { bg: C.emeraldBg, text: C.emeraldText, border: C.emeraldBorder };
  }

  if (
    /^(menipis|dispatched|parsial|siap dikirim|in-transit|pending|menunggu)$/.test(v) ||
    v.includes('dispatched') ||
    v.includes('in-transit') ||
    v.includes('menipis') ||
    v.includes('siap') ||
    v.includes('parsial') ||
    v.includes('tester') ||
    v.includes('display')
  ) {
    return { bg: C.amberBg, text: C.amberText, border: C.amberBorder };
  }

  if (
    /^(habis|dibatalkan|cancelled|canceled|reject|ditolak|rejected|nonaktif|rusak|hilang)$/.test(v) ||
    v.includes('batal') ||
    v.includes('cancel') ||
    v.includes('habis') ||
    v.includes('rusak') ||
    v.includes('hilang') ||
    v.includes('reject') ||
    v.includes('expired')
  ) {
    return { bg: C.roseBg, text: C.roseText, border: C.roseBorder };
  }

  return { bg: C.slateBg, text: C.slateText, border: C.slateBorder };
}

const COMPACT_HEADER_ALIASES: Record<string, string> = {
  'tanggal po': 'Tgl PO',
  'sumber pesanan': 'Sumber',
  'qty dipesan': 'Pesan',
  'qty teralokasi': 'Alokasi',
  'qty terkirim': 'Terkirim',
  'sisa produksi': 'Sisa Prod.',
  'sisa belum sj': 'Belum SJ',
  'tanggal produksi': 'Tgl Prod.',
  'jam produksi': 'Jam WIB',
  'hasil bagus': 'Bagus',
  'hasil reject': 'Reject',
  'teralokasi po': 'Alok. PO',
  'masuk stok bebas': 'Stok Bebas',
  'dibuat oleh (creator)': 'Creator',
  'pic edit terakhir': 'Editor Akhir',
  'waktu update terakhir (wib)': 'Update (WIB)',
  'tanggal kirim': 'Tgl Kirim',
  'total qty kirim': 'Qty Kirim',
  'batas aman pusat': 'Min. Pusat',
  'batas aman cabang': 'Min. Cabang',
  'stok fisik pusat': 'Stok Pusat',
  'in-transit (di jalan)': 'In-Transit',
};

/**
 * When a wide database export sheet has > 10 columns, merge redundant code/name and audit
 * columns cleanly so every column in the PDF has generous room and zero mid-word breaks.
 */
function compactWideSheetForPdf(sheet: ExportSheet): ExportSheet {
  if (sheet.id.startsWith('rm_matrix')) return sheet;
  if (sheet.headers.length <= 10) return sheet;

  const lower = sheet.headers.map((h) => h.trim().toLowerCase());
  const codeIdx = lower.findIndex((h) => h === 'kode cabang' || h === 'kode outlet');
  const nameIdx = lower.findIndex((h) => h === 'nama cabang' || h === 'nama outlet');
  const creatorIdx = lower.findIndex((h) => h.includes('dibuat oleh') || h === 'creator');
  const editorIdx = lower.findIndex((h) => h.includes('pic edit terakhir'));
  const updatedIdx = lower.findIndex((h) => h.includes('waktu update'));

  const skipCols = new Set<number>();
  const mergeCabang = codeIdx !== -1 && nameIdx !== -1;
  if (mergeCabang) skipCols.add(codeIdx);

  const mergeAudit = creatorIdx !== -1 && (editorIdx !== -1 || updatedIdx !== -1);
  if (mergeAudit) {
    if (editorIdx !== -1) skipCols.add(editorIdx);
    if (updatedIdx !== -1) skipCols.add(updatedIdx);
  }

  const newHeaders: string[] = [];
  const colSpecs: Array<
    | { kind: 'single'; idx: number }
    | { kind: 'cabang'; codeIdx: number; nameIdx: number }
    | { kind: 'audit'; creatorIdx: number; editorIdx: number; updatedIdx: number }
  > = [];

  for (let i = 0; i < sheet.headers.length; i++) {
    if (skipCols.has(i)) continue;
    if (mergeCabang && i === nameIdx) {
      newHeaders.push('Cabang / Outlet');
      colSpecs.push({ kind: 'cabang', codeIdx, nameIdx });
    } else if (mergeAudit && i === creatorIdx) {
      newHeaders.push('PIC & Update');
      colSpecs.push({ kind: 'audit', creatorIdx, editorIdx, updatedIdx });
    } else {
      const rawH = sheet.headers[i];
      const alias = COMPACT_HEADER_ALIASES[rawH.trim().toLowerCase()];
      newHeaders.push(alias ?? rawH);
      colSpecs.push({ kind: 'single', idx: i });
    }
  }

  const newRows = sheet.rows.map((row) =>
    colSpecs.map((spec) => {
      if (spec.kind === 'single') return row[spec.idx];
      if (spec.kind === 'cabang') {
        const code = cleanText(row[spec.codeIdx]);
        const name = cleanText(row[spec.nameIdx]);
        if (code === '-' && name === '-') return '-';
        return code !== '-' ? `[${code}] ${name}` : name;
      }
      const creator = cleanText(row[spec.creatorIdx]);
      const editor = spec.editorIdx !== -1 ? cleanText(row[spec.editorIdx]) : '-';
      const upd = spec.updatedIdx !== -1 ? cleanText(row[spec.updatedIdx]) : '-';
      const who = editor !== '-' && editor !== creator ? `${creator} / ${editor}` : creator;
      return upd !== '-' ? `${who} (${upd})` : who;
    })
  );

  return {
    ...sheet,
    headers: newHeaders,
    rows: newRows,
  };
}

/**
 * Compute balanced, readable column widths using real Helvetica font metrics.
 * Guarantees Status pills stay 1-line and headers never break mid-word.
 */
function computeColumnWidths(
  doc: PDFKit.PDFDocument,
  headers: string[],
  rows: unknown[][],
  contentW: number,
  fontSize: number,
  cellPadX: number
): number[] {
  const colCount = Math.max(headers.length, 1);

  const mins: number[] = [];
  const desireds: number[] = [];

  headers.forEach((h, ci) => {
    const hl = h.toLowerCase();
    const cleanH = cleanText(h).toUpperCase();
    doc.font('Helvetica-Bold').fontSize(fontSize);
    const headerW = doc.widthOfString(cleanH) + cellPadX * 2 + 4;
    const longestHdrWord = cleanH
      .split(/\s+/)
      .reduce((m, word) => Math.max(m, doc.widthOfString(word)), 0);
    const wordFloor = longestHdrWord + cellPadX * 2 + 4;

    const isStatusCol =
      hl.includes('status') || hl.includes('kategori') || hl.includes('kondisi') || hl.includes('keadaan');

    doc.font(isStatusCol ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize);
    let maxDataW = 0;
    let avgDataW = 0;
    const sample = rows.slice(0, 40);
    for (const r of sample) {
      const txt = cleanText(r[ci]);
      const w = doc.widthOfString(txt) + cellPadX * 2 + (isStatusCol ? 16 : 6);
      if (w > maxDataW) maxDataW = w;
      avgDataW += w;
    }
    if (sample.length > 0) avgDataW /= sample.length;

    const isLongTextCol =
      hl.includes('nama') ||
      hl.includes('produk') ||
      hl.includes('barang') ||
      hl.includes('keterangan') ||
      hl.includes('catatan') ||
      hl.includes('alasan') ||
      hl.includes('daftar') ||
      hl.includes('outlet') ||
      hl.includes('cabang') ||
      hl.includes('pic');

    const isCompactCol =
      !isStatusCol &&
      (hl.includes('qty') ||
        hl.includes('pesan') ||
        hl.includes('alok') ||
        hl.includes('terkirim') ||
        hl.includes('sisa') ||
        hl.includes('belum') ||
        hl.includes('stok') ||
        hl.includes('bagus') ||
        hl.includes('reject') ||
        hl.includes('jam') ||
        hl.includes('%') ||
        hl.includes('sku') ||
        hl.includes('kode') ||
        hl.includes('satuan') ||
        hl === 'no');

    // Hard minimum so Status pills ALWAYS stay on 1 crisp line and header words never split
    const minW = isStatusCol
      ? Math.min(Math.max(maxDataW, wordFloor, 64), 108)
      : isCompactCol
        ? Math.max(wordFloor, 36)
        : isLongTextCol
          ? Math.max(wordFloor, 72)
          : Math.max(wordFloor, 48);

    const maxW = isStatusCol ? 112 : isLongTextCol ? 195 : isCompactCol ? 78 : 130;
    const desired = isStatusCol
      ? Math.max(maxDataW, headerW)
      : Math.max(headerW * 0.9, avgDataW * 0.65 + maxDataW * 0.35);

    mins.push(minW);
    desireds.push(Math.min(Math.max(desired, minW), maxW));
  });

  const sumMins = mins.reduce((a, b) => a + b, 0);
  if (sumMins >= contentW) {
    // Still proportional if table is extremely wide, prioritizing minimums
    const scale = contentW / (sumMins || colCount);
    return mins.map((m) => m * scale);
  }

  const extraAvailable = contentW - sumMins;
  const extras = desireds.map((d, i) => Math.max(0, d - mins[i]));
  const sumExtras = extras.reduce((a, b) => a + b, 0);

  if (sumExtras <= 0) {
    const pad = extraAvailable / colCount;
    return mins.map((m) => m + pad);
  }

  return mins.map((m, i) => m + (extras[i] / sumExtras) * extraAvailable);
}

/**
 * Executive Corporate PDF Generator powered by PDFKit.
 * Aligned 100% with Jakarta Cheese Factory Obsidian & Gold brand identity:
 * - Embedded JCF official logo in rounded Obsidian & Gold masthead
 * - Clean 4-card metadata strip
 * - Visual KPI cards & grouped bar chart for dashboard/trend reports
 * - Auto-wrapped multi-line tables with soft horizontal hairlines & pastel status pills
 * - Executive approval signature block & DaySheet.id branded footer with exact page numbers
 */
export async function buildCorporatePdfBuffer(
  meta: ExportWorkbookMeta & { timeRangeLabel?: string },
  sheets: ExportSheet[],
  paperSize: PdfPaperSize = 'A4_LANDSCAPE'
): Promise<Buffer> {
  const dim = PAPER_DIMENSIONS[paperSize] ?? PAPER_DIMENSIONS.A4_LANDSCAPE;
  const W = dim.width;
  const H = dim.height;
  const marginX = 36;
  const marginTop = 28;
  const footerReserve = 48;
  const contentW = W - marginX * 2;
  const maxBodyY = H - footerReserve;

  const doc = new PDFDocument({
    size: [W, H],
    pdfVersion: '1.4',
    margins: { top: marginTop, bottom: 0, left: marginX, right: marginX },
    bufferPages: true,
    autoFirstPage: true,
    info: {
      Title: cleanText(meta.reportTitle),
      Author: `${cleanText(meta.companyName)} — ${cleanText(meta.picName)}`,
      Subject: `Laporan Operasional WMS (${meta.dateFrom} s/d ${meta.dateTo})`,
      Creator: 'CheeseOps WMS · Powered by DaySheet.id',
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const donePromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const totalRowsAll = sheets.reduce((sum, s) => sum + s.rows.length, 0);
  const jcfLogo = getJcfLogo();
  const daySheetLogo = getDaySheetLogo();
  const docRef = `JCF-${meta.dateTo.replace(/-/g, '')}`;

  let cursorY = marginTop;

  // =========================================================================
  // HEADER RENDERERS (Page 1 Luxury Masthead + Continuation Header)
  // =========================================================================
  const drawFirstPageHeader = () => {
    const bannerH = 78;
    const bannerY = marginTop;

    // Deep Obsidian Rounded Masthead
    doc.save();
    doc.roundedRect(marginX, bannerY, contentW, bannerH, 10).fill(C.obsidian);

    // Subtle Gold Accent Ribbon along top edge
    doc.save();
    doc.roundedRect(marginX, bannerY, contentW, bannerH, 10).clip();
    doc.rect(marginX, bannerY, contentW, 3.5).fill(C.gold);
    // Warm subtle corner glow accent on right
    doc.circle(marginX + contentW - 24, bannerY + bannerH + 10, 88).fillOpacity(0.08).fill(C.gold);
    doc.fillOpacity(1);
    doc.rect(marginX, bannerY + bannerH - 1.5, contentW, 1.5).fill(C.gold);
    doc.restore();

    // Embedded JCF Logo in clean framed box
    const logoSize = 50;
    const logoX = marginX + 16;
    const logoY = bannerY + (bannerH - logoSize) / 2 + 1;
    doc.roundedRect(logoX - 1.5, logoY - 1.5, logoSize + 3, logoSize + 3, 9)
      .lineWidth(1)
      .fillAndStroke('#141414', C.gold);

    if (jcfLogo) {
      doc.save();
      doc.roundedRect(logoX, logoY, logoSize, logoSize, 8).clip();
      doc.image(jcfLogo, logoX, logoY, { fit: [logoSize, logoSize], align: 'center', valign: 'center' });
      doc.restore();
    } else {
      doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(14)
        .text('JCF', logoX, logoY + 17, { width: logoSize, align: 'center' });
    }

    // Right Document Pill Badge
    const badgeW = 148;
    const badgeH = 46;
    const badgeX = marginX + contentW - badgeW - 16;
    const badgeY = bannerY + (bannerH - badgeH) / 2 + 1;

    doc.roundedRect(badgeX, badgeY, badgeW, badgeH, 7)
      .lineWidth(0.9)
      .fillAndStroke('#1B1D22', C.gold);

    doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(8)
      .text('CHEESEOPS ERP / WMS', badgeX + 10, badgeY + 9, { width: badgeW - 20 });
    doc.fillColor('#E4E4E7').font('Helvetica').fontSize(7.2)
      .text(`Kertas: ${dim.label}`, badgeX + 10, badgeY + 21, { width: badgeW - 20 });
    doc.fillColor('#A1A1AA').font('Helvetica-Bold').fontSize(6.8)
      .text(`Ref: ${docRef}`, badgeX + 10, badgeY + 32, { width: badgeW - 20 });

    // Center-Left Titles
    const textX = logoX + logoSize + 15;
    const textW = badgeX - textX - 16;

    doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(7.5)
      .text(
        `${cleanText(meta.companyName).toUpperCase()}   |   OFFICIAL OPERATIONAL REPORT`,
        textX,
        bannerY + 13,
        { width: textW, lineBreak: false }
      );

    doc.fillColor(C.white).font('Helvetica-Bold').fontSize(14)
      .text(cleanText(meta.reportTitle), textX, bannerY + 26, {
        width: textW,
        height: 28,
        ellipsis: true,
      });

    doc.fillColor('#B4B8C2').font('Helvetica').fontSize(7.8)
      .text(
        'Dokumen Resmi Operasional, Inventaris & Audit Internal  |  Zona Waktu Asia/Jakarta (WIB)',
        textX,
        bannerY + 57,
        { width: textW, lineBreak: false }
      );

    doc.restore();

    // 4-Card Executive Metadata Strip
    const stripY = bannerY + bannerH + 12;
    const cardGap = 9;
    const cardH = 44;
    const cardW = (contentW - cardGap * 3) / 4;

    const metaCards = [
      {
        label: 'PERIODE LAPORAN',
        value: `${meta.dateFrom} s/d ${meta.dateTo}`,
        sub: meta.timeRangeLabel ? `Jam: ${meta.timeRangeLabel}` : 'Seluruh Jam Operasional',
      },
      {
        label: 'PIC PENGUNDUH',
        value: cleanText(meta.picName),
        sub: cleanText(meta.picRoles || 'Manajemen'),
      },
      {
        label: 'TANGGAL DIBUAT (WIB)',
        value: cleanText(meta.generatedAtWib),
        sub: 'Tersinkron Realtime Database',
      },
      {
        label: 'CAKUPAN DOKUMEN',
        value: `${sheets.length} Sub-Laporan`,
        sub: `${totalRowsAll.toLocaleString('id-ID')} Total Baris Data`,
      },
    ];

    metaCards.forEach((card, idx) => {
      const cx = marginX + idx * (cardW + cardGap);
      doc.save();
      doc.roundedRect(cx, stripY, cardW, cardH, 7)
        .lineWidth(0.75)
        .fillAndStroke(C.ivory, C.border);

      // Left Gold Vertical Accent Bar
      doc.roundedRect(cx, stripY, cardW, cardH, 7).clip();
      doc.rect(cx, stripY, 3, cardH).fill(C.gold);
      doc.restore();

      doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(6.5)
        .text(card.label, cx + 10, stripY + 7, { width: cardW - 16, lineBreak: false });
      doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(8.8)
        .text(card.value, cx + 10, stripY + 17, { width: cardW - 16, lineBreak: false, ellipsis: true });
      doc.fillColor(C.muted).font('Helvetica').fontSize(7)
        .text(card.sub, cx + 10, stripY + 30, { width: cardW - 16, lineBreak: false, ellipsis: true });
    });

    cursorY = stripY + cardH + 16;
  };

  const drawContinuationHeader = () => {
    const hdrH = 26;
    const hdrY = marginTop;

    doc.save();
    doc.roundedRect(marginX, hdrY, contentW, hdrH, 6).fill(C.obsidian);
    doc.roundedRect(marginX, hdrY, contentW, hdrH, 6).clip();
    doc.rect(marginX, hdrY + hdrH - 2, contentW, 2).fill(C.gold);
    doc.restore();

    doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(8)
      .text(cleanText(meta.companyName).toUpperCase(), marginX + 12, hdrY + 8.5, { continued: true })
      .fillColor('#D4D4D8').font('Helvetica')
      .text(`   |   ${cleanText(meta.reportTitle)}`, { width: contentW - 185, lineBreak: false, ellipsis: true });

    doc.fillColor('#D4D4D8').font('Helvetica').fontSize(7.5)
      .text(`Periode: ${meta.dateFrom} s/d ${meta.dateTo}`, marginX + contentW - 170, hdrY + 8.5, {
        width: 158,
        align: 'right',
        lineBreak: false,
      });

    cursorY = hdrY + hdrH + 14;
  };

  const addNewPage = () => {
    doc.addPage({ size: [W, H], margins: { top: marginTop, bottom: 0, left: marginX, right: marginX } });
    drawContinuationHeader();
  };

  const ensureSpace = (needed: number) => {
    if (cursorY + needed > maxBodyY) {
      addNewPage();
    }
  };

  // =========================================================================
  // SECTION BANNER HELPER
  // =========================================================================
  const drawSectionBanner = (index: number, title: string, rowCount: number, isContinuation = false) => {
    const secH = 26;
    ensureSpace(secH + 40);

    // Subtle section underline + numbered obsidian pill
    const pillW = 28;
    doc.roundedRect(marginX, cursorY, pillW, 20, 5).fill(C.obsidian);
    doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(8.5)
      .text(String(index + 1).padStart(2, '0'), marginX, cursorY + 5.5, {
        width: pillW,
        align: 'center',
        lineBreak: false,
      });

    const displayTitle = isContinuation ? `${cleanText(title)} (lanjutan)` : cleanText(title);
    doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(10.5)
      .text(displayTitle, marginX + pillW + 10, cursorY + 4.5, {
        width: contentW - pillW - 110,
        lineBreak: false,
        ellipsis: true,
      });

    // Right row count pill
    const countText = `${rowCount.toLocaleString('id-ID')} baris`;
    const countW = Math.max(58, doc.font('Helvetica-Bold').fontSize(7.2).widthOfString(countText) + 16);
    doc.roundedRect(marginX + contentW - countW, cursorY + 2, countW, 16, 8)
      .lineWidth(0.6)
      .fillAndStroke(C.goldTint, C.goldBorder);
    doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(7.2)
      .text(countText, marginX + contentW - countW, cursorY + 6, {
        width: countW,
        align: 'center',
        lineBreak: false,
      });

    // Elegant gold hairline separator
    doc.moveTo(marginX, cursorY + 24)
      .lineTo(marginX + contentW, cursorY + 24)
      .lineWidth(0.8)
      .strokeColor(C.border)
      .stroke();
    doc.moveTo(marginX, cursorY + 24)
      .lineTo(marginX + 86, cursorY + 24)
      .lineWidth(1.5)
      .strokeColor(C.gold)
      .stroke();

    cursorY += 30;
  };

  // =========================================================================
  // SPECIAL VISUAL BLOCK 1: EXECUTIVE KPI GRID (for Dashboard KPI sheet)
  // =========================================================================
  const drawKpiCardsSection = (sIdx: number, sheet: ExportSheet) => {
    drawSectionBanner(sIdx, sheet.title, sheet.rows.length);

    const cols = paperSize === 'A4_PORTRAIT' ? 2 : 3;
    const gap = 10;
    const cardW = (contentW - gap * (cols - 1)) / cols;
    const cardH = 58;

    for (let i = 0; i < sheet.rows.length; i += cols) {
      ensureSpace(cardH + 10);
      const slice = sheet.rows.slice(i, i + cols);
      slice.forEach((row, cIdx) => {
        const cx = marginX + cIdx * (cardW + gap);
        const label = cleanText(row[0]);
        const value = cleanText(row[1]);
        const desc = cleanText(row[2]);

        const isRejectOrAlert =
          label.toLowerCase().includes('reject') || label.toLowerCase().includes('batas aman');
        const isGood = label.toLowerCase().includes('bagus') || label.toLowerCase().includes('pengiriman');
        const accentColor = isRejectOrAlert ? C.roseSolid : isGood ? C.emeraldSolid : C.gold;

        doc.save();
        doc.roundedRect(cx, cursorY, cardW, cardH, 8)
          .lineWidth(0.8)
          .fillAndStroke(C.white, C.border);
        doc.roundedRect(cx, cursorY, cardW, cardH, 8).clip();
        doc.rect(cx, cursorY, cardW, 3).fill(accentColor);
        doc.restore();

        doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(7.2)
          .text(label.toUpperCase(), cx + 11, cursorY + 10, {
            width: cardW - 22,
            lineBreak: false,
            ellipsis: true,
          });

        doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(15)
          .text(value, cx + 11, cursorY + 21, {
            width: cardW - 22,
            lineBreak: false,
            ellipsis: true,
          });

        doc.fillColor(C.muted).font('Helvetica').fontSize(7)
          .text(desc, cx + 11, cursorY + 41, {
            width: cardW - 22,
            lineBreak: false,
            ellipsis: true,
          });
      });

      cursorY += cardH + gap;
    }

    cursorY += 6;
  };

  // =========================================================================
  // SPECIAL VISUAL BLOCK 2: VECTOR GROUPED BAR CHART (for Daily Trend sheet)
  // =========================================================================
  const drawTrendBarChart = (sheet: ExportSheet) => {
    const points = sheet.rows.slice(-10).map((r) => ({
      label: cleanText(r[0]),
      po: Number(r[1] ?? 0) || 0,
      good: Number(r[2] ?? 0) || 0,
      reject: Number(r[3] ?? 0) || 0,
    }));
    if (points.length === 0) return;

    const chartBoxH = 148;
    ensureSpace(chartBoxH + 14);

    // Outer Chart Card
    doc.roundedRect(marginX, cursorY, contentW, chartBoxH, 8)
      .lineWidth(0.8)
      .fillAndStroke(C.ivory, C.border);

    // Legend Row
    doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(8.2)
      .text('Grafik Perbandingan Harian (PO vs Produksi Bagus vs Reject QC)', marginX + 14, cursorY + 10);

    const legendItems = [
      { label: 'PO Dipesan', color: C.charcoal },
      { label: 'Produksi Bagus', color: C.emeraldSolid },
      { label: 'Reject QC', color: C.roseSolid },
    ];
    let lx = marginX + contentW - 245;
    legendItems.forEach((item) => {
      doc.roundedRect(lx, cursorY + 11.5, 8, 8, 2).fill(item.color);
      doc.fillColor(C.inkSoft).font('Helvetica-Bold').fontSize(7)
        .text(item.label, lx + 11, cursorY + 11.5, { lineBreak: false });
      lx += 82;
    });

    const plotX = marginX + 38;
    const plotY = cursorY + 30;
    const plotW = contentW - 56;
    const plotH = 88;
    const maxVal = Math.max(
      10,
      ...points.flatMap((p) => [p.po, p.good, p.reject])
    );

    // Horizontal gridlines & Y labels
    for (let step = 0; step <= 4; step++) {
      const y = plotY + plotH - (plotH * step) / 4;
      const val = Math.round((maxVal * step) / 4);
      doc.moveTo(plotX, y).lineTo(plotX + plotW, y)
        .lineWidth(step === 0 ? 0.8 : 0.4)
        .strokeColor(step === 0 ? '#CBD5E1' : '#E5E1D8')
        .stroke();
      doc.fillColor(C.muted).font('Helvetica').fontSize(6.5)
        .text(String(val), marginX + 6, y - 3.5, { width: 26, align: 'right', lineBreak: false });
    }

    // Grouped Bars
    const slotW = plotW / points.length;
    const barGap = 2.5;
    const barW = Math.min(13, Math.max(5, (slotW - 14 - barGap * 2) / 3));

    points.forEach((pt, idx) => {
      const groupCenter = plotX + idx * slotW + slotW / 2;
      const groupStart = groupCenter - (barW * 3 + barGap * 2) / 2;

      const series = [
        { val: pt.po, color: C.charcoal },
        { val: pt.good, color: C.emeraldSolid },
        { val: pt.reject, color: C.roseSolid },
      ];

      series.forEach((s, si) => {
        const bx = groupStart + si * (barW + barGap);
        const bh = s.val > 0 ? Math.max(2.5, (s.val / maxVal) * plotH) : 0;
        const by = plotY + plotH - bh;
        if (bh > 0) {
          doc.roundedRect(bx, by, barW, bh, 1.5).fill(s.color);
          if (barW >= 7) {
            doc.fillColor(C.inkSoft).font('Helvetica-Bold').fontSize(5.8)
              .text(String(s.val), bx - 3, by - 8, { width: barW + 6, align: 'center', lineBreak: false });
          }
        }
      });

      // X-axis date label
      doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(6.5)
        .text(pt.label, plotX + idx * slotW + 2, plotY + plotH + 6, {
          width: slotW - 4,
          align: 'center',
          lineBreak: false,
          ellipsis: true,
        });
    });

    cursorY += chartBoxH + 12;
  };

  // =========================================================================
  // MODERN WRAPPED TABLE RENDERER
  // =========================================================================
  const drawTableSection = (sIdx: number, rawSheet: ExportSheet) => {
    const sheet = compactWideSheetForPdf(rawSheet);
    const isMatrixSheet = sheet.id.startsWith('rm_matrix');
    drawSectionBanner(sIdx, sheet.title, sheet.rows.length);

    // For Dashboard daily trend, render vector chart right above the data table
    if (sheet.id === 'trend' && sheet.rows.length > 0) {
      drawTrendBarChart(sheet);
    }

    const colCount = Math.max(sheet.headers.length, 1);
    const fontSize = isMatrixSheet
      ? colCount >= 12
        ? 6.4
        : 6.9
      : colCount > 11
        ? 6.6
        : colCount > 9
          ? 7.1
          : 7.8;
    const hdrFontSize = isMatrixSheet
      ? colCount >= 12
        ? 6.3
        : 6.8
      : colCount > 11
        ? 6.4
        : colCount > 9
          ? 6.9
          : 7.5;
    const cellPadX = isMatrixSheet ? 3.5 : colCount > 10 ? 4.5 : 6;
    const cellPadY = isMatrixSheet ? 5 : 6;

    const colWidths = isMatrixSheet
      ? (() => {
          // Dedicated crisp calendar proportions for FIFO Matrix:
          // Col 0 (Bahan Baku) + N date columns (equal width!) + trailing summary cols
          const trailingCount = sheet.headers.filter((h, i) => {
            if (i === 0) return false;
            const l = h.toLowerCase();
            return l.includes('subtotal') || l.includes('total') || l.includes('selisih') || l.includes('sisa');
          }).length;
          const dateCount = Math.max(1, colCount - 1 - trailingCount);
          const firstW = Math.min(148, Math.max(118, contentW * 0.175));
          const trailingW = trailingCount === 1 ? 82 : trailingCount * 68;
          const dateW = Math.max(38, (contentW - firstW - trailingW) / dateCount);
          const eachTrailW = trailingCount > 0 ? trailingW / trailingCount : 0;
          return sheet.headers.map((_, ci) => {
            if (ci === 0) return firstW;
            if (ci >= colCount - trailingCount) return eachTrailW;
            return dateW;
          });
        })()
      : computeColumnWidths(doc, sheet.headers, sheet.rows, contentW, fontSize, cellPadX);
    const colIsNumeric = sheet.headers.map((_, ci) => {
      if (isMatrixSheet) return ci > 0;
      const sample = sheet.rows
        .slice(0, 20)
        .map((r) => cleanText(r[ci]))
        .filter((v) => v !== '-');
      if (sample.length === 0) return false;
      const numericHits = sample.filter(isNumericCell).length;
      return numericHits / sample.length >= 0.7;
    });

    const drawTableHeader = () => {
      // Measure tallest wrapped header text
      doc.font('Helvetica-Bold').fontSize(hdrFontSize);
      let maxHdrTextH = hdrFontSize * 1.2;
      for (let ci = 0; ci < colCount; ci++) {
        const w = Math.max(16, colWidths[ci] - cellPadX * 2);
        const h = doc.heightOfString(cleanText(sheet.headers[ci]).toUpperCase(), { width: w });
        if (h > maxHdrTextH) maxHdrTextH = h;
      }
      const hdrH = Math.max(25, Math.ceil(maxHdrTextH + 12));

      doc.save();
      doc.roundedRect(marginX, cursorY, contentW, hdrH, 6).fill(C.charcoal);
      // Square off bottom corners of header so rows join crisply
      doc.rect(marginX, cursorY + hdrH - 6, contentW, 6).fill(C.charcoal);
      // Thin gold accent line along bottom of table header
      doc.rect(marginX, cursorY + hdrH - 1.5, contentW, 1.5).fill(C.gold);
      doc.restore();

      let x = marginX;
      for (let ci = 0; ci < colCount; ci++) {
        const label = cleanText(sheet.headers[ci]).toUpperCase();
        const innerW = Math.max(14, colWidths[ci] - cellPadX * 2);
        const textH = doc.font('Helvetica-Bold').fontSize(hdrFontSize).heightOfString(label, { width: innerW });
        const textY = cursorY + (hdrH - textH) / 2 - 0.5;
        doc.fillColor(ci === 0 ? C.goldLight : C.white)
          .font('Helvetica-Bold')
          .fontSize(hdrFontSize)
          .text(label, x + cellPadX, textY, {
            width: innerW,
            align: colIsNumeric[ci] ? 'right' : 'left',
          });
        x += colWidths[ci];
      }

      cursorY += hdrH;
    };

    if (cursorY + 56 > maxBodyY) {
      addNewPage();
      drawSectionBanner(sIdx, sheet.title, sheet.rows.length, true);
    }
    drawTableHeader();

    if (sheet.rows.length === 0) {
      const emptyH = 30;
      doc.roundedRect(marginX, cursorY, contentW, emptyH, 4)
        .lineWidth(0.6)
        .fillAndStroke(C.ivory, C.border);
      doc.fillColor(C.muted).font('Helvetica-Oblique').fontSize(8.2)
        .text(
          'Tidak ada catatan data pada rentang tanggal / jam yang dipilih.',
          marginX + 12,
          cursorY + 10.5,
          { width: contentW - 24, align: 'center' }
        );
      cursorY += emptyH + 16;
      return;
    }

    for (let rIdx = 0; rIdx < sheet.rows.length; rIdx++) {
      const row = sheet.rows[rIdx];
      const isTotalRow = cleanText(row[0]).toUpperCase().startsWith('TOTAL');

      // 1. Pre-measure exact dynamic row height so text wraps cleanly with zero clipping
      let maxCellTextH = fontSize * 1.25;
      for (let ci = 0; ci < colCount; ci++) {
        const val = cleanText(row[ci], isMatrixSheet);
        const innerW = Math.max(14, colWidths[ci] - cellPadX * 2);
        const isBold = isTotalRow || ci === 0;
        doc.font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize);
        const h = doc.heightOfString(val, { width: innerW });
        if (h > maxCellTextH) maxCellTextH = h;
      }
      const rowH = Math.min(Math.max(22, Math.ceil(maxCellTextH + cellPadY * 2)), 76);

      // 2. Smart page break with repeated continuation header
      if (cursorY + rowH > maxBodyY) {
        addNewPage();
        drawSectionBanner(sIdx, sheet.title, sheet.rows.length, true);
        drawTableHeader();
      }

      // 3. Clean alternating row fill (or warm gold highlight for TOTAL row)
      if (isTotalRow) {
        doc.rect(marginX, cursorY, contentW, rowH).fill(C.goldTint);
        doc.moveTo(marginX, cursorY)
          .lineTo(marginX + contentW, cursorY)
          .lineWidth(1.1)
          .strokeColor(C.gold)
          .stroke();
      } else if (rIdx % 2 === 1) {
        doc.rect(marginX, cursorY, contentW, rowH).fill(C.ivory);
      } else {
        doc.rect(marginX, cursorY, contentW, rowH).fill(C.white);
      }

      // Delicate warm horizontal row divider (clean modern executive style)
      doc.moveTo(marginX, cursorY + rowH)
        .lineTo(marginX + contentW, cursorY + rowH)
        .lineWidth(isTotalRow ? 1 : 0.5)
        .strokeColor(isTotalRow ? C.gold : C.borderSoft)
        .stroke();

      // Subtle outer left/right border frame
      doc.moveTo(marginX, cursorY).lineTo(marginX, cursorY + rowH).lineWidth(0.5).strokeColor(C.border).stroke();
      doc.moveTo(marginX + contentW, cursorY)
        .lineTo(marginX + contentW, cursorY + rowH)
        .lineWidth(0.5)
        .strokeColor(C.border)
        .stroke();

      // 4. Render cells (status pills, 2-line matrix Qty+Rp, right-aligned numbers, wrapped text)
      let x = marginX;
      for (let ci = 0; ci < colCount; ci++) {
        const val = cleanText(row[ci], isMatrixSheet);
        const innerW = Math.max(14, colWidths[ci] - cellPadX * 2);
        const pill = !isTotalRow ? getStatusPillStyle(sheet.headers[ci] ?? '', val) : null;

        // Subtle vertical column hairline for matrix calendar readability
        if (isMatrixSheet && ci > 0) {
          doc.moveTo(x, cursorY)
            .lineTo(x, cursorY + rowH)
            .lineWidth(0.35)
            .strokeColor(C.borderSoft)
            .stroke();
        }

        if (pill) {
          let pillFont = Math.min(fontSize - 0.3, 7.0);
          doc.font('Helvetica-Bold').fontSize(pillFont);
          while (pillFont > 5.6 && doc.widthOfString(val) + 12 > innerW) {
            pillFont -= 0.3;
            doc.font('Helvetica-Bold').fontSize(pillFont);
          }
          const rawTextW = doc.widthOfString(val);
          const pillW = Math.min(innerW, Math.ceil(rawTextW) + 12);
          const pillH = 14.5;
          const pillX = x + cellPadX;
          const pillY = cursorY + (rowH - pillH) / 2;

          doc.roundedRect(pillX, pillY, pillW, pillH, 7)
            .lineWidth(0.6)
            .fillAndStroke(pill.bg, pill.border);

          const textYOffset = (pillH - pillFont) / 2 - 0.6;
          doc.fillColor(pill.text).font('Helvetica-Bold').fontSize(pillFont)
            .text(val, pillX + 3, pillY + textYOffset, {
              width: pillW - 6,
              height: pillFont * 1.35,
              align: 'center',
              lineBreak: false,
              ellipsis: true,
            });
        } else if (isMatrixSheet && !isTotalRow && ci > 0 && val.includes('\n')) {
          // Two-line FIFO Matrix cell: Line 1 = Bold Qty, Line 2 = Gold Rupiah FIFO
          const [line1, line2] = val.split('\n');
          const subFont = Math.max(5.5, fontSize - 0.45);
          const line1H = fontSize * 1.15;
          const line2H = subFont * 1.15;
          const totalBlockH = line1H + line2H + 1;
          const startY = cursorY + (rowH - totalBlockH) / 2;

          doc.fillColor(C.ink)
            .font('Helvetica-Bold')
            .fontSize(fontSize)
            .text(line1, x + cellPadX, startY, {
              width: innerW,
              align: 'right',
              lineBreak: false,
              ellipsis: true,
            });
          doc.fillColor(C.goldDeep)
            .font('Helvetica-Bold')
            .fontSize(subFont)
            .text(line2, x + cellPadX, startY + line1H + 1, {
              width: innerW,
              align: 'right',
              lineBreak: false,
              ellipsis: true,
            });
        } else {
          const isBold = isTotalRow || ci === 0;
          const renderFont = isMatrixSheet && isTotalRow && ci > 0 ? Math.max(5.5, fontSize - 0.35) : fontSize;
          doc.font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(renderFont);
          const textH = Math.min(rowH - 6, doc.heightOfString(val, { width: innerW }));
          const textY = cursorY + (rowH - textH) / 2;

          // Highlight negative / reject numbers subtly; mute '-' in matrix calendar
          const hdrLower = (sheet.headers[ci] ?? '').toLowerCase();
          const isRejectCol = (hdrLower.includes('reject') || hdrLower.includes('selisih')) && !isTotalRow;
          const isNonZeroReject = isRejectCol && val !== '0' && val !== '0%' && val !== '-';
          const textColor =
            isMatrixSheet && val === '-'
              ? '#C2BEB4'
              : isTotalRow
                ? C.obsidian
                : isNonZeroReject
                  ? C.roseText
                  : ci === 0
                    ? C.ink
                    : C.inkSoft;

          doc.fillColor(textColor)
            .font(isBold || isNonZeroReject ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(renderFont)
            .text(val, x + cellPadX, textY, {
              width: innerW,
              height: rowH - 4,
              align: colIsNumeric[ci] ? 'right' : 'left',
              ellipsis: true,
            });
        }

        x += colWidths[ci];
      }

      cursorY += rowH;
    }

    cursorY += 18;
  };

  // =========================================================================
  // EXECUTIVE VERIFICATION & SIGNATURE BLOCK
  // =========================================================================
  const drawSignatureBlock = () => {
    const blockH = 92;
    ensureSpace(blockH + 10);

    doc.roundedRect(marginX, cursorY, contentW, blockH, 8)
      .lineWidth(0.75)
      .fillAndStroke(C.ivory, C.border);

    doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(7.2)
      .text('VERIFIKASI & PENGESAHAN DOKUMEN', marginX + 14, cursorY + 9);
    doc.fillColor(C.muted).font('Helvetica').fontSize(6.8)
      .text(
        `Ref: ${docRef}  |  Dicetak otomatis dari CheeseOps WMS pada ${cleanText(meta.generatedAtWib)}`,
        marginX + contentW - 310,
        cursorY + 9,
        { width: 296, align: 'right', lineBreak: false }
      );

    doc.moveTo(marginX + 14, cursorY + 22)
      .lineTo(marginX + contentW - 14, cursorY + 22)
      .lineWidth(0.5)
      .strokeColor(C.border)
      .stroke();

    const sigCols = [
      { role: 'Disiapkan Oleh (PIC)', name: cleanText(meta.picName), sub: cleanText(meta.picRoles || 'Staff / Admin') },
      { role: 'Diperiksa Oleh', name: '( .............................. )', sub: 'Supervisor Operasional' },
      { role: 'Disetujui Oleh', name: '( .............................. )', sub: 'Master / Manajemen JCF' },
    ];
    const colW = (contentW - 48) / 3;

    sigCols.forEach((sc, idx) => {
      const sx = marginX + 14 + idx * (colW + 10);
      doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(7)
        .text(sc.role, sx, cursorY + 28, { width: colW, align: 'center', lineBreak: false });

      // Dotted signature line
      doc.moveTo(sx + 22, cursorY + 62)
        .lineTo(sx + colW - 22, cursorY + 62)
        .lineWidth(0.6)
        .dash(2, { space: 2 })
        .strokeColor('#B8B2A5')
        .stroke()
        .undash();

      doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(7.8)
        .text(sc.name, sx, cursorY + 66, { width: colW, align: 'center', lineBreak: false, ellipsis: true });
      doc.fillColor(C.muted).font('Helvetica').fontSize(6.6)
        .text(sc.sub, sx, cursorY + 77, { width: colW, align: 'center', lineBreak: false, ellipsis: true });
    });

    cursorY += blockH + 10;
  };

  // =========================================================================
  // COMPOSE FULL DOCUMENT
  // =========================================================================
  drawFirstPageHeader();

  for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
    const sheet = sheets[sIdx];
    if (sheet.id === 'kpi' && sheet.headers.length === 3 && sheet.rows.length > 0 && sheet.rows.length <= 9) {
      drawKpiCardsSection(sIdx, sheet);
    } else {
      drawTableSection(sIdx, sheet);
    }
  }

  drawSignatureBlock();

  // =========================================================================
  // STAMP CLEAN FOOTER ON EVERY PAGE (with DaySheet.id branding & exact count)
  // =========================================================================
  const pageRange = doc.bufferedPageRange();
  const totalPages = pageRange.count;

  for (let i = 0; i < totalPages; i++) {
    doc.switchToPage(pageRange.start + i);
    // Guarantee footer never triggers PDFKit auto-pagination
    doc.page.margins.bottom = 0;

    const footerLineY = H - 32;
    const footerTextY = H - 22;

    // Gold hairline divider
    doc.moveTo(marginX, footerLineY)
      .lineTo(W - marginX, footerLineY)
      .lineWidth(0.9)
      .strokeColor(C.gold)
      .stroke();

    let leftX = marginX;
    if (daySheetLogo) {
      doc.save();
      doc.circle(leftX + 6.5, footerTextY + 3.5, 6.5).clip();
      doc.image(daySheetLogo, leftX, footerTextY - 3, { fit: [13, 13], align: 'center', valign: 'center' });
      doc.restore();
      doc.circle(leftX + 6.5, footerTextY + 3.5, 6.5).lineWidth(0.4).strokeColor(C.border).stroke();
      leftX += 18;
    }

    doc.fillColor(C.muted).font('Helvetica').fontSize(7.2)
      .text(
        `${cleanText(meta.companyName)}  |  Copyright by `,
        leftX,
        footerTextY,
        { continued: true, lineBreak: false }
      )
      .fillColor('#0F766E').font('Helvetica-Bold')
      .text('DaySheet.id', { continued: true, lineBreak: false })
      .fillColor(C.muted).font('Helvetica')
      .text(`  |  PIC: ${cleanText(meta.picName)}  |  ${cleanText(meta.generatedAtWib)}`, {
        lineBreak: false,
      });

    // Right Page Number Pill (obsidian badge with gold text)
    const pageLabel = `Halaman ${i + 1} dari ${totalPages}`;
    const pillW = 82;
    const pillX = W - marginX - pillW;
    const pillY = footerTextY - 3;
    doc.roundedRect(pillX, pillY, pillW, 14, 7).fill(C.obsidian);
    doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(7)
      .text(pageLabel, pillX, pillY + 3.5, {
        width: pillW,
        align: 'center',
        lineBreak: false,
      });
  }

  doc.end();
  return donePromise;
}

/**
 * Dedicated Executive A4 Portrait Surat Jalan (Delivery Note) PDF generator
 * styled in Jakarta Cheese Factory Obsidian & Gold corporate identity.
 */
export async function buildShipmentPdfBuffer(
  sj: Shipment,
  companyName: string,
  generatedAtWib: string
): Promise<Buffer> {
  const W = PAPER_DIMENSIONS.A4_PORTRAIT.width;
  const H = PAPER_DIMENSIONS.A4_PORTRAIT.height;
  const marginX = 38;
  const marginTop = 30;
  const footerReserve = 48;
  const contentW = W - marginX * 2;
  const maxBodyY = H - footerReserve;

  const doc = new PDFDocument({
    size: [W, H],
    pdfVersion: '1.4',
    margins: { top: marginTop, bottom: 0, left: marginX, right: marginX },
    bufferPages: true,
    autoFirstPage: true,
    info: {
      Title: `Surat Jalan ${sj.shipment_no}`,
      Author: companyName,
      Subject: `Dokumen Pengiriman Resmi — ${sj.outlet_name}`,
      Creator: 'CheeseOps WMS · Powered by DaySheet.id',
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const donePromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const jcfLogo = getJcfLogo();
  const daySheetLogo = getDaySheetLogo();

  const statusMap: Record<Shipment['status'], { label: string; bg: string; text: string; border: string }> = {
    draft: { label: 'DRAFT', bg: C.slateBg, text: C.slateText, border: C.slateBorder },
    dispatched: { label: 'DISPATCHED · IN-TRANSIT', bg: C.amberBg, text: C.amberText, border: C.amberBorder },
    delivered: { label: 'DELIVERED · DITERIMA', bg: C.emeraldBg, text: C.emeraldText, border: C.emeraldBorder },
    cancelled: { label: 'DIBATALKAN', bg: C.roseBg, text: C.roseText, border: C.roseBorder },
  };
  const st = statusMap[sj.status];

  let cursorY = marginTop;

  // 1. Luxury Obsidian & Gold Masthead
  const bannerH = 84;
  doc.save();
  doc.roundedRect(marginX, cursorY, contentW, bannerH, 10).fill(C.obsidian);
  doc.roundedRect(marginX, cursorY, contentW, bannerH, 10).clip();
  doc.rect(marginX, cursorY, contentW, 3.5).fill(C.gold);
  doc.circle(marginX + contentW - 18, cursorY + bannerH + 8, 84).fillOpacity(0.08).fill(C.gold);
  doc.fillOpacity(1);
  doc.rect(marginX, cursorY + bannerH - 1.5, contentW, 1.5).fill(C.gold);
  doc.restore();

  const logoSize = 52;
  const logoX = marginX + 16;
  const logoY = cursorY + (bannerH - logoSize) / 2 + 1;
  doc.roundedRect(logoX - 1.5, logoY - 1.5, logoSize + 3, logoSize + 3, 9)
    .lineWidth(1)
    .fillAndStroke('#141414', C.gold);
  if (jcfLogo) {
    doc.save();
    doc.roundedRect(logoX, logoY, logoSize, logoSize, 8).clip();
    doc.image(jcfLogo, logoX, logoY, { fit: [logoSize, logoSize], align: 'center', valign: 'center' });
    doc.restore();
  }

  // Right SJ Number Box
  const boxW = 162;
  const boxH = 54;
  const boxX = marginX + contentW - boxW - 16;
  const boxY = cursorY + (bannerH - boxH) / 2 + 1;
  doc.roundedRect(boxX, boxY, boxW, boxH, 8).lineWidth(0.9).fillAndStroke('#1B1D22', C.gold);
  doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(7.2)
    .text('NOMOR SURAT JALAN', boxX + 10, boxY + 8, { width: boxW - 20, align: 'right' });
  doc.fillColor(C.white).font('Helvetica-Bold').fontSize(11)
    .text(cleanText(sj.shipment_no), boxX + 10, boxY + 20, { width: boxW - 20, align: 'right', ellipsis: true });
  doc.fillColor('#D4D4D8').font('Helvetica').fontSize(7.5)
    .text(`Tanggal: ${formatJakartaDate(sj.shipment_date)}`, boxX + 10, boxY + 37, { width: boxW - 20, align: 'right' });

  // Left Title
  const titleX = logoX + logoSize + 14;
  const titleW = boxX - titleX - 14;
  doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(7.5)
    .text(cleanText(companyName).toUpperCase(), titleX, cursorY + 15, { width: titleW });
  doc.fillColor(C.white).font('Helvetica-Bold').fontSize(16)
    .text('SURAT JALAN', titleX, cursorY + 27, { width: titleW });
  doc.fillColor('#B4B8C2').font('Helvetica').fontSize(7.8)
    .text('Dokumen Resmi Pengiriman & Serah Terima Barang (Delivery Note)', titleX, cursorY + 49, { width: titleW });

  cursorY += bannerH + 14;

  // 2. Status Strip + Quick Meta
  const stPillW = Math.max(110, doc.font('Helvetica-Bold').fontSize(7.5).widthOfString(st.label) + 22);
  doc.roundedRect(marginX, cursorY, stPillW, 18, 9).lineWidth(0.75).fillAndStroke(st.bg, st.border);
  doc.fillColor(st.text).font('Helvetica-Bold').fontSize(7.5)
    .text(st.label, marginX, cursorY + 5, { width: stPillW, align: 'center', lineBreak: false });

  const totalQty = sj.items.reduce((sum, i) => sum + i.qty, 0);
  doc.fillColor(C.muted).font('Helvetica').fontSize(7.8)
    .text(
      `Total Item: ${sj.items.length} baris  |  Total Qty Kirim: ${totalQty.toLocaleString('id-ID')} Unit`,
      marginX + stPillW + 12,
      cursorY + 5,
      { width: contentW - stPillW - 12, align: 'right', lineBreak: false }
    );

  cursorY += 28;

  // 3. Two Rounded Info Cards (Tujuan Outlet & Detail Pengiriman)
  const cardGap = 12;
  const cardW = (contentW - cardGap) / 2;
  const cardH = 92;

  // Left Card: Tujuan / Outlet
  doc.save();
  doc.roundedRect(marginX, cursorY, cardW, cardH, 8).lineWidth(0.75).fillAndStroke(C.ivory, C.border);
  doc.roundedRect(marginX, cursorY, cardW, cardH, 8).clip();
  doc.rect(marginX, cursorY, 3.5, cardH).fill(C.gold);
  doc.restore();

  doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(7)
    .text('TUJUAN PENGIRIMAN / OUTLET', marginX + 12, cursorY + 10);
  doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(10.5)
    .text(`[${cleanText(sj.outlet_code)}] ${cleanText(sj.outlet_name)}`, marginX + 12, cursorY + 23, {
      width: cardW - 22,
      height: 16,
      ellipsis: true,
    });
  doc.fillColor(C.inkSoft).font('Helvetica').fontSize(8)
    .text(cleanText(sj.outlet_address || 'Alamat cabang terdaftar di sistem CheeseOps'), marginX + 12, cursorY + 41, {
      width: cardW - 22,
      height: 26,
      ellipsis: true,
    });
  const contactLine = sj.outlet_contact_name
    ? `PIC Outlet: ${cleanText(sj.outlet_contact_name)}${sj.outlet_phone ? ` (${cleanText(sj.outlet_phone)})` : ''}`
    : 'Gudang Cabang / Toko Resmi JCF';
  doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(7.4)
    .text(contactLine, marginX + 12, cursorY + 72, { width: cardW - 22, lineBreak: false, ellipsis: true });

  // Right Card: Referensi & Logistik
  const rCardX = marginX + cardW + cardGap;
  doc.save();
  doc.roundedRect(rCardX, cursorY, cardW, cardH, 8).lineWidth(0.75).fillAndStroke(C.ivory, C.border);
  doc.roundedRect(rCardX, cursorY, cardW, cardH, 8).clip();
  doc.rect(rCardX, cursorY, 3.5, cardH).fill(C.obsidian);
  doc.restore();

  doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(7)
    .text('REFERENSI DOKUMEN & LOGISTIK', rCardX + 12, cursorY + 10);
  doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(7.2)
    .text('Nomor PO Terkait:', rCardX + 12, cursorY + 23);
  doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(8.2)
    .text(cleanText(sj.order_nos.join(', ')), rCardX + 12, cursorY + 34, {
      width: cardW - 22,
      height: 16,
      ellipsis: true,
    });
  doc.fillColor(C.inkSoft).font('Helvetica').fontSize(7.8)
    .text(`PIC Pengirim: ${cleanText(sj.pic_name_snapshot)}`, rCardX + 12, cursorY + 52, { width: cardW - 22, ellipsis: true });
  const timeInfo = sj.delivered_at
    ? `Diterima: ${formatJakartaDateTime(sj.delivered_at)} (${cleanText(sj.received_by_name)})`
    : sj.dispatched_at
      ? `Dispatch: ${formatJakartaDateTime(sj.dispatched_at)}`
      : `Dibuat: ${formatJakartaDateTime(sj.created_at)}`;
  doc.fillColor(C.muted).font('Helvetica').fontSize(7.4)
    .text(timeInfo, rCardX + 12, cursorY + 69, { width: cardW - 22, lineBreak: false, ellipsis: true });

  cursorY += cardH + 18;

  // 4. Daftar Barang Kirim Table
  doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(9.5)
    .text('RINCIAN BARANG YANG DIKIRIM', marginX, cursorY);
  doc.moveTo(marginX, cursorY + 14).lineTo(marginX + contentW, cursorY + 14)
    .lineWidth(0.7).strokeColor(C.border).stroke();
  doc.moveTo(marginX, cursorY + 14).lineTo(marginX + 90, cursorY + 14)
    .lineWidth(1.5).strokeColor(C.gold).stroke();
  cursorY += 20;

  const colW = [30, 118, contentW - 30 - 118 - 72 - 60, 72, 60];
  const headers = ['NO', 'NOMOR PO', 'NAMA PRODUK KUE', 'QTY KIRIM', 'SATUAN'];
  const aligns: Array<'center' | 'left' | 'right'> = ['center', 'left', 'left', 'right', 'center'];

  const drawItemsHeader = () => {
    const hdrH = 26;
    doc.save();
    doc.roundedRect(marginX, cursorY, contentW, hdrH, 6).fill(C.charcoal);
    doc.rect(marginX, cursorY + hdrH - 6, contentW, 6).fill(C.charcoal);
    doc.rect(marginX, cursorY + hdrH - 1.5, contentW, 1.5).fill(C.gold);
    doc.restore();

    let x = marginX;
    headers.forEach((h, ci) => {
      doc.fillColor(ci === 0 || ci === 3 ? C.goldLight : C.white)
        .font('Helvetica-Bold')
        .fontSize(7.8)
        .text(h, x + 6, cursorY + 8.5, { width: colW[ci] - 12, align: aligns[ci], lineBreak: false });
      x += colW[ci];
    });
    cursorY += hdrH;
  };

  drawItemsHeader();

  sj.items.forEach((item, idx) => {
    const nameStr = cleanText(item.product_name);
    const nameH = doc.font('Helvetica-Bold').fontSize(8.4).heightOfString(nameStr, { width: colW[2] - 12 });
    const rowH = Math.max(24, Math.ceil(nameH + 12));

    if (cursorY + rowH > maxBodyY) {
      doc.addPage({ size: [W, H], margins: { top: marginTop, bottom: 0, left: marginX, right: marginX } });
      cursorY = marginTop;
      drawItemsHeader();
    }

    doc.rect(marginX, cursorY, contentW, rowH).fill(idx % 2 === 1 ? C.ivory : C.white);
    doc.moveTo(marginX, cursorY + rowH).lineTo(marginX + contentW, cursorY + rowH)
      .lineWidth(0.5).strokeColor(C.borderSoft).stroke();
    doc.moveTo(marginX, cursorY).lineTo(marginX, cursorY + rowH).lineWidth(0.5).strokeColor(C.border).stroke();
    doc.moveTo(marginX + contentW, cursorY).lineTo(marginX + contentW, cursorY + rowH).lineWidth(0.5).strokeColor(C.border).stroke();

    const vals = [String(idx + 1), cleanText(item.order_no), nameStr, item.qty.toLocaleString('id-ID'), cleanText(item.unit_snapshot)];
    let x = marginX;
    vals.forEach((v, ci) => {
      const isBold = ci === 2 || ci === 3;
      doc.font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.4);
      const th = doc.heightOfString(v, { width: colW[ci] - 12 });
      const ty = cursorY + (rowH - th) / 2;
      doc.fillColor(ci === 2 || ci === 3 ? C.ink : C.inkSoft)
        .text(v, x + 6, ty, { width: colW[ci] - 12, align: aligns[ci] });
      x += colW[ci];
    });
    cursorY += rowH;
  });

  // Total Summary Row
  const totH = 26;
  doc.rect(marginX, cursorY, contentW, totH).fill(C.goldTint);
  doc.moveTo(marginX, cursorY).lineTo(marginX + contentW, cursorY).lineWidth(1.2).strokeColor(C.gold).stroke();
  doc.moveTo(marginX, cursorY + totH).lineTo(marginX + contentW, cursorY + totH).lineWidth(1).strokeColor(C.gold).stroke();
  doc.moveTo(marginX, cursorY).lineTo(marginX, cursorY + totH).lineWidth(0.5).strokeColor(C.border).stroke();
  doc.moveTo(marginX + contentW, cursorY).lineTo(marginX + contentW, cursorY + totH).lineWidth(0.5).strokeColor(C.border).stroke();

  const labelSpanW = colW[0] + colW[1] + colW[2];
  doc.fillColor(C.obsidian).font('Helvetica-Bold').fontSize(8.5)
    .text('TOTAL QTY DIKIRIM', marginX + 6, cursorY + 8.5, { width: labelSpanW - 14, align: 'right', lineBreak: false });
  doc.fillColor(C.obsidian).font('Helvetica-Bold').fontSize(9.5)
    .text(totalQty.toLocaleString('id-ID'), marginX + labelSpanW + 6, cursorY + 8, { width: colW[3] - 12, align: 'right', lineBreak: false });
  doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(8)
    .text('Unit', marginX + labelSpanW + colW[3] + 6, cursorY + 8.5, { width: colW[4] - 12, align: 'center', lineBreak: false });

  cursorY += totH + 14;

  // 5. Optional Additional Notes Card
  if (sj.additional_notes && sj.additional_notes.trim()) {
    const noteText = cleanText(sj.additional_notes);
    const noteH = Math.max(36, doc.font('Helvetica').fontSize(8.2).heightOfString(noteText, { width: contentW - 24 }) + 24);
    if (cursorY + noteH > maxBodyY) {
      doc.addPage({ size: [W, H], margins: { top: marginTop, bottom: 0, left: marginX, right: marginX } });
      cursorY = marginTop;
    }
    doc.roundedRect(marginX, cursorY, contentW, noteH, 7).lineWidth(0.7).fillAndStroke(C.ivory, C.border);
    doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(7)
      .text('CATATAN PENGIRIMAN', marginX + 12, cursorY + 8);
    doc.fillColor(C.inkSoft).font('Helvetica').fontSize(8.2)
      .text(noteText, marginX + 12, cursorY + 19, { width: contentW - 24 });
    cursorY += noteH + 14;
  }

  // 6. Signature Block (3 Columns)
  const sigBlockH = 104;
  if (cursorY + sigBlockH > maxBodyY) {
    doc.addPage({ size: [W, H], margins: { top: marginTop, bottom: 0, left: marginX, right: marginX } });
    cursorY = marginTop;
  }
  doc.roundedRect(marginX, cursorY, contentW, sigBlockH, 8).lineWidth(0.75).fillAndStroke(C.ivory, C.border);
  doc.fillColor(C.goldDeep).font('Helvetica-Bold').fontSize(7.2)
    .text('TANDA TANGAN & SERAH TERIMA BARANG', marginX + 14, cursorY + 10);
  doc.moveTo(marginX + 14, cursorY + 23).lineTo(marginX + contentW - 14, cursorY + 23)
    .lineWidth(0.5).strokeColor(C.border).stroke();

  const sigCols = [
    { role: 'Disiapkan Oleh (Gudang)', name: cleanText(sj.created_by_name || 'Tim Gudang Pusat'), sub: 'Nama & Tanda Tangan' },
    { role: 'Pengirim / Kurir (PIC)', name: cleanText(sj.pic_name_snapshot), sub: 'PIC Pengiriman Pusat' },
    {
      role: 'Diterima Oleh (Outlet)',
      name: cleanText(sj.received_by_name || '( ........................ )'),
      sub: sj.delivered_at ? formatJakartaDateTime(sj.delivered_at) : 'Nama, TTD & Jam Terima',
    },
  ];
  const scW = (contentW - 44) / 3;
  sigCols.forEach((sc, idx) => {
    const sx = marginX + 14 + idx * (scW + 8);
    doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(7.2)
      .text(sc.role, sx, cursorY + 30, { width: scW, align: 'center', lineBreak: false });
    doc.moveTo(sx + 16, cursorY + 70).lineTo(sx + scW - 16, cursorY + 70)
      .lineWidth(0.6).dash(2, { space: 2 }).strokeColor('#B8B2A5').stroke().undash();
    doc.fillColor(C.ink).font('Helvetica-Bold').fontSize(8)
      .text(sc.name, sx, cursorY + 75, { width: scW, align: 'center', lineBreak: false, ellipsis: true });
    doc.fillColor(C.muted).font('Helvetica').fontSize(6.8)
      .text(sc.sub, sx, cursorY + 87, { width: scW, align: 'center', lineBreak: false, ellipsis: true });
  });

  // 7. Stamp Consistent DaySheet.id Footer on Every Page
  const pageRange = doc.bufferedPageRange();
  const totalPages = pageRange.count;
  for (let i = 0; i < totalPages; i++) {
    doc.switchToPage(pageRange.start + i);
    doc.page.margins.bottom = 0;

    const footerLineY = H - 32;
    const footerTextY = H - 22;
    doc.moveTo(marginX, footerLineY).lineTo(W - marginX, footerLineY).lineWidth(0.9).strokeColor(C.gold).stroke();

    let leftX = marginX;
    if (daySheetLogo) {
      doc.save();
      doc.circle(leftX + 6.5, footerTextY + 3.5, 6.5).clip();
      doc.image(daySheetLogo, leftX, footerTextY - 3, { fit: [13, 13], align: 'center', valign: 'center' });
      doc.restore();
      doc.circle(leftX + 6.5, footerTextY + 3.5, 6.5).lineWidth(0.4).strokeColor(C.border).stroke();
      leftX += 18;
    }

    doc.fillColor(C.muted).font('Helvetica').fontSize(7.2)
      .text(`${cleanText(companyName)}  |  Copyright by `, leftX, footerTextY, { continued: true, lineBreak: false })
      .fillColor('#0F766E').font('Helvetica-Bold')
      .text('DaySheet.id', { continued: true, lineBreak: false })
      .fillColor(C.muted).font('Helvetica')
      .text(`  |  Dicetak: ${cleanText(generatedAtWib)}`, { lineBreak: false });

    const pageLabel = `Halaman ${i + 1} dari ${totalPages}`;
    const pillW = 82;
    const pillX = W - marginX - pillW;
    const pillY = footerTextY - 3;
    doc.roundedRect(pillX, pillY, pillW, 14, 7).fill(C.obsidian);
    doc.fillColor(C.goldLight).font('Helvetica-Bold').fontSize(7)
      .text(pageLabel, pillX, pillY + 3.5, { width: pillW, align: 'center', lineBreak: false });
  }

  doc.end();
  return donePromise;
}

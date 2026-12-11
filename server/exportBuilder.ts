import { buildSafeCsv } from '@shared/utils.ts';

export interface ExportSheet {
  id: string;
  sheetName: string; // max 31 chars for Excel tab
  title: string;
  headers: string[];
  rows: Array<Array<unknown>>;
}

export interface ExportWorkbookMeta {
  companyName: string;
  reportTitle: string;
  generatedAtWib: string;
  dateFrom: string;
  dateTo: string;
  picName: string;
  picEmail: string;
  picRoles: string;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSheetName(name: string): string {
  return name.replace(/[\\/*?:[\]]/g, ' ').trim().slice(0, 31) || 'Data';
}

function neutralizeFormula(value: unknown): string {
  const str = String(value);
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

function renderCellXml(value: unknown, styleId?: string): string {
  const styleAttr = styleId ? ` ss:StyleID="${styleId}"` : '';
  if (value === null || value === undefined) {
    return `<Cell${styleAttr}><Data ss:Type="String"></Data></Cell>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<Cell${styleAttr}><Data ss:Type="Number">${value}</Data></Cell>`;
  }
  const safe = neutralizeFormula(value);
  return `<Cell${styleAttr}><Data ss:Type="String">${escapeXml(safe)}</Data></Cell>`;
}

/**
 * Generates a multi-worksheet SpreadsheetML (.xls) workbook that opens natively
 * in Microsoft Excel, LibreOffice Calc, and Google Sheets with zero external deps.
 */
export function buildExcelXmlWorkbook(
  meta: ExportWorkbookMeta,
  sheets: ExportSheet[]
): string {
  const summaryRows: Array<Array<unknown>> = [
    ['Perusahaan', meta.companyName],
    ['Judul Laporan', meta.reportTitle],
    ['Tanggal & Jam Laporan Dibuat (WIB)', meta.generatedAtWib],
    ['Rentang Tanggal Data', `${meta.dateFrom} s/d ${meta.dateTo}`],
    ['PIC Pembuat / Pengunduh Laporan', `${meta.picName} (${meta.picEmail})`],
    ['Role PIC', meta.picRoles],
    ['Jumlah Dataset Terpilih', sheets.length],
    ['', ''],
    ['No', 'Nama Laporan / Tabel Database', 'Nama Sheet', 'Jumlah Baris'],
    ...sheets.map((s, idx) => [idx + 1, s.title, sanitizeSheetName(s.sheetName), s.rows.length]),
  ];

  const renderWorksheet = (sheetName: string, headers: string[] | null, rows: Array<Array<unknown>>) => {
    const safeName = escapeXml(sanitizeSheetName(sheetName));
    const headerXml = headers
      ? `<Row>${headers.map((h) => renderCellXml(h, 'Header')).join('')}</Row>`
      : '';
    const rowsXml = rows
      .map((row, idx) => {
        const isCoverHeader = headers === null && idx === 8;
        const firstStr = String(row[0] ?? '').toUpperCase();
        const isTotalRow = headers !== null && firstStr.startsWith('TOTAL');
        const styleId = isCoverHeader ? 'Header' : isTotalRow ? 'TotalRow' : undefined;
        return `<Row>${row.map((cell) => renderCellXml(cell, styleId)).join('')}</Row>`;
      })
      .join('\n');

    return `<Worksheet ss:Name="${safeName}">
  <Table>
    ${headerXml}
    ${rowsXml}
  </Table>
</Worksheet>`;
  };

  const allWorksheets = [
    renderWorksheet('Ringkasan_Laporan', null, summaryRows),
    ...sheets.map((s) => renderWorksheet(s.sheetName, s.headers, s.rows)),
  ].join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal">
   <Font ss:FontName="Calibri" ss:Size="10" ss:Color="#1E293B"/>
  </Style>
  <Style ss:ID="Header">
   <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#F4C954"/>
   <Interior ss:Color="#141619" ss:Pattern="Solid"/>
  </Style>
  <Style ss:ID="TotalRow">
   <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#111214"/>
   <Interior ss:Color="#FDF8E8" ss:Pattern="Solid"/>
  </Style>
 </Styles>
 ${allWorksheets}
</Workbook>`;
}

/**
 * Generates a single UTF-8 BOM CSV containing metadata header + all selected datasets.
 */
export function buildCombinedCsv(
  meta: ExportWorkbookMeta,
  sheets: ExportSheet[]
): string {
  const parts: string[] = [];
  parts.push(
    buildSafeCsv(
      ['Field', 'Keterangan'],
      [
        ['Perusahaan', meta.companyName],
        ['Judul Laporan', meta.reportTitle],
        ['Tanggal Laporan Dibuat (WIB)', meta.generatedAtWib],
        ['Rentang Tanggal Data', `${meta.dateFrom} s/d ${meta.dateTo}`],
        ['PIC Pengunduh Laporan', `${meta.picName} (${meta.picEmail}) · ${meta.picRoles}`],
        ['Dataset Terpilih', sheets.map((s) => s.title).join('; ')],
      ]
    )
  );

  for (const s of sheets) {
    // Strip BOM on subsequent sections
    const sectionCsv = buildSafeCsv(s.headers, s.rows).replace(/^\uFEFF/, '');
    parts.push(`\r\n"=== ${s.title.toUpperCase()} (${s.rows.length} baris) ==="\r\n${sectionCsv}`);
  }

  return parts.join('\r\n');
}

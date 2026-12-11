import path from 'node:path';
import fs from 'node:fs';
import { analyzeSpreadsheetFile } from './spreadsheet-importer.ts';

function main() {
  const args = process.argv.slice(2);
  const fileArg = args.find((a) => !a.startsWith('--'));
  const dryRun = !args.includes('--commit');
  const cutoverArg = args.find((a) => a.startsWith('--cutover='))?.split('=')[1];

  if (!fileArg) {
    console.log('Penggunaan: tsx importer/cli.ts <path-to-export.xlsx> [--dry-run] [--cutover=YYYY-MM-DD]');
    console.log('Catatan: Dry-run adalah default. Data kontak/telepon tidak pernah dicetak ke log.');
    process.exit(0);
  }

  const resolved = path.resolve(fileArg);
  if (!fs.existsSync(resolved)) {
    console.error(`File tidak ditemukan: ${resolved}`);
    process.exit(1);
  }

  const report = analyzeSpreadsheetFile(resolved, { dryRun, cutoverDate: cutoverArg });
  console.log(JSON.stringify(report, null, 2));

  if (report.counts.exceptions > 0) {
    console.error(`\n[PERINGATAN] Ditemukan ${report.counts.exceptions} exception. Selesaikan sebelum sign-off impor final.`);
    process.exitCode = 2;
  }
}

main();

// Prints what the scanner does with corpus 4 (debug helper, not a test): npx ts-node test/corpus4.debug.ts
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { scanProject } from '../src/scan/scanner';
import { CORPUS4, CORPUS4_ENTRIES, CORPUS5, CORPUS5_ENTRIES } from './fixtures/corpus4';
const wave = process.argv[3] === '5';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alinea-c4-'));
for (const [name, content] of Object.entries(wave ? CORPUS5 : CORPUS4)) fs.outputFileSync(path.join(dir, name), content);
const result = scanProject({ entries: (wave ? CORPUS5_ENTRIES : CORPUS4_ENTRIES).map((e) => path.join(dir, e)), follow: true, existing: {}, stableKeys: false, cwd: dir, localizeModule: path.join(dir, 'src/i18n/localize') });
console.log(JSON.stringify(result.messages, null, 1));
for (const file of result.files) if (file.code && process.argv[2] && file.file.includes(process.argv[2])) console.log(`\n===== ${path.relative(dir, file.file)}\n${file.code}`);
fs.removeSync(dir);

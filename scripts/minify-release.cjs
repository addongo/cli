// Minifies every file of release/ before publishing (run by `npm run release`, itself run by `npm pack` / `npm publish`).
const fs = require('node:fs');
const path = require('node:path');
const { minify } = require('terser');

const releaseDir = path.resolve('release');

function listJavaScript(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listJavaScript(fullPath);
    return entry.isFile() && fullPath.endsWith('.js') ? [fullPath] : [];
  });
}

async function main() {
  if (!fs.existsSync(releaseDir)) throw new Error('release/ not found: run `npm run build` first.');

  const files = listJavaScript(releaseDir);
  let before = 0;
  let after = 0;

  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const result = await minify(source, { compress: true, mangle: true, format: { comments: false } });
    if (!result.code) throw new Error(`Minification produced no code for ${file}`);
    fs.writeFileSync(file, `${result.code}\n`, 'utf8');
    before += source.length;
    after += result.code.length + 1;
  }

  console.log(`[minify] ${files.length} files: ${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

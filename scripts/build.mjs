// Builds the extension for each browser into dist/<browser>/:
//   src/**                 shared code (content script, engine, settings, ...)
//   platform/<browser>/**  manifest and background entry points
//   vendor/bergamot/       Bergamot WASM engine, copied from node_modules
// The version in each manifest comes from package.json.
//
// Usage: node scripts/build.mjs [firefox|chrome ...] [--watch]
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = ['firefox', 'chrome'];
const args = process.argv.slice(2);
const targets = args.filter((a) => TARGETS.includes(a));
const selected = targets.length ? targets : TARGETS;
// Read on every build, so `npm run watch` picks up version bumps.
const readVersion = () => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

const BERGAMOT = join(root, 'node_modules', '@browsermt', 'bergamot-translator');
const BERGAMOT_FILES = [
  'translator.js',
  'worker/translator-worker.js',
  'worker/bergamot-translator-worker.js',
  'worker/bergamot-translator-worker.wasm',
];

function build(target) {
  const version = readVersion();
  const out = join(root, 'dist', target);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  cpSync(join(root, 'src'), out, { recursive: true });
  cpSync(join(root, 'platform', target), out, { recursive: true });

  if (!existsSync(BERGAMOT)) throw new Error('Bergamot not found: run "npm install" first.');
  for (const f of BERGAMOT_FILES) {
    const dst = join(out, 'vendor', 'bergamot', f);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(join(BERGAMOT, f), dst);
  }

  const manifestPath = join(out, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.version = version;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`built dist/${target} (v${version})`);
}

selected.forEach(build);

if (args.includes('--watch')) {
  let timer = null;
  const rebuild = (file) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { selected.forEach(build); } catch (e) { console.error(e.message); }
    }, 150);
    if (file) console.log(`changed: ${file}`);
  };
  for (const dir of ['src', 'platform']) watch(join(root, dir), { recursive: true }, (_e, f) => rebuild(f));
  watch(join(root, 'package.json'), () => rebuild('package.json'));
  console.log('watching src/, platform/ and package.json for changes…');
}

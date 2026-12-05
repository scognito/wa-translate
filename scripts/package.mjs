// Builds both targets and creates the files to upload:
//   dist/wa-translate-firefox-<version>.zip   → addons.mozilla.org
//   dist/wa-translate-chrome-<version>.zip    → Chrome Web Store / "Load unpacked"
//   dist/wa-translate-source-<version>.zip    → source code for Mozilla reviewers
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

run(process.execPath, [join(root, 'scripts', 'build.mjs')]);

for (const target of ['firefox', 'chrome']) {
  const zip = join(root, 'dist', `wa-translate-${target}-${version}.zip`);
  rmSync(zip, { force: true });
  run('zip', ['-r', '-X', '-q', zip, '.', '-x', '*.DS_Store'], join(root, 'dist', target));
  console.log(`created ${zip}`);
}

// Source: everything tracked by git (no node_modules, dist or dev profile).
const source = join(root, 'dist', `wa-translate-source-${version}.zip`);
rmSync(source, { force: true });
if (existsSync(join(root, '.git'))) {
  run('git', ['archive', '--format=zip', `--prefix=wa-translate-${version}/`, '-o', source, 'HEAD']);
  console.log(`created ${source} (from the last commit)`);
} else {
  console.log('no git repository: source zip skipped');
}

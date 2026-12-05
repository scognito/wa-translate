// Development: builds dist/firefox, rebuilds it on every change in src/ or
// platform/, and starts Firefox with the extension and a persistent dev
// profile. web-ext reloads the extension whenever dist/firefox changes.
//
// Why not the plain CLI: with --keep-profile-changes, web-ext reads
// ~/Library/Application Support/Firefox/profiles.ini to make sure you are not
// using your everyday profile. macOS can block the terminal from reading that
// folder (EPERM). Our profile is always ./.dev-profile, never a default one,
// so we skip that check instead of granting the terminal extra disk access.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import webExt from 'web-ext';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Internal module (not in web-ext's export map), imported by file path.
const firefoxDefaults = await import(new URL('../node_modules/web-ext/lib/firefox/index.js', import.meta.url));

// Initial build, then keep rebuilding in the background.
const builder = spawn(process.execPath, [join(root, 'scripts', 'build.mjs'), 'firefox', '--watch'], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => builder.stdout.on('data', function first(d) {
  process.stdout.write(d);
  if (String(d).includes('watching')) { builder.stdout.off('data', first); builder.stdout.pipe(process.stdout); resolve(); }
}));
process.on('exit', () => builder.kill());

const profileDir = join(root, '.dev-profile');
if (!existsSync(profileDir)) mkdirSync(profileDir);

const firefoxApp = {
  ...firefoxDefaults,
  useProfile: (path, opts) => firefoxDefaults.useProfile(path, {
    ...opts,
    isFirefoxDefaultProfile: async () => false,
    createProfileFinder: () => async () => undefined,
  }),
};

await webExt.cmd.run({
  sourceDir: join(root, 'dist', 'firefox'),
  firefoxProfile: profileDir,
  keepProfileChanges: true,
  startUrl: ['https://web.whatsapp.com'],
  browserConsole: true,
  target: ['firefox-desktop'],
}, { firefoxApp });

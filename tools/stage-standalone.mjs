// Lays out the macOS or Linux standalone app, from the release VST3 and the
// launcher that `npm run package:unix` just built:
//
//   Linux    <out>/Centish/{Centish, host/, Centish.vst3/, Quick start.txt}
//   macOS    <out>/Centish/{Centish.app/Contents/{MacOS/Centish, Resources/{host/, Centish.vst3/}, Info.plist}, Quick start.txt}
//
// Windows has its own (Centish Live): standalone/package.ps1. Usage: node tools/stage-standalone.mjs [out]
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'staging');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const mac = process.platform === 'darwin';
if (!mac && process.platform !== 'linux') throw new Error('Windows is packaged by standalone/package.ps1.');

const hostPackage = join('node_modules/@soundor', mac ? 'vst3-host-darwin-universal' : 'vst3-host-linux-x64-gnu');
const hostExecutable = join(hostPackage, 'bin/soundor-vst3-host');
const launcher = 'standalone/launcher/target/release/centish-launcher';
const plugin = '.soundor/dist/vst3/Centish.vst3';
for (const path of [hostExecutable, launcher, plugin]) {
  if (!existsSync(path)) throw new Error(`Missing ${path}: build the VST3 and the launcher first.`);
}

rmSync(out, { recursive: true, force: true });
const root = join(out, 'Centish');
const app = mac ? join(root, 'Centish.app') : root;
// Where the launcher looks for host/ and Centish.vst3 (see locate() in its main.rs).
const resources = mac ? join(app, 'Contents/Resources') : app;
const executable = mac ? join(app, 'Contents/MacOS/Centish') : join(app, 'Centish');

mkdirSync(join(resources, 'host'), { recursive: true });
mkdirSync(join(executable, '..'), { recursive: true });
cpSync(launcher, executable);
cpSync(hostExecutable, join(resources, 'host/soundor-vst3-host'));
for (const name of ['NOTICE.md', 'LICENSE']) {
  if (existsSync(join(hostPackage, name))) cpSync(join(hostPackage, name), join(resources, 'host', name));
}
if (existsSync(join(hostPackage, 'licenses'))) cpSync(join(hostPackage, 'licenses'), join(resources, 'host/licenses'), { recursive: true });
cpSync(plugin, join(resources, 'Centish.vst3'), { recursive: true, verbatimSymlinks: true });
chmodSync(executable, 0o755);
chmodSync(join(resources, 'host/soundor-vst3-host'), 0o755);

if (mac) {
  cpSync('standalone/Quick start macOS.txt', join(root, 'Quick start.txt'));
  writeFileSync(join(app, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Centish</string>
  <key>CFBundleDisplayName</key><string>Centish</string>
  <key>CFBundleIdentifier</key><string>local.fredi.centish.standalone</string>
  <key>CFBundleExecutable</key><string>Centish</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Centish plays your guitar through the amp when you choose the microphone input.</string>
</dict>
</plist>
`);
  // Apple silicon runs only signed code. Ad hoc needs no Apple account; a
  // Developer ID identity (CODESIGN_IDENTITY) signs it for distribution.
  const identity = process.env.CODESIGN_IDENTITY || '-';
  const sign = (...args) => execFileSync('codesign', ['--force', '--sign', identity, ...args], { stdio: 'inherit' });
  sign(join(resources, 'host/soundor-vst3-host'));
  sign('--deep', app);
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
} else {
  cpSync('standalone/Quick start Linux.txt', join(root, 'Quick start.txt'));
}
console.log(`Centish ${version} staged in ${root}`);

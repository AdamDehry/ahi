// Build AHI's Windows installer on Linux or a Mac with electron-builder's real template and its own NSIS, warnings
// as errors (-WX), both passes (the uninstaller and the installer), including build/installer.nsh.
// The step that RUNS a Windows program (the uninstaller writes itself out) needs wine: with AHI_WINE (a wine binary)
// it runs for real and the installer works; without it a placeholder stands in and only the compile is proven.
// The app's big resources are left out either way (the installer logic is what is under test).
// Usage: npm run check:installer [-- --project <onboarding dir> --out <dir> --version <x.y.z>]
// Downloads Electron for Windows once (about 110 MB, electron-builder's cache). Default output: .tmp/installer-check.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const builder = require('electron-builder'); // first: app-builder-lib's modules import each other in this order
const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget');
const { WineVmManager } = require('app-builder-lib/out/vm/WineVm');

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const project = path.resolve(arg('project', path.resolve(__dirname, '..')));
const out = path.resolve(arg('out', path.resolve(__dirname, '../.tmp/installer-check')));
const version = arg('version', null);

let pass = 0;
const makensis = NsisTarget.prototype.executeMakensis;
NsisTarget.prototype.executeMakensis = async function (defines, commands, script, opts) {
  const name = 'BUILD_UNINSTALLER' in defines ? 'uninstaller' : 'installer';
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, `${++pass}-${name}.nsi`), script);
  await makensis.call(this, defines, commands, script, opts);
  console.log(`[installer-check] ${name} pass compiled (-WX)`);
};
WineVmManager.prototype.exec = async function (installerPath) {
  const uninstaller = path.join(path.dirname(installerPath), `${path.basename(installerPath, 'exe')}__uninstaller.exe`);
  if (!process.env.AHI_WINE) return fs.writeFileSync(uninstaller, 'placeholder');
  const r = spawnSync(process.env.AHI_WINE, [installerPath], { stdio: 'inherit', timeout: 120000 });
  if (r.status !== 0 || !fs.existsSync(uninstaller)) throw Error(`wine could not write the uninstaller (exit ${r.status})`);
};

const { build } = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'));
const config = {
  ...build, extraResources: [], directories: { output: out }, compression: 'store', electronFuses: undefined,
  win: { ...build.win, signAndEditExecutable: false }, ...(version ? { extraMetadata: { version } } : {}),
};
builder.build({ projectDir: project, config, win: ['nsis:x64'], publish: 'never' }).then(
  () => console.log(`[installer-check] OK${process.env.AHI_WINE ? ' (uninstaller written by wine: the installer is real)' : ''}`),
  (e) => { console.error('[installer-check] FAILED', e.message.slice(0, 3000)); process.exit(1); },
);

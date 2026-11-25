// Compile-check AHI's Windows installer on Linux or a Mac: electron-builder's real template and its own NSIS, with
// warnings as errors (-WX), both passes (the uninstaller and the installer), including build/installer.nsh.
// No wine here: the one step that RUNS a Windows exe (writing the uninstaller) gets a placeholder file instead, and
// the app's big resources are left out. This proves the script compiles, not what it does on Windows.
// Usage: npm run check:installer. Downloads Electron for Windows once (about 110 MB, electron-builder's cache).
// Output, with both generated scripts: .tmp/installer-check.
const fs = require('node:fs');
const path = require('node:path');
const builder = require('electron-builder'); // first: app-builder-lib's modules import each other in this order
const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget');
const { WineVmManager } = require('app-builder-lib/out/vm/WineVm');

const out = path.resolve(__dirname, '../.tmp/installer-check');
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
  fs.writeFileSync(path.join(path.dirname(installerPath), `${path.basename(installerPath, 'exe')}__uninstaller.exe`), 'placeholder');
};

const { build } = require('../package.json');
const config = { ...build, extraResources: [], directories: { output: out }, compression: 'store', win: { ...build.win, signAndEditExecutable: false }, electronFuses: undefined };
builder.build({ projectDir: path.resolve(__dirname, '..'), config, win: ['nsis:x64'], publish: 'never' }).then(
  () => console.log('[installer-check] OK'),
  (e) => { console.error('[installer-check] FAILED', e.message.slice(0, 3000)); process.exit(1); },
);

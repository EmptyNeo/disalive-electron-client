const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '..', '..');
const UNPACKED_ROOT = APP_ROOT.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');

module.exports = {
  APP_ROOT,
  UNPACKED_ROOT,
  asset: (...segments) => path.join(APP_ROOT, 'assets', ...segments),
  preload: (filename) => path.join(APP_ROOT, 'src', 'preload', filename),
  renderer: (name, file = `${name}.html`) => path.join(APP_ROOT, 'src', 'renderer', name, file),
  nativeExe: (filename) => path.join(UNPACKED_ROOT, 'native', filename),
};

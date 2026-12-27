const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function resolvePhpBinary() {
  if (process.env.PHP_BIN && fs.existsSync(process.env.PHP_BIN)) {
    return process.env.PHP_BIN;
  }
  const xamppPhp = 'C:\\xampp\\php\\php.exe';
  if (process.platform === 'win32' && fs.existsSync(xamppPhp)) {
    return xamppPhp;
  }
  return 'php';
}

const phpBin = resolvePhpBinary();
const scriptPath = path.join(__dirname, 'upload-release.php');
const extraArgs = process.argv.slice(2);

const result = spawnSync(phpBin, [scriptPath, ...extraArgs], {
  stdio: 'inherit',
  windowsHide: false,
});

if (result.error) {
  console.error(`Failed to run ${phpBin}:`, result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);

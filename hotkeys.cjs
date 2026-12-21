const path = require('node:path');
const { spawn } = require('node:child_process');
const { globalShortcut } = require('electron');

const modifierKeys = [16, 17, 18, 91, 92];
const SPECIAL_KEY_MAP = {
  8: 'Backspace', 9: 'Tab', 13: 'Return', 27: 'Escape', 32: 'Space',
  33: 'PageUp', 34: 'PageDown', 35: 'End', 36: 'Home',
  37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down',
  45: 'Insert', 46: 'Delete',
  106: 'nummult', 107: 'numadd', 109: 'numsub', 110: 'numdec', 111: 'numdiv',
  186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`',
  219: '[', 220: '\\', 221: ']', 222: "'"
};

let monitor = null;
let buffer = '';
let pressed = new Set();
let config = { pttEnabled: false, ptt: null, sounds: [], overlayEnabled: false, overlayHotkeys: [] };
let pttActive = false;
let onAction = () => {};
const macAccelerators = new Set();

function comboToAccelerator(combo) {
  if (!combo || !Number.isInteger(combo.keyCode)) return null;
  const code = combo.keyCode;
  let keyName = null;
  if (code >= 65 && code <= 90) keyName = String.fromCharCode(code);
  else if (code >= 48 && code <= 57) keyName = String.fromCharCode(code);
  else if (code >= 96 && code <= 105) keyName = `num${code - 96}`;
  else if (code >= 112 && code <= 135) keyName = `F${code - 111}`;
  else keyName = SPECIAL_KEY_MAP[code] || null;
  if (!keyName) return null;

  const parts = [];
  if (combo.ctrlKey) parts.push('Control');
  if (combo.altKey) parts.push('Alt');
  if (combo.shiftKey) parts.push('Shift');
  if (combo.metaKey) parts.push('Command');
  parts.push(keyName);
  return parts.join('+');
}

function clearMacShortcuts() {
  if (process.platform !== 'darwin') return;
  for (const acc of macAccelerators) {
    try { globalShortcut.unregister(acc); } catch (_) {}
  }
  macAccelerators.clear();
}

function registerMacShortcuts() {
  if (process.platform !== 'darwin') return;
  clearMacShortcuts();

  const registerOne = (combo, handler) => {
    const acc = comboToAccelerator(combo);
    if (!acc || macAccelerators.has(acc)) return;
    try {
      if (globalShortcut.register(acc, handler)) {
        macAccelerators.add(acc);
      }
    } catch (error) {
      console.error('macOS globalShortcut register error:', acc, error);
    }
  };

  if (config.pttEnabled && config.ptt) {
    registerOne(config.ptt, () => {
      pttActive = !pttActive;
      onAction({ type: 'ptt', active: pttActive });
    });
  }

  for (const sound of config.sounds) {
    registerOne(sound.combo, () => {
      onAction({ type: 'sound', soundId: sound.soundId });
    });
  }

  if (config.overlayEnabled) {
    for (const combo of config.overlayHotkeys) {
      registerOne(combo, () => {
        onAction({ type: 'overlay-toggle' });
      });
    }
  }
}

function validCombo(combo) {
  return combo && Number.isInteger(combo.keyCode) && combo.keyCode > 0 && combo.keyCode < 256
    ? { keyCode: combo.keyCode, ctrlKey: !!combo.ctrlKey, altKey: !!combo.altKey,
      shiftKey: !!combo.shiftKey, metaKey: !!combo.metaKey }
    : null;
}

function matches(combo) {
  return !!combo && pressed.has(combo.keyCode)
    && combo.ctrlKey === pressed.has(17)
    && combo.altKey === pressed.has(18)
    && combo.shiftKey === pressed.has(16)
    && combo.metaKey === (pressed.has(91) || pressed.has(92));
}

function releasePtt() {
  if (!pttActive) return;
  pttActive = false;
  onAction({ type: 'ptt', active: false });
}

function handleLine(line) {
  const match = /^(D|U) (\d+)$/.exec(line);
  if (!match) return;
  const key = Number(match[2]);
  const down = match[1] === 'D';
  if (down === pressed.has(key)) return;
  if (down) pressed.add(key);
  else pressed.delete(key);

  const shouldTalk = config.pttEnabled && matches(config.ptt);
  if (shouldTalk !== pttActive) {
    pttActive = shouldTalk;
    onAction({ type: 'ptt', active: shouldTalk });
  }
  if (down && !modifierKeys.includes(key)) {
    const sound = config.sounds.find(item => item.combo.keyCode === key && matches(item.combo));
    if (sound) onAction({ type: 'sound', soundId: sound.soundId });
    if (config.overlayEnabled && config.overlayHotkeys.some(combo => combo.keyCode === key && matches(combo))) {
      onAction({ type: 'overlay-toggle' });
    }
  }
}

function start() {
  if (monitor || process.platform !== 'win32') return;
  const executable = path.join(__dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'), 'hotkey-monitor.exe');
  try {
    monitor = spawn(executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    monitor.stdout.setEncoding('ascii');
    monitor.stdout.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, end).trim());
        buffer = buffer.slice(end + 1);
      }
    });
    monitor.stdin.on('error', error => console.error('Hotkey monitor input:', error));
    monitor.on('error', error => console.error('Hotkey monitor:', error));
    monitor.on('close', () => { monitor = null; pressed = new Set(); releasePtt(); });
  } catch (error) {
    monitor = null;
    console.error('Hotkey monitor:', error);
  }
}

function configure(payload, callback) {
  onAction = callback;
  releasePtt();
  pressed = new Set();
  config = {
    pttEnabled: payload?.pttEnabled === true,
    ptt: validCombo(payload?.ptt),
    sounds: Array.isArray(payload?.sounds) ? payload.sounds.slice(0, 100)
      .filter(item => ['string', 'number'].includes(typeof item?.soundId) && String(item.soundId).length < 100)
      .map(item => ({ soundId: item.soundId, combo: validCombo(item.combo) }))
      .filter(item => item.combo) : [],
    overlayEnabled: payload?.overlayEnabled === true,
    overlayHotkeys: Array.isArray(payload?.overlayHotkeys) ? payload.overlayHotkeys.slice(0, 20)
      .map(item => validCombo(item))
      .filter(Boolean) : []
  };
  const codes = new Set(modifierKeys);
  if (config.pttEnabled && config.ptt) codes.add(config.ptt.keyCode);
  for (const sound of config.sounds) codes.add(sound.combo.keyCode);
  if (config.overlayEnabled) {
    for (const combo of config.overlayHotkeys) codes.add(combo.keyCode);
  }
  if ((config.pttEnabled && config.ptt) || config.sounds.length || (config.overlayEnabled && config.overlayHotkeys.length)) {
    if (process.platform === 'darwin') {
      registerMacShortcuts();
    } else {
      start();
      if (monitor?.stdin.writable) monitor.stdin.write([...codes].join(',') + '\n');
    }
  } else {
    stop();
  }
}

function stop() {
  releasePtt();
  clearMacShortcuts();
  monitor?.kill();
  monitor = null;
}

module.exports = { configure, stop };

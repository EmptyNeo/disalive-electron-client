const path = require('node:path');
const { BrowserWindow, screen } = require('electron');

let overlayWindow = null;
let ready = false;
let interactive = false;
let mainFocused = true;
let lastMode = 'hidden'; // 'hidden' | 'passive' | 'interactive'
let lastBoundsKey = '';
let config = {
  enabled: true,
  pinned: true,
  hotkeyLabels: ['Shift + ~'],
  widgetPos: null
};
let state = {
  inCall: false,
  channelName: '',
  channelNameParts: null,
  micMuted: false,
  deafened: false,
  participants: []
};
let theme = {
  background: '#1e1f22',
  foreground: '#f2f3f5',
  muted: '#949ba4',
  border: 'rgba(255, 255, 255, 0.1)',
  accent: '#0084ff',
  danger: '#da373c',
  isLight: false
};

function targetDisplayBounds() {
  try {
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    if (display?.bounds) return display.bounds;
  } catch (_) {}
  return screen.getPrimaryDisplay().bounds;
}

function shouldShowPassive() {
  return config.enabled && config.pinned && state.inCall && !mainFocused;
}

function pushToRenderer() {
  if (!overlayWindow || overlayWindow.isDestroyed() || !ready) return;
  overlayWindow.webContents.send('overlay:state', {
    interactive,
    pinned: config.pinned,
    hotkeyLabels: config.hotkeyLabels,
    widgetPos: config.widgetPos,
    ...state
  });
  overlayWindow.webContents.send('overlay:theme', theme);
}

function boundsKey(b) {
  return b ? `${b.x},${b.y},${b.width},${b.height}` : '';
}

function syncWindowVisibility() {
  if (!config.enabled) {
    destroy();
    return;
  }
  const wantVisible = interactive || shouldShowPassive();
  if (!wantVisible) {
    if (overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
      overlayWindow.setFocusable(false);
      overlayWindow.hide();
    }
    lastMode = 'hidden';
    return;
  }

  const wasCreated = Boolean(overlayWindow && !overlayWindow.isDestroyed());
  ensureWindow();
  if (!overlayWindow || overlayWindow.isDestroyed()) return;

  const nextMode = interactive ? 'interactive' : 'passive';
  const alreadyVisible = wasCreated && overlayWindow.isVisible();

  // If the window is already visible in the exact same mode, only push updated data
  // without touching native window focus/bounds/z-order (prevents stealing focus while typing/gaming).
  if (alreadyVisible && lastMode === nextMode) {
    pushToRenderer();
    return;
  }

  // Update display bounds only when transitioning from hidden or entering interactive mode
  if (!alreadyVisible || nextMode === 'interactive') {
    const bounds = targetDisplayBounds();
    const key = boundsKey(bounds);
    if (key !== lastBoundsKey) {
      overlayWindow.setBounds(bounds);
      lastBoundsKey = key;
    }
  }

  if (nextMode === 'interactive') {
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    overlayWindow.setFocusable(true);
    overlayWindow.setIgnoreMouseEvents(false);
    overlayWindow.show();
    overlayWindow.focus();
  } else {
    overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    overlayWindow.setFocusable(false);
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    if (!alreadyVisible) {
      overlayWindow.showInactive();
    }
  }

  lastMode = nextMode;
  pushToRenderer();
}

function ensureWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) return;
  const bounds = targetDisplayBounds();
  ready = false;
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  overlayWindow = win;
  lastBoundsKey = boundsKey(bounds);
  lastMode = 'hidden';
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  win.on('closed', () => {
    if (overlayWindow === win) {
      overlayWindow = null;
      ready = false;
      interactive = false;
      lastMode = 'hidden';
      lastBoundsKey = '';
    }
  });

  win.on('blur', () => {
    if (interactive) {
      interactive = false;
      syncWindowVisibility();
    }
  });

  win.webContents.once('did-finish-load', () => {
    if (overlayWindow !== win) return;
    ready = true;
    pushToRenderer();
    syncWindowVisibility();
  });

  void win.loadFile(path.join(__dirname, 'overlay.html')).catch(error => {
    console.error('Overlay failed to load:', error);
    if (overlayWindow === win) destroy();
  });
}

function sanitizePos(pos) {
  if (!pos || typeof pos !== 'object') return null;
  const x = Number(pos.x);
  const y = Number(pos.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

function configure(nextConfig = {}) {
  config = {
    enabled: nextConfig.enabled !== false,
    pinned: nextConfig.pinned !== false,
    hotkeyLabels: Array.isArray(nextConfig.hotkeyLabels)
      ? nextConfig.hotkeyLabels.map(s => String(s || '').trim()).filter(Boolean).slice(0, 10)
      : config.hotkeyLabels,
    widgetPos: nextConfig.widgetPos !== undefined ? sanitizePos(nextConfig.widgetPos) : config.widgetPos
  };
  if (!config.enabled) {
    interactive = false;
    destroy();
    return;
  }
  syncWindowVisibility();
}

function setWidgetPos(pos) {
  const clean = sanitizePos(pos);
  if (!clean) return;
  config.widgetPos = clean;
}

function toggleInteractive() {
  if (!config.enabled) return;
  interactive = !interactive;
  syncWindowVisibility();
}

function setInteractive(value) {
  if (!config.enabled) {
    interactive = false;
    destroy();
    return;
  }
  interactive = Boolean(value);
  syncWindowVisibility();
}

function setMainWindowFocused(focused) {
  mainFocused = Boolean(focused);
  if (mainFocused && interactive) {
    interactive = false;
  }
  syncWindowVisibility();
}

function sanitizeChannelParts(parts) {
  if (!Array.isArray(parts) || parts.length === 0) return null;
  const result = [];
  for (const part of parts.slice(0, 24)) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'emoji') {
      const src = typeof part.src === 'string' ? part.src : '';
      if (/^(https?:\/\/|data:image\/(png|webp|gif|jpeg);base64,)/i.test(src)) {
        result.push({
          type: 'emoji',
          name: String(part.name || '').slice(0, 48),
          src
        });
      }
    } else if (part.type === 'text') {
      const value = String(part.value || '').slice(0, 80);
      if (value) result.push({ type: 'text', value });
    }
  }
  return result.length ? result : null;
}

function updateState(nextState = {}) {
  state = {
    inCall: Boolean(nextState.inCall),
    channelName: String(nextState.channelName || '').slice(0, 80),
    channelNameParts: sanitizeChannelParts(nextState.channelNameParts),
    micMuted: Boolean(nextState.micMuted),
    deafened: Boolean(nextState.deafened),
    participants: Array.isArray(nextState.participants)
      ? nextState.participants.slice(0, 20).map(p => ({
          id: String(p?.id || ''),
          name: String(p?.name || 'Участник').slice(0, 48),
          avatar: typeof p?.avatar === 'string' && /^https?:\/\//i.test(p.avatar) ? p.avatar : '',
          speaking: Boolean(p?.speaking),
          muted: Boolean(p?.muted),
          deafened: Boolean(p?.deafened),
          localMuted: Boolean(p?.localMuted),
          volume: Number.isFinite(Number(p?.volume)) ? Math.max(0, Math.min(2, Number(p.volume))) : 1,
          isLocal: Boolean(p?.isLocal)
        }))
      : []
  };
  syncWindowVisibility();
}

function updateTheme(nextTheme) {
  if (!nextTheme || typeof nextTheme !== 'object') return;
  theme = { ...theme, ...nextTheme };
  pushToRenderer();
}

function getWindow() {
  return overlayWindow;
}

function destroy() {
  interactive = false;
  ready = false;
  lastMode = 'hidden';
  lastBoundsKey = '';
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.destroy();
  }
  overlayWindow = null;
}

module.exports = {
  configure,
  setWidgetPos,
  toggleInteractive,
  setInteractive,
  setMainWindowFocused,
  updateState,
  updateTheme,
  getWindow,
  destroy
};

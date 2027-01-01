const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('disaliveDesktop', {
  updateTitle(title, route, icon, titleParts) { ipcRenderer.send('desktop:title', { title, route, icon, titleParts }); },
  showNotification(data) { ipcRenderer.send('desktop:notification', data); },
  setHotkeys(data) { ipcRenderer.send('desktop:hotkeys', data); },
  onHotkey(callback) { ipcRenderer.on('desktop:hotkey', (_event, action) => callback(action)); },
  setOverlayConfig(data) { ipcRenderer.send('desktop:overlay-config', data); },
  updateOverlayState(data) { ipcRenderer.send('desktop:overlay-state', data); },
  onOverlayAction(callback) { ipcRenderer.on('desktop:overlay-action', (_event, action) => callback(action)); },
  setGameActivityConfig(data) { ipcRenderer.send('desktop:game-activity-config', data); },
  onGameActivity(callback) { ipcRenderer.on('desktop:game-activity', (_event, activity) => callback(activity)); },
  onNavigate(callback) { ipcRenderer.on('desktop:navigate', (_event, route) => callback(route)); },
  onVisibility(callback) { ipcRenderer.on('desktop:visibility', (_event, state) => callback(state)); },
  openActivity(payload) { ipcRenderer.send('desktop:activity-open', payload); },
  updateActivityBounds(bounds) { ipcRenderer.send('desktop:activity-bounds', bounds); },
  reloadActivity() { ipcRenderer.send('desktop:activity-reload'); },
  closeActivity() { ipcRenderer.send('desktop:activity-close'); },
  openPopoutWindow(payload) { ipcRenderer.send('desktop:open-popout', payload); },
  onActivityUrlChanged(callback) {
    const handler = (_event, url) => callback(url);
    ipcRenderer.on('desktop:activity-url-changed', handler);
    return () => ipcRenderer.removeListener('desktop:activity-url-changed', handler);
  }
});

ipcRenderer.on('desktop:visibility', (_event, state) => {
  const hidden = Boolean(state?.hidden);
  const focused = typeof state?.focused === 'boolean' ? state.focused : !hidden;
  window.__disaliveWindowState = { hidden, focused };
  document.documentElement?.classList.toggle('desktop-window-hidden', hidden);
  window.dispatchEvent(new CustomEvent('desktop:visibility', { detail: { hidden, focused } }));
});

let themeTimer = null;
function schedulePublishTheme() {
  if (themeTimer) return;
  themeTimer = setTimeout(() => {
    themeTimer = null;
    publishTheme();
  }, 120);
}

function publishTheme() {
  const style = getComputedStyle(document.documentElement);
  ipcRenderer.send('desktop:theme', {
    background: style.getPropertyValue('--background-tertiary').trim(),
    railGradient: style.getPropertyValue('--app-rail-gradient').trim(),
    railHeight: window.innerHeight + 32,
    foreground: style.getPropertyValue('--text-normal').trim(),
    muted: style.getPropertyValue('--text-muted').trim(),
    border: style.getPropertyValue('--outline').trim(),
    accent: style.getPropertyValue('--brand').trim(),
    danger: style.getPropertyValue('--status-danger').trim(),
    snowEnabled: document.documentElement.classList.contains('snow-effects-enabled'),
    isLight: document.documentElement.getAttribute('data-theme') === 'light'
  });
}

function injectDesktopStyles() {
  if (document.getElementById('disalive-desktop-perf-style')) return;
  const style = document.createElement('style');
  style.id = 'disalive-desktop-perf-style';
  style.textContent = `
    .navbar, .footer { display: none !important; }
    html.desktop-window-hidden *,
    html.desktop-window-hidden *::before,
    html.desktop-window-hidden *::after {
      animation-play-state: paused !important;
      transition: none !important;
    }
    html.desktop-window-hidden .snow-ambience {
      display: none !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

window.addEventListener('DOMContentLoaded', () => {
  injectDesktopStyles();
  document.querySelectorAll('.navbar, .footer').forEach(element => element.remove());
  new MutationObserver(schedulePublishTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
  window.addEventListener('resize', schedulePublishTheme, { passive: true });
  publishTheme();
  setTimeout(publishTheme, 1000);
});

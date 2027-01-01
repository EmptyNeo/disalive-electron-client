const os = require('node:os');
const path = require('node:path');
const paths = require('./paths.cjs');
const hotkeys = require('./hotkeys.cjs');
const overlay = require('./overlay.cjs');
const gameActivity = require('./game-activity.cjs');
const updater = require('./updater.cjs');
const { app, BrowserWindow, WebContentsView, Tray, Menu, nativeImage, desktopCapturer, dialog, ipcMain, screen, session, shell, clipboard } = require('electron');

if (process.argv.some(argument => argument.startsWith('--squirrel-'))) {
  app.quit();
} else {
  const siteUrl = 'https://disalive.ru/app/';
  const siteOrigin = new URL(siteUrl).origin;
  const headerHeight = 32; //в Discord высота 32px
  const allowedPermissions = new Set(['media', 'display-capture', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
  const defaultTheme = { background: '#1e1f22', foreground: '#dbdee1', muted: '#949ba4', border: '#3f4147', accent: '#0e6ee2', danger: '#ed4245' };
  let theme = { ...defaultTheme, 'rail-gradient': 'none', 'rail-gradient-height': '32px', snowEnabled: false, isLight: false };
  let mainWindow, appView, titleView, pickerView, activityView, tray, trayMenuWindow, notificationWindow, tooltipWindow, splashWindow;
  const popoutWindows = new Map();
  let popoutCascadeIndex = 0;
  let activityBounds = null;
  let activityAllowedHosts = new Set();
  let activityClipboardTimer = null;
  let activityRoomPattern = null;
  let lastActivityClipboard = '';
  let notificationCleanupTimer = null;
  let tooltipCleanupTimer = null;
  let updateChoiceResolver = null;
  let checkingUpdates = false;
  let applicationStarted = false;
  let htmlFullscreen = false;
  let notifications = [];
  const notificationTimers = new Map();
  let tooltipRequest = 0;
  let quitting = false;
  let windowHidden = false;
  let windowFocused = true;
  let activeCall = false;

  function syncBackgroundThrottling() {
    if (!appView?.webContents || appView.webContents.isDestroyed()) return;
    // Allow Chromium to throttle rendering, GIF decoding and timers when hidden to tray
    // while keeping full responsiveness during an active voice/video call.
    appView.webContents.setBackgroundThrottling(windowHidden && !activeCall);
  }

  function isSiteUrl(value) {
    try { return new URL(value).origin === siteOrigin; } catch { return false; }
  }
  function openExternalUrl(value) {
    try {
      const url = new URL(value);
      if (['https:', 'http:'].includes(url.protocol)) void shell.openExternal(url.href);
    } catch { /* Ignore malformed links. */ }
  }
  function sendTo(view, channel, payload) {
    if (view?.webContents && !view.webContents.isDestroyed()) view.webContents.send(channel, payload);
  }
  function updateNavigation() {
    if (!appView) return;
    const history = appView.webContents.navigationHistory;
    sendTo(titleView, 'desktop:navigation', { back: history.canGoBack(), forward: history.canGoForward() });
  }
  function applyTheme(nextTheme) {
    if (!nextTheme || typeof nextTheme !== 'object') return;
    for (const key of Object.keys(defaultTheme)) {
      const value = nextTheme[key];
      if (typeof value === 'string' && value.length < 80 && /^(#[\da-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(value)) theme[key] = value;
    }
    const gradient = nextTheme.railGradient;
    if (gradient === 'none' || (typeof gradient === 'string' && gradient.length < 512
      && /^linear-gradient\([\da-z#\s.,%()+-]+\)$/i.test(gradient) && !/url\s*\(/i.test(gradient))) {
      theme['rail-gradient'] = gradient;
    }
    if (Number.isSafeInteger(nextTheme.railHeight) && nextTheme.railHeight >= headerHeight
      && nextTheme.railHeight <= 16384) {
      theme['rail-gradient-height'] = `${nextTheme.railHeight}px`;
    }
    if (typeof nextTheme.snowEnabled === 'boolean') theme.snowEnabled = nextTheme.snowEnabled;
    if (typeof nextTheme.isLight === 'boolean') theme.isLight = nextTheme.isLight;
    sendTo(titleView, 'desktop:theme', theme);
    for (const entry of popoutWindows.values()) {
      sendTo(entry.titleView, 'desktop:theme', theme);
    }
    if (notificationWindow && !notificationWindow.isDestroyed()) notificationWindow.webContents.send('desktop:theme', theme);
    if (trayMenuWindow && !trayMenuWindow.isDestroyed()) trayMenuWindow.webContents.send('desktop:theme', theme);
    if (tooltipWindow && !tooltipWindow.isDestroyed()) tooltipWindow.webContents.send('desktop:theme', theme);
  }

  async function selectDisplaySource() {
    return new Promise(resolve => {
      pickerView = new WebContentsView({ webPreferences: {
        preload: paths.preload('screen-picker-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true
      } });
      pickerView.setBackgroundColor('#00000000');
      mainWindow.contentView.addChildView(pickerView);
      layoutViews();
      let finished = false;
      let sources = [];
      let refreshing = false;
      let refreshTimer;
      let lastRoster = null;
      const finish = source => {
        if (finished) return;
        finished = true;
        clearInterval(refreshTimer);
        ipcMain.removeListener('desktop:pick-source', onPick);
        ipcMain.removeListener('desktop:cancel-source', onCancel);
        ipcMain.removeListener('desktop:refresh-sources', onRefresh);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(pickerView);
        if (!pickerView.webContents.isDestroyed()) pickerView.webContents.close();
        pickerView = null;
        if (appView && !appView.webContents.isDestroyed()) appView.webContents.focus();
        resolve(source);
      };
      const onPick = (event, sourceId) => {
        if (event.sender === pickerView?.webContents) finish(sources.find(source => source.id === sourceId) || null);
      };
      const onCancel = event => { if (event.sender === pickerView?.webContents) finish(null); };
      const refresh = async () => {
        if (refreshing || finished) return;
        refreshing = true;
        try {
          const [windows, screens] = await Promise.all([
            desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 360, height: 210 }, fetchWindowIcons: true }),
            desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 360, height: 210 } })
          ]);
          if (finished) return;
          sources = [...windows, ...screens];
          const roster = sources.map(source => `${source.id}\u0000${source.name}`).sort().join('\u0001');
          if (roster === lastRoster) return;
          lastRoster = roster;
          sendTo(pickerView, 'desktop:sources', {
            theme,
            sources: sources.map(source => ({ id: source.id, name: source.name,
              type: source.id.startsWith('screen:') ? 'screen' : 'window',
              thumbnail: source.thumbnail.toDataURL(),
              icon: source.appIcon?.isEmpty() ? '' : source.appIcon?.toDataURL() || '' }))
          });
        } catch (error) {
          if (!finished) {
            lastRoster = null;
            sources = [];
            sendTo(pickerView, 'desktop:sources', { theme, sources: [], error: String(error) });
          }
        } finally { refreshing = false; }
      };
      const onRefresh = event => { if (event.sender === pickerView?.webContents) void refresh(); };
      ipcMain.on('desktop:pick-source', onPick);
      ipcMain.on('desktop:cancel-source', onCancel);
      ipcMain.on('desktop:refresh-sources', onRefresh);
      pickerView.webContents.on('destroyed', () => finish(null));
      pickerView.webContents.once('did-finish-load', () => {
        void refresh();
        refreshTimer = setInterval(() => {
          if (mainWindow?.isVisible() && !mainWindow.isMinimized()) void refresh();
        }, 3000);
      });
      pickerView.webContents.loadFile(paths.renderer('screen-picker')).catch(() => finish(null));
    });
  }
  function configurePermissions() {
    const webSession = session.defaultSession;
    webSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
      isSiteUrl(requestingOrigin) && allowedPermissions.has(permission));
    webSession.setPermissionRequestHandler((contents, permission, callback, details) =>
      callback(isSiteUrl(details.requestingUrl || contents.getURL()) && allowedPermissions.has(permission)));
    webSession.setDisplayMediaRequestHandler(async (request, callback) => {
      if (!isSiteUrl(request.securityOrigin) || !mainWindow || pickerView) return callback(null);
      try {
        const source = await selectDisplaySource();
        callback(source ? { video: source, ...(request.audioRequested ? { audio: 'loopback' } : {}) } : null);
      } catch { callback(null); }
    });
  }

  function isSafeActivityUrl(value) {
    try {
      const url = new URL(String(value || ''));
      if (url.protocol === 'https:') return true;
      if (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return true;
      return false;
    } catch { return false; }
  }
  function positionActivityView() {
    if (!activityView || !mainWindow || mainWindow.isDestroyed()) return;
    if (!activityBounds || !activityBounds.visible || pickerView || windowHidden) {
      activityView.setVisible(false);
      return;
    }
    const yOffset = htmlFullscreen ? 0 : headerHeight;
    const zoom = (appView && !appView.webContents.isDestroyed())
      ? (appView.webContents.getZoomFactor() || 1)
      : 1;
    const [contentWidth, contentHeight] = mainWindow.getContentSize();
    const rawX = Math.round(Number(activityBounds.x || 0) * zoom);
    const rawY = Math.round(Number(activityBounds.y || 0) * zoom) + yOffset;
    const rawWidth = Math.round(Number(activityBounds.width || 0) * zoom);
    const rawHeight = Math.round(Number(activityBounds.height || 0) * zoom);

    const x = Math.max(0, Math.min(rawX, contentWidth));
    const y = Math.max(yOffset, Math.min(rawY, contentHeight));
    const width = Math.max(0, Math.min(rawWidth - Math.max(0, x - rawX), contentWidth - x));
    const height = Math.max(0, Math.min(rawHeight - Math.max(0, y - rawY), contentHeight - y));

    if (width < 40 || height < 40) {
      activityView.setVisible(false);
      return;
    }

    activityView.setBounds({ x, y, width, height });
    if (typeof activityView.setBorderRadius === 'function') {
      const radius = Math.max(0, Math.round(Number(activityBounds.borderRadius ?? 10) * zoom));
      activityView.setBorderRadius(radius);
    }
    activityView.setVisible(true);
  }
  function stopActivityClipboardWatch() {
    if (activityClipboardTimer) {
      clearInterval(activityClipboardTimer);
      activityClipboardTimer = null;
    }
  }
  function startActivityClipboardWatch() {
    stopActivityClipboardWatch();
    try { lastActivityClipboard = clipboard.readText().trim(); } catch { lastActivityClipboard = ''; }
    activityClipboardTimer = setInterval(() => {
      if (!activityView || activityView.webContents.isDestroyed() || !activityBounds?.visible || windowHidden) return;
      let text = '';
      try { text = clipboard.readText().trim(); } catch { return; }
      if (!text || text === lastActivityClipboard || text.length > 512) return;
      lastActivityClipboard = text;
      if (!isSafeActivityUrl(text)) return;
      try {
        const parsed = new URL(text);
        const hostOk = activityAllowedHosts.size === 0 || activityAllowedHosts.has(parsed.hostname);
        const lastSeg = parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean).pop() || '';
        const hasPathRoom = /[0-9]/.test(lastSeg) && lastSeg.length >= 4;
        const matchesRoom = activityRoomPattern
          ? activityRoomPattern.test(text)
          : Boolean(parsed.search || parsed.hash || hasPathRoom);
        if (hostOk && matchesRoom) {
          sendTo(appView, 'desktop:activity-url-changed', text);
        }
      } catch { /* ignore */ }
    }, 500);
  }
  function closeActivityView() {
    stopActivityClipboardWatch();
    activityBounds = null;
    activityAllowedHosts = new Set();
    activityRoomPattern = null;
    if (!activityView) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.contentView.removeChildView(activityView); } catch { /* ignore */ }
    }
    if (!activityView.webContents.isDestroyed()) activityView.webContents.close();
    activityView = null;
  }
  function openActivityView(payload) {
    if (!mainWindow || mainWindow.isDestroyed() || !payload || !isSafeActivityUrl(payload.url)) return;
    activityBounds = payload.bounds || null;
    const hosts = new Set();
    if (Array.isArray(payload.allowedHosts)) {
      for (const h of payload.allowedHosts) {
        if (typeof h === 'string' && h.trim()) hosts.add(h.trim().toLowerCase());
      }
    }
    try { hosts.add(new URL(payload.url).hostname.toLowerCase()); } catch { /* ignore */ }
    activityAllowedHosts = hosts;
    activityRoomPattern = null;
    if (typeof payload.roomUrlPattern === 'string' && payload.roomUrlPattern.trim() && payload.roomUrlPattern.length <= 160) {
      try { activityRoomPattern = new RegExp(payload.roomUrlPattern.trim(), 'i'); } catch { activityRoomPattern = null; }
    }
    if (!activityView || activityView.webContents.isDestroyed()) {
      activityView = new WebContentsView({
        webPreferences: {
          partition: 'persist:activities',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webviewTag: false
        }
      });
      activityView.setBackgroundColor('#1a1b1e');
      activityView.webContents.setWindowOpenHandler(({ url }) => {
        if (isSafeActivityUrl(url)) openExternalUrl(url);
        return { action: 'deny' };
      });
      const emitUrl = (_event, url) => {
        if (isSafeActivityUrl(url)) sendTo(appView, 'desktop:activity-url-changed', url);
      };
      activityView.webContents.on('did-navigate', emitUrl);
      activityView.webContents.on('did-navigate-in-page', emitUrl);
      mainWindow.contentView.addChildView(activityView);
    }
    positionActivityView();
    if (payload.autoSyncClipboard !== false) {
      startActivityClipboardWatch();
    } else {
      stopActivityClipboardWatch();
    }
    if (payload.forceReload || activityView.webContents.getURL() !== payload.url) {
      void activityView.webContents.loadURL(payload.url).catch(() => {});
    }
  }

  function layoutViews() {
    if (!mainWindow || !titleView || !appView) return;
    const [width, height] = mainWindow.getContentSize();
    titleView.setVisible(!htmlFullscreen);
    if (!htmlFullscreen) titleView.setBounds({ x: 0, y: 0, width, height: headerHeight });
    appView.setBounds({ x: 0, y: htmlFullscreen ? 0 : headerHeight,
      width, height: Math.max(1, height - (htmlFullscreen ? 0 : headerHeight)) });
    positionActivityView();
    pickerView?.setBounds({ x: 0, y: 0, width, height });
  }
  function openMainWindow() {
    if (!mainWindow && splashWindow) { splashWindow.show(); splashWindow.focus(); return; }
    if (!mainWindow) createMainWindow();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    trayMenuWindow?.hide();
  }
  function buildDesktopUserAgent(baseUa) {
    const version = app.getVersion() || '1.0.0';
    const rawHost = String(os.hostname() || '').trim();
    const safeHost = rawHost.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    const cleaned = String(baseUa || '').replace(/\s*Electron\/[^\s]+/gi, '').trim();
    const hostToken = safeHost ? ` DisaliveHost/${encodeURIComponent(safeHost)}` : '';
    return `${cleaned} DisaliveClient/${version}${hostToken}`;
  }

  function normalizePopoutRoute(value) {
    const cleaned = '/' + String(value || '').trim().replace(/^#?\/+/, '').replace(/\/+$/, '');
    return /^\/(?:chat\/\d+|servers\/\d+\/channels\/\d+)$/.test(cleaned) ? cleaned : null;
  }
  function isPopoutSiteUrl(value) {
    try {
      const parsed = new URL(String(value || ''));
      return parsed.origin === siteOrigin && parsed.searchParams.get('popout') === '1' && Boolean(normalizePopoutRoute(parsed.hash));
    } catch { return false; }
  }
  function findPopoutByAppContents(contents) {
    if (!contents) return null;
    for (const entry of popoutWindows.values()) {
      if (entry.appView?.webContents === contents) return entry;
    }
    return null;
  }
  function findPopoutByTitleContents(contents) {
    if (!contents) return null;
    for (const entry of popoutWindows.values()) {
      if (entry.titleView?.webContents === contents) return entry;
    }
    return null;
  }
  function sanitizeTitleParts(parts, maxTextLen = 120) {
    if (!Array.isArray(parts) || parts.length === 0) return null;
    const result = [];
    for (const part of parts.slice(0, 32)) {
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
        const value = String(part.value || '').slice(0, maxTextLen);
        if (value) result.push({ type: 'text', value });
      }
    }
    return result.length ? result : null;
  }
  function buildTitlePayload(payload, extra = {}) {
    const title = String(payload?.title || 'Disalive').slice(0, 100);
    const route = String(payload?.route || '');
    const type = /servers\//.test(route) ? 'server' : /chat\//.test(route) ? 'chat'
      : /discover-servers/.test(route) ? 'discover' : /profiles\//.test(route) ? 'profile' : 'friends';
    let icon = '';
    if (type === 'server' && typeof payload?.icon === 'string' && payload.icon.length < 2048) {
      try {
        const imagePath = payload.icon.replace(/^\/var\/www\/VoiceHub/, '');
        const imageUrl = new URL(/^https?:\/\//.test(imagePath) ? imagePath : encodeURI(imagePath), siteOrigin);
        if (imageUrl.protocol === 'https:') icon = imageUrl.href;
      } catch { /* Use the app icon. */ }
    }
    return { title, titleParts: sanitizeTitleParts(payload?.titleParts), type, icon, ...extra };
  }
  function openPopoutWindow(payload) {
    const route = normalizePopoutRoute(payload?.route);
    if (!route) return;
    const windowKey = String(payload?.windowKey || route).slice(0, 100);
    const existing = popoutWindows.get(windowKey);
    if (existing && existing.win && !existing.win.isDestroyed()) {
      if (existing.win.isMinimized()) existing.win.restore();
      existing.win.show();
      existing.win.focus();
      return;
    }

    const display = (mainWindow && !mainWindow.isDestroyed())
      ? screen.getDisplayMatching(mainWindow.getBounds())
      : screen.getPrimaryDisplay();
    const { workArea } = display;
    const width = Math.min(960, Math.max(520, Math.round(workArea.width * 0.62)));
    const height = Math.min(760, Math.max(540, Math.round(workArea.height * 0.78)));
    const offset = (popoutCascadeIndex % 5) * 28;
    popoutCascadeIndex += 1;
    const x = Math.round(workArea.x + Math.max(16, (workArea.width - width) / 2 + offset));
    const y = Math.round(workArea.y + Math.max(16, (workArea.height - height) / 2 + offset));

    const initialTitle = String(payload?.title || 'Disalive').slice(0, 100);
    const win = new BrowserWindow({
      title: initialTitle,
      x, y, width, height,
      minWidth: 420,
      minHeight: 480,
      frame: false,
      backgroundColor: theme.background || '#1e1f22',
      autoHideMenuBar: true,
      icon: paths.asset('icon.png')
    });
    const popoutTitleView = new WebContentsView({
      webPreferences: {
        preload: paths.preload('titlebar-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true
      }
    });
    const popoutAppView = new WebContentsView({
      webPreferences: {
        preload: paths.preload('app-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false,
        backgroundThrottling: true
      }
    });
    popoutAppView.webContents.setUserAgent(buildDesktopUserAgent(popoutAppView.webContents.getUserAgent()));
    win.contentView.addChildView(popoutAppView);
    win.contentView.addChildView(popoutTitleView);

    const entry = { key: windowKey, win, appView: popoutAppView, titleView: popoutTitleView, htmlFullscreen: false };
    popoutWindows.set(windowKey, entry);

    const layoutPopout = () => {
      if (win.isDestroyed()) return;
      const [contentWidth, contentHeight] = win.getContentSize();
      popoutTitleView.setVisible(!entry.htmlFullscreen);
      if (!entry.htmlFullscreen) popoutTitleView.setBounds({ x: 0, y: 0, width: contentWidth, height: headerHeight });
      popoutAppView.setBounds({
        x: 0,
        y: entry.htmlFullscreen ? 0 : headerHeight,
        width: contentWidth,
        height: Math.max(1, contentHeight - (entry.htmlFullscreen ? 0 : headerHeight))
      });
    };
    layoutPopout();

    const setPopoutState = (hidden, focused) => {
      const isHidden = Boolean(hidden);
      const isFocused = Boolean(focused) && !isHidden;
      if (!popoutAppView.webContents.isDestroyed()) {
        popoutAppView.webContents.setBackgroundThrottling(isHidden);
        sendTo(popoutAppView, 'desktop:visibility', { hidden: isHidden, focused: isFocused });
      }
      sendTo(popoutTitleView, 'desktop:visibility', { hidden: isHidden, focused: isFocused });
    };
    win.on('minimize', () => setPopoutState(true, false));
    win.on('hide', () => setPopoutState(true, false));
    win.on('restore', () => setPopoutState(false, win.isFocused()));
    win.on('show', () => setPopoutState(false, win.isFocused()));
    win.on('focus', () => setPopoutState(false, true));
    win.on('blur', () => setPopoutState(!win.isVisible() || win.isMinimized(), false));
    popoutAppView.webContents.on('did-finish-load', () => {
      if (!win.isDestroyed()) setPopoutState(!win.isVisible() || win.isMinimized(), win.isFocused());
    });
    win.on('resize', layoutPopout);
    win.on('maximize', () => { sendTo(popoutTitleView, 'desktop:maximized', true); layoutPopout(); });
    win.on('unmaximize', () => { sendTo(popoutTitleView, 'desktop:maximized', false); layoutPopout(); });
    win.on('enter-full-screen', layoutPopout);
    win.on('leave-full-screen', layoutPopout);
    popoutAppView.webContents.on('enter-html-full-screen', () => { entry.htmlFullscreen = true; layoutPopout(); });
    popoutAppView.webContents.on('leave-html-full-screen', () => { entry.htmlFullscreen = false; layoutPopout(); });

    const handlePopoutKey = (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') {
        event.preventDefault();
        if (entry.htmlFullscreen) void popoutAppView.webContents.executeJavaScript('document.exitFullscreen()').catch(() => {});
        else win.setFullScreen(!win.isFullScreen());
      } else if (input.key === 'Escape' && win.isFullScreen() && !entry.htmlFullscreen) {
        event.preventDefault();
        win.setFullScreen(false);
      }
    };
    popoutAppView.webContents.on('before-input-event', handlePopoutKey);
    popoutTitleView.webContents.on('before-input-event', handlePopoutKey);

    popoutAppView.webContents.setWindowOpenHandler(({ url }) => {
      if (isPopoutSiteUrl(url)) {
        const parsed = new URL(url);
        openPopoutWindow({ route: parsed.hash, windowKey: parsed.hash });
      } else {
        openExternalUrl(url);
      }
      return { action: 'deny' };
    });
    popoutAppView.webContents.on('will-navigate', (event, url) => {
      if (isSiteUrl(url)) return;
      event.preventDefault();
      openExternalUrl(url);
    });

    win.on('closed', () => {
      if (popoutWindows.get(windowKey) === entry) popoutWindows.delete(windowKey);
      if (!popoutAppView.webContents.isDestroyed()) popoutAppView.webContents.close();
      if (!popoutTitleView.webContents.isDestroyed()) popoutTitleView.webContents.close();
    });

    const initialTitlePayload = buildTitlePayload(
      { title: initialTitle, titleParts: payload?.titleParts, route, icon: payload?.icon },
      { popout: true }
    );
    popoutTitleView.webContents.once('did-finish-load', () => {
      sendTo(popoutTitleView, 'desktop:title', initialTitlePayload);
      sendTo(popoutTitleView, 'desktop:theme', theme);
      sendTo(popoutTitleView, 'desktop:navigation', { back: false, forward: false });
    });

    const targetUrl = `${siteUrl}?popout=1#${route}`;
    void popoutTitleView.webContents.loadFile(paths.renderer('titlebar'));
    void popoutAppView.webContents.loadURL(targetUrl).catch(() => {});
  }
  function closeAllPopoutWindows() {
    for (const entry of [...popoutWindows.values()]) {
      if (entry.win && !entry.win.isDestroyed()) entry.win.destroy();
    }
    popoutWindows.clear();
  }

  function createMainWindow() {
    mainWindow = new BrowserWindow({ title: 'Disalive', width: 1280, height: 800, minWidth: 800, minHeight: 600,
      frame: false, backgroundColor: '#1e1f22', autoHideMenuBar: true,
      icon: paths.asset('icon.png') });
    titleView = new WebContentsView({ webPreferences: { preload: paths.preload('titlebar-preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true } });
    appView = new WebContentsView({ webPreferences: { preload: paths.preload('app-preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false,
      backgroundThrottling: true } });
    appView.webContents.setUserAgent(buildDesktopUserAgent(appView.webContents.getUserAgent()));
    mainWindow.contentView.addChildView(appView);
    mainWindow.contentView.addChildView(titleView);
    layoutViews();
    const emitMainWindowState = (hidden, focused) => {
      windowHidden = Boolean(hidden);
      windowFocused = Boolean(focused) && !windowHidden;
      positionActivityView();
      if (appView?.webContents && !appView.webContents.isDestroyed()) {
        syncBackgroundThrottling();
        sendTo(appView, 'desktop:visibility', { hidden: windowHidden, focused: windowFocused });
      }
      sendTo(titleView, 'desktop:visibility', { hidden: windowHidden, focused: windowFocused });
      if (windowHidden && tooltipWindow && !tooltipWindow.isDestroyed()) {
        tooltipWindow.destroy();
        tooltipWindow = null;
      }
    };
    mainWindow.on('minimize', () => { emitMainWindowState(true, false); overlay.setMainWindowFocused(false); });
    mainWindow.on('hide', () => { emitMainWindowState(true, false); overlay.setMainWindowFocused(false); });
    mainWindow.on('restore', () => emitMainWindowState(false, mainWindow.isFocused()));
    mainWindow.on('show', () => emitMainWindowState(false, mainWindow.isFocused()));
    mainWindow.on('focus', () => { emitMainWindowState(false, true); overlay.setMainWindowFocused(true); });
    mainWindow.on('blur', () => { emitMainWindowState(!mainWindow.isVisible() || mainWindow.isMinimized(), false); overlay.setMainWindowFocused(false); });
    mainWindow.on('resize', layoutViews);
    mainWindow.on('maximize', () => { sendTo(titleView, 'desktop:maximized', true); layoutViews(); });
    mainWindow.on('unmaximize', () => { sendTo(titleView, 'desktop:maximized', false); layoutViews(); });
    mainWindow.on('enter-full-screen', layoutViews);
    mainWindow.on('leave-full-screen', layoutViews);
    appView.webContents.on('zoom-changed', () => positionActivityView());
    appView.webContents.on('enter-html-full-screen', () => {
      htmlFullscreen = true;
      layoutViews();
    });
    appView.webContents.on('leave-html-full-screen', () => {
      htmlFullscreen = false;
      layoutViews();
    });
    const handleFullScreenKey = (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') {
        event.preventDefault();
        if (htmlFullscreen) void appView.webContents.executeJavaScript('document.exitFullscreen()').catch(() => {});
        else mainWindow.setFullScreen(!mainWindow.isFullScreen());
      } else if (input.key === 'Escape' && mainWindow.isFullScreen() && !htmlFullscreen) {
        event.preventDefault();
        mainWindow.setFullScreen(false);
      }
    };
    appView.webContents.on('before-input-event', handleFullScreenKey);
    titleView.webContents.on('before-input-event', handleFullScreenKey);
    mainWindow.on('close', event => { if (!quitting) { event.preventDefault(); mainWindow.hide(); } });
    mainWindow.on('closed', () => {
      hotkeys.configure(null, () => {});
      overlay.destroy();
      closeActivityView();
      if (pickerView && !pickerView.webContents.isDestroyed()) pickerView.webContents.close();
      pickerView = null;
      tooltipWindow?.destroy();
      tooltipWindow = null;
      appView?.webContents.close();
      titleView?.webContents.close();
      mainWindow = appView = titleView = null;
    });
    appView.webContents.setWindowOpenHandler(({ url }) => {
      if (isPopoutSiteUrl(url)) {
        const parsed = new URL(url);
        openPopoutWindow({ route: parsed.hash, windowKey: parsed.hash });
      } else {
        openExternalUrl(url);
      }
      return { action: 'deny' };
    });
    appView.webContents.on('will-navigate', (event, url) => {
      if (isSiteUrl(url)) return;
      event.preventDefault();
      openExternalUrl(url);
    });
    for (const eventName of ['did-navigate', 'did-navigate-in-page', 'did-finish-load']) appView.webContents.on(eventName, updateNavigation);
    appView.webContents.on('did-finish-load', () => {
      if (!appView.webContents.getURL().startsWith(siteUrl)) hotkeys.configure(null, () => {});
      if (mainWindow && !mainWindow.isDestroyed()) {
        emitMainWindowState(!mainWindow.isVisible() || mainWindow.isMinimized(), mainWindow.isFocused());
      }
    });
    appView.webContents.on('did-fail-load', async (_event, code, _message, url, isMainFrame) => {
      if (code === -3 || !isMainFrame || !mainWindow || mainWindow.isDestroyed()) return;
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning', title: 'Нет соединения с Disalive', message: 'Не удалось загрузить приложение.', detail: url,
        buttons: ['Повторить', 'Закрыть'], defaultId: 0, cancelId: 1
      });
      if (response === 0 && !mainWindow.isDestroyed()) void appView.webContents.loadURL(siteUrl).catch(() => {});
      else if (!mainWindow.isDestroyed()) mainWindow.hide();
    });
    titleView.webContents.once('did-finish-load', () => {
      sendTo(titleView, 'desktop:title', { title: 'Disalive', type: 'app' });
      sendTo(titleView, 'desktop:theme', theme);
      updateNavigation();
    });
    void titleView.webContents.loadFile(paths.renderer('titlebar'));
    void appView.webContents.loadURL(siteUrl).catch(() => {});
  }

  const trayMenuWidth = 176;
  const trayMenuHeight = 82;
  let trayMenuShownAt = 0;
  function showTrayMenu() {
    if (!trayMenuWindow) {
      trayMenuWindow = new BrowserWindow({ width: trayMenuWidth, height: trayMenuHeight, frame: false, transparent: true, show: false,
        skipTaskbar: true, resizable: false, alwaysOnTop: true,
        webPreferences: { preload: paths.preload('tray-menu-preload.cjs'),
          contextIsolation: true, nodeIntegration: false, sandbox: true } });
      trayMenuWindow.on('blur', () => {
        const delay = Math.max(0, 250 - (Date.now() - trayMenuShownAt));
        setTimeout(() => {
          if (trayMenuWindow && !trayMenuWindow.isDestroyed() && !trayMenuWindow.isFocused()) trayMenuWindow.hide();
        }, delay);
      });
      trayMenuWindow.webContents.once('did-finish-load', () => trayMenuWindow.webContents.send('desktop:theme', theme));
      void trayMenuWindow.loadFile(paths.renderer('tray-menu'));
    }
    const bounds = tray.getBounds();
    const { workArea } = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
    const x = Math.min(Math.max(bounds.x + bounds.width / 2 - trayMenuWidth / 2, workArea.x + 8), workArea.x + workArea.width - trayMenuWidth - 8);
    const y = Math.max(workArea.y + 4, bounds.y - trayMenuHeight - 2);
    trayMenuWindow.setPosition(Math.round(x), Math.round(y));
    trayMenuShownAt = Date.now();
    trayMenuWindow.show();
    trayMenuWindow.focus();
  }
  function createTray() {
    if (process.platform === 'darwin') {
      const icon = nativeImage.createFromPath(paths.asset('icon.png')).resize({ width: 18, height: 18 });
      tray = new Tray(icon);
      tray.setToolTip('Disalive');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Открыть Disalive', click: openMainWindow },
        { type: 'separator' },
        { label: 'Выйти', click: () => { quitting = true; app.quit(); } }
      ]));
      return;
    }
    tray = new Tray(nativeImage.createFromPath(paths.asset('icon.ico')));
    tray.setToolTip('Disalive');
    tray.on('double-click', openMainWindow);
    tray.on('right-click', () => setTimeout(showTrayMenu, 0));
  }

  function setupApplicationMenu() {
    if (process.platform === 'darwin') {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        {
          label: app.name,
          submenu: [
            { role: 'about', label: 'О Disalive' },
            { type: 'separator' },
            { role: 'hide', label: 'Скрыть Disalive' },
            { role: 'hideOthers', label: 'Скрыть остальные' },
            { role: 'unhide', label: 'Показать все' },
            { type: 'separator' },
            { role: 'quit', label: 'Выйти из Disalive' }
          ]
        },
        {
          label: 'Правка',
          submenu: [
            { role: 'undo', label: 'Отменить' },
            { role: 'redo', label: 'Повторить' },
            { type: 'separator' },
            { role: 'cut', label: 'Вырезать' },
            { role: 'copy', label: 'Копировать' },
            { role: 'paste', label: 'Вставить' },
            { role: 'selectAll', label: 'Выбрать всё' }
          ]
        },
        {
          label: 'Окно',
          submenu: [
            { role: 'minimize', label: 'Свернуть' },
            { role: 'zoom', label: 'Изменить размер' },
            { role: 'close', label: 'Закрыть окно' }
          ]
        }
      ]));
      return;
    }
    Menu.setApplicationMenu(null);
  }

  function showSplash() {
    if (splashWindow && !splashWindow.isDestroyed()) { splashWindow.show(); return; }
    splashWindow = new BrowserWindow({ width: 360, height: 288, frame: false, resizable: false,
      backgroundColor: '#1e1f22', skipTaskbar: true, icon: paths.asset('icon.png'),
      webPreferences: { preload: paths.preload('splash-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true } });
    splashWindow.on('closed', () => { splashWindow = null; });
    void splashWindow.loadFile(paths.renderer('splash'));
  }

  function updateSplash(state) {
    const contents = splashWindow?.webContents;
    if (!contents || contents.isDestroyed()) return;
    const send = () => { if (!contents.isDestroyed()) contents.send('desktop:update-state', state); };
    if (contents.isLoading()) contents.once('did-finish-load', send);
    else send();
  }

  function startApplication() {
    if (applicationStarted || quitting) return;
    applicationStarted = true;
    splashWindow?.close();
    createMainWindow();
    createTray();
    setInterval(() => { void checkForUpdates(false); }, 6 * 60 * 60 * 1000).unref();
  }

  async function checkForUpdates(startup) {
    if (checkingUpdates || quitting) return;
    checkingUpdates = true;
    const startedAt = Date.now();
    if (startup) { showSplash(); updateSplash({ text: 'Проверяем обновления...', progress: 12 }); }
    try {
      const update = await updater.check();
      if (!update) {
        if (startup) {
          updateSplash({ text: 'Запуск Disalive...', progress: 100 });
          await new Promise(resolve => setTimeout(resolve, Math.max(0, 700 - (Date.now() - startedAt))));
          startApplication();
        }
        return;
      }
      showSplash();
      const notes = String(update.changelog || update.about || '').trim();
      while (!quitting) {
        if (notes && splashWindow && !splashWindow.isDestroyed()) {
          splashWindow.setSize(430, 440);
          splashWindow.center();
        }
        updateSplash({ text: `Доступна версия ${update.version}`, progress: 0, choices: true, changelog: notes });
        const choice = await new Promise(resolve => { updateChoiceResolver = resolve; });
        updateChoiceResolver = null;
        if (choice !== 'install') break;
        try {
          if (splashWindow && !splashWindow.isDestroyed()) {
            splashWindow.setSize(360, 288);
            splashWindow.center();
          }
          updateSplash({ text: 'Загружаем обновление...', progress: 0 });
          const files = await updater.download(update, progress =>
            updateSplash({ text: `Загружаем обновление... ${progress}%`, progress }));
          updateSplash({ text: 'Устанавливаем обновление...', progress: 100 });
          await updater.install(files);
          quitting = true;
          app.quit();
          return;
        } catch (error) {
          console.error('Update installation failed:', error);
          updateSplash({ text: 'Не удалось установить обновление. Повторите попытку.', progress: 0, choices: true, changelog: notes });
        }
      }
      splashWindow?.close();
      if (startup) startApplication();
    } catch (error) {
      console.error('Update check failed:', error);
      if (startup) startApplication();
    } finally {
      checkingUpdates = false;
    }
  }

  function layoutNotifications() {
    if (!notificationWindow || notificationWindow.isDestroyed()) return;
    if (!notifications.length) {
      notificationWindow.hide();
      clearTimeout(notificationCleanupTimer);
      notificationCleanupTimer = setTimeout(() => {
        if (!notifications.length && notificationWindow && !notificationWindow.isDestroyed()) {
          notificationWindow.destroy();
          notificationWindow = null;
        }
      }, 10000);
      return;
    }
    clearTimeout(notificationCleanupTimer);
    if (notificationWindow.webContents.isDestroyed() || notificationWindow.webContents.isLoadingMainFrame()) return;
    let display;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
      display = screen.getDisplayMatching(mainWindow.getBounds());
    } else {
      try {
        display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      } catch {
        display = screen.getPrimaryDisplay();
      }
    }
    const { workArea } = display;
    const width = 366;
    const height = notifications.length * 72 + (notifications.length - 1) * 8 + 8;
    notificationWindow.setBounds({ x: workArea.x + workArea.width - width - 16,
      y: workArea.y + workArea.height - height - 16, width, height });
    notificationWindow.setAlwaysOnTop(true, 'screen-saver', 1);
    notificationWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    notificationWindow.showInactive();
    if (typeof notificationWindow.moveTop === 'function') notificationWindow.moveTop();
    notificationWindow.webContents.send('desktop:notifications', { notifications, theme });
  }
  function removeNotification(id) {
    clearTimeout(notificationTimers.get(id));
    notificationTimers.delete(id);
    notifications = notifications.filter(item => item.id !== id);
    layoutNotifications();
  }
  function ensureNotificationWindow() {
    if (notificationWindow && !notificationWindow.isDestroyed() && !notificationWindow.webContents.isDestroyed()) return;
    const window = new BrowserWindow({ width: 366, height: 80, frame: false, transparent: true,
      show: false, alwaysOnTop: true, focusable: false, skipTaskbar: true, resizable: false,
      webPreferences: { preload: paths.preload('notification-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true } });
    window.setAlwaysOnTop(true, 'screen-saver', 1);
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    notificationWindow = window;
    window.on('closed', () => {
      if (notificationWindow !== window) return;
      notificationWindow = null;
      if (!quitting && notifications.length) ensureNotificationWindow();
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      console.error('Notification renderer stopped:', details.reason);
      if (notificationWindow !== window) return;
      notificationWindow = null;
      window.destroy();
      if (!quitting && notifications.length) ensureNotificationWindow();
    });
    window.on('unresponsive', () => {
      if (notificationWindow === window && !window.webContents.isDestroyed()) window.webContents.reload();
    });
    window.webContents.on('did-fail-load', (_event, code, message, _url, isMainFrame) => {
      if (code === -3 || !isMainFrame || notificationWindow !== window) return;
      console.error('Notification overlay load failed:', code, message);
      notificationWindow = null;
      window.destroy();
    });
    window.webContents.on('did-finish-load', () => {
      if (notificationWindow === window) layoutNotifications();
    });
    void window.loadFile(paths.renderer('notification')).catch(error => {
      console.error('Notification overlay failed to load:', error);
      if (notificationWindow === window) {
        notificationWindow = null;
        window.destroy();
      }
    });
  }
  function showNotification(data) {
    if (!data || typeof data !== 'object') return;
    const title = String(data.title || 'Disalive').slice(0, 120);
    const titleParts = sanitizeTitleParts(data.titleParts, 120);
    const body = String(data.body || '').slice(0, 600);
    const bodyParts = sanitizeTitleParts(data.bodyParts, 400);
    const tag = String(data.tag || '').slice(0, 120);
    const route = typeof data.path === 'string' && /^\/?[\w/#-]+$/.test(data.path) ? data.path : '';
    let icon = '';
    try {
      const iconUrl = new URL(data.icon);
      if (iconUrl.protocol === 'https:') icon = iconUrl.href;
    } catch { /* use fallback */ }
    applyTheme(data.theme);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    notifications.push({ id, title, titleParts, body, bodyParts, icon, route, tag });
    while (notifications.length > 3) {
      const oldest = notifications.shift();
      clearTimeout(notificationTimers.get(oldest.id));
      notificationTimers.delete(oldest.id);
    }
    ensureNotificationWindow();
    layoutNotifications();
    notificationTimers.set(id, setTimeout(() => removeNotification(id), 8000));
  }

  function configureIpc() {
    ipcMain.on('desktop:update-choice', (event, action) => {
      if (event.sender === splashWindow?.webContents && ['install', 'later'].includes(action)) {
        updateChoiceResolver?.(action);
      }
    });
    ipcMain.on('desktop:hotkeys', (event, payload) => {
      if (event.sender !== appView?.webContents) return;
      hotkeys.configure(payload, action => {
        if (action?.type === 'overlay-toggle') {
          overlay.toggleInteractive();
          return;
        }
        sendTo(appView, 'desktop:hotkey', action);
      });
    });
    ipcMain.on('desktop:overlay-config', (event, payload) => {
      if (event.sender !== appView?.webContents || !payload) return;
      overlay.configure(payload);
    });
    ipcMain.on('desktop:overlay-state', (event, payload) => {
      if (event.sender !== appView?.webContents || !payload) return;
      const nextInCall = Boolean(payload.inCall);
      if (nextInCall !== activeCall) {
        activeCall = nextInCall;
        syncBackgroundThrottling();
        if (!activeCall) closeActivityView();
      }
      overlay.updateState(payload);
    });
    ipcMain.on('desktop:activity-open', (event, payload) => {
      if (event.sender !== appView?.webContents) return;
      openActivityView(payload);
    });
    ipcMain.on('desktop:activity-bounds', (event, bounds) => {
      if (event.sender !== appView?.webContents) return;
      activityBounds = bounds || null;
      positionActivityView();
    });
    ipcMain.on('desktop:activity-reload', (event) => {
      if (event.sender !== appView?.webContents) return;
      if (activityView && !activityView.webContents.isDestroyed()) {
        activityView.webContents.reload();
      }
    });
    ipcMain.on('desktop:activity-close', (event) => {
      if (event.sender !== appView?.webContents) return;
      closeActivityView();
    });
    ipcMain.on('desktop:game-activity-config', (event, payload) => {
      if (event.sender !== appView?.webContents) return;
      gameActivity.configure(payload, activity => {
        sendTo(appView, 'desktop:game-activity', activity);
      });
    });
    ipcMain.on('desktop:overlay-action', (event, action) => {
      const ovWin = overlay.getWindow();
      if (!ovWin || ovWin.isDestroyed() || event.sender !== ovWin.webContents) return;
      const type = typeof action === 'string' ? action : action?.type;
      if (type === 'close') {
        overlay.setInteractive(false);
        return;
      }
      if (type === 'focus-main') {
        overlay.setInteractive(false);
        openMainWindow();
        return;
      }
      if (type === 'save-position' && action && typeof action === 'object') {
        overlay.setWidgetPos({ x: action.x, y: action.y });
        sendTo(appView, 'desktop:overlay-action', { type: 'save-position', x: action.x, y: action.y });
        return;
      }
      if (['toggle-mic', 'toggle-deafen', 'disconnect', 'toggle-pin'].includes(type)) {
        sendTo(appView, 'desktop:overlay-action', type);
        return;
      }
      if (type === 'set-user-volume' || type === 'set-user-mute') {
        sendTo(appView, 'desktop:overlay-action', action);
      }
    });
    ipcMain.on('desktop:open-popout', (event, payload) => {
      if (event.sender !== appView?.webContents && !findPopoutByAppContents(event.sender)) return;
      openPopoutWindow(payload);
    });
    ipcMain.on('desktop:title', (event, payload) => {
      if (!payload) return;
      if (event.sender === appView?.webContents) {
        sendTo(titleView, 'desktop:title', buildTitlePayload(payload, { popout: false }));
        return;
      }
      const popout = findPopoutByAppContents(event.sender);
      if (popout && !popout.win.isDestroyed()) {
        const titlePayload = buildTitlePayload(payload, { popout: true });
        popout.win.setTitle(titlePayload.title);
        sendTo(popout.titleView, 'desktop:title', titlePayload);
      }
    });
    ipcMain.on('desktop:theme', (event, payload) => {
      if (event.sender === appView?.webContents) {
        applyTheme(payload);
        overlay.updateTheme(payload);
      }
    });
    ipcMain.on('desktop:notification', (event, payload) => { if (event.sender === appView?.webContents) showNotification(payload); });
    ipcMain.on('desktop:control', (event, command) => {
      if (event.sender === titleView?.webContents && mainWindow) {
        const history = appView.webContents.navigationHistory;
        if (command === 'back' && history.canGoBack()) history.goBack();
        if (command === 'forward' && history.canGoForward()) history.goForward();
        if (command === 'reload') appView.webContents.reload();
        if (command === 'minimize') mainWindow.minimize();
        if (command === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
        if (command === 'close') mainWindow.close();
        updateNavigation();
        return;
      }
      const popout = findPopoutByTitleContents(event.sender);
      if (!popout || popout.win.isDestroyed()) return;
      if (command === 'reload' && !popout.appView.webContents.isDestroyed()) popout.appView.webContents.reload();
      if (command === 'minimize') popout.win.minimize();
      if (command === 'maximize') popout.win.isMaximized() ? popout.win.unmaximize() : popout.win.maximize();
      if (command === 'close') popout.win.close();
    });
    ipcMain.on('desktop:tooltip', (event, payload) => {
      const popout = findPopoutByTitleContents(event.sender);
      const hostWindow = event.sender === titleView?.webContents ? mainWindow : popout?.win;
      if (!hostWindow || hostWindow.isDestroyed()) return;
      const requestId = ++tooltipRequest;
      if (!payload?.text || !hostWindow.isVisible()) {
        tooltipWindow?.hide();
        clearTimeout(tooltipCleanupTimer);
        tooltipCleanupTimer = setTimeout(() => {
          if (tooltipWindow && !tooltipWindow.isDestroyed() && !tooltipWindow.isVisible()) {
            tooltipWindow.destroy();
            tooltipWindow = null;
          }
        }, 15000);
        return;
      }
      clearTimeout(tooltipCleanupTimer);
      if (!tooltipWindow || tooltipWindow.isDestroyed()) {
        tooltipWindow = new BrowserWindow({ width: 180, height: 34, frame: false, transparent: true,
          show: false, skipTaskbar: true, resizable: false, focusable: false, parent: mainWindow,
          webPreferences: { preload: paths.preload('tooltip-preload.cjs'),
            contextIsolation: true, nodeIntegration: false, sandbox: true } });
        tooltipWindow.setIgnoreMouseEvents(true);
        tooltipWindow.webContents.once('did-finish-load', () => tooltipWindow.webContents.send('desktop:theme', theme));
        void tooltipWindow.loadFile(paths.renderer('tooltip'));
      }
      const text = String(payload.text).slice(0, 80);
      const width = Math.min(230, Math.max(76, text.length * 8 + 24));
      const bounds = hostWindow.getBounds();
      const display = screen.getDisplayMatching(bounds).workArea;
      const centerX = bounds.x + Number(payload.x || 0);
      const x = Math.round(Math.max(display.x + 4, Math.min(centerX - width / 2, display.x + display.width - width - 4)));
      tooltipWindow.setBounds({ x, y: bounds.y + headerHeight + 4, width, height: 34 });
      const sendText = () => {
        if (requestId === tooltipRequest && tooltipWindow && !tooltipWindow.isDestroyed()) {
          tooltipWindow.webContents.send('desktop:tooltip-text', text);
          tooltipWindow.showInactive();
        }
      };
      if (tooltipWindow.webContents.isLoading()) tooltipWindow.webContents.once('did-finish-load', sendText);
      else sendText();
    });
    ipcMain.on('desktop:tray-action', (event, action) => {
      if (event.sender !== trayMenuWindow?.webContents) return;
      if (action === 'open') openMainWindow();
      if (action === 'quit') { quitting = true; app.quit(); }
    });
    ipcMain.on('desktop:notification-action', (event, action, id) => {
      if (event.sender !== notificationWindow?.webContents) return;
      const item = notifications.find(value => value.id === id);
      if (!item) return;
      removeNotification(id);
      if (action === 'open') {
        openMainWindow();
        if (item.route) sendTo(appView, 'desktop:navigate', item.route);
      }
    });
  }

  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    app.on('second-instance', openMainWindow);
    app.whenReady().then(() => {
      if (process.platform === 'win32') app.setAppUserModelId('ru.disalive.desktop');
      setupApplicationMenu();
      configurePermissions();
      configureIpc();
      if (app.isPackaged && process.platform === 'win32') void checkForUpdates(true);
      else startApplication();
      app.on('activate', openMainWindow);
    });
    app.on('before-quit', () => { quitting = true; closeAllPopoutWindows(); hotkeys.stop(); gameActivity.stop(); overlay.destroy(); });
  }
}

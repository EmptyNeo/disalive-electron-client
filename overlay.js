(function () {
  const root = document.getElementById('overlay-root');
  const backdrop = document.getElementById('overlay-backdrop');
  const hotkeyHint = document.getElementById('overlay-hotkey-hint');
  const micBtn = document.getElementById('ov-mic-btn');
  const micLabel = document.getElementById('ov-mic-label');
  const deafenBtn = document.getElementById('ov-deafen-btn');
  const deafenLabel = document.getElementById('ov-deafen-label');
  const disconnectBtn = document.getElementById('ov-disconnect-btn');
  const pinBtn = document.getElementById('ov-pin-btn');
  const pinLabel = document.getElementById('ov-pin-label');
  const openMainBtn = document.getElementById('ov-open-main-btn');
  const closeBtn = document.getElementById('ov-close-btn');
  const liveDot = document.getElementById('ov-live-dot');
  const channelName = document.getElementById('ov-channel-name');
  const participantsEl = document.getElementById('ov-participants');

  function send(action) {
    window.disaliveOverlay?.sendAction(action);
  }

  backdrop.addEventListener('click', () => send('close'));
  closeBtn.addEventListener('click', () => send('close'));
  openMainBtn.addEventListener('click', () => send('focus-main'));
  micBtn.addEventListener('click', () => send('toggle-mic'));
  deafenBtn.addEventListener('click', () => send('toggle-deafen'));
  disconnectBtn.addEventListener('click', () => send('disconnect'));
  pinBtn.addEventListener('click', () => send('toggle-pin'));

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      send('close');
    }
  });

  function renderState(data) {
    if (!data) return;
    const isInteractive = Boolean(data.interactive);
    root.classList.toggle('interactive', isInteractive);
    root.classList.toggle('passive', !isInteractive);

    const keys = Array.isArray(data.hotkeyLabels) && data.hotkeyLabels.length
      ? data.hotkeyLabels.join(' / ')
      : 'Esc';
    hotkeyHint.textContent = `Скрыть оверлей: ${keys} или Esc`;

    const inCall = Boolean(data.inCall);
    disconnectBtn.hidden = !inCall;
    micBtn.classList.toggle('muted-state', Boolean(data.micMuted));
    micLabel.textContent = data.micMuted ? 'Микрофон выкл.' : 'Микрофон вкл.';
    deafenBtn.classList.toggle('muted-state', Boolean(data.deafened));
    deafenLabel.textContent = data.deafened ? 'Звук выкл.' : 'Звук вкл.';

    pinBtn.classList.toggle('active', Boolean(data.pinned));
    pinLabel.textContent = data.pinned ? 'HUD закреплён' : 'Закрепить HUD';

    liveDot.classList.toggle('active', inCall);
    channelName.textContent = inCall
      ? (data.channelName || 'Голосовой звонок')
      : 'Нет активного звонка';

    participantsEl.replaceChildren();
    const list = Array.isArray(data.participants) ? data.participants : [];
    if (!inCall) {
      const note = document.createElement('div');
      note.className = 'ov-empty-note';
      note.textContent = 'Подключитесь к голосовому каналу или звонку, чтобы видеть участников поверх игры.';
      participantsEl.append(note);
      return;
    }

    for (const p of list) {
      const row = document.createElement('div');
      row.className = 'ov-participant' + (p.speaking ? ' speaking' : '');

      const av = document.createElement('div');
      av.className = 'ov-avatar-wrap';
      if (p.avatar) {
        const img = document.createElement('img');
        img.src = p.avatar;
        img.alt = '';
        av.append(img);
      } else {
        av.textContent = (p.name || '?').trim().charAt(0).toUpperCase() || '?';
      }

      const name = document.createElement('span');
      name.className = 'ov-participant-name';
      name.textContent = p.name || 'Участник';

      row.append(av, name);
      if (p.muted) {
        const badge = document.createElement('span');
        badge.className = 'ov-muted-badge';
        badge.textContent = '🔇';
        row.append(badge);
      }
      participantsEl.append(row);
    }
  }

  function applyTheme(t) {
    if (!t || typeof t !== 'object') return;
    const s = document.documentElement.style;
    if (t.background) s.setProperty('--ov-bg', t.background);
    if (t.foreground) s.setProperty('--ov-fg', t.foreground);
    if (t.muted) s.setProperty('--ov-muted', t.muted);
    if (t.border) s.setProperty('--ov-border', t.border);
    if (t.accent) s.setProperty('--ov-accent', t.accent);
    if (t.danger) s.setProperty('--ov-danger', t.danger);
  }

  window.disaliveOverlay?.onState(renderState);
  window.disaliveOverlay?.onTheme(applyTheme);
})();

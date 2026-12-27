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
  const widget = document.getElementById('overlay-voice-widget');
  const dragHandle = document.getElementById('ov-widget-drag-handle');
  const liveDot = document.getElementById('ov-live-dot');
  const channelName = document.getElementById('ov-channel-name');
  const participantsEl = document.getElementById('ov-participants');

  const ctxMenu = document.getElementById('ov-user-context-menu');
  const ctxName = document.getElementById('ov-ctx-user-name');
  const ctxVolumeSlider = document.getElementById('ov-ctx-volume-slider');
  const ctxVolumePct = document.getElementById('ov-ctx-volume-pct');
  const ctxMuteToggle = document.getElementById('ov-ctx-mute-toggle');

  let isInteractive = false;
  let currentParticipants = [];
  let ctxTargetUserId = null;
  let dragging = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let hasCustomPos = false;

  function send(action) {
    window.disaliveOverlay?.sendAction(action);
  }

  function clampWidgetPos(x, y) {
    const pad = 8;
    const w = widget.offsetWidth || 240;
    const h = widget.offsetHeight || 120;
    const maxX = Math.max(pad, window.innerWidth - w - pad);
    const maxY = Math.max(pad, window.innerHeight - h - pad);
    return {
      x: Math.round(Math.max(pad, Math.min(x, maxX))),
      y: Math.round(Math.max(pad, Math.min(y, maxY)))
    };
  }

  function applyWidgetPos(pos) {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
    const clamped = clampWidgetPos(pos.x, pos.y);
    widget.style.left = `${clamped.x}px`;
    widget.style.top = `${clamped.y}px`;
    hasCustomPos = true;
  }

  // Dragging voice widget in interactive mode
  dragHandle.addEventListener('pointerdown', (e) => {
    if (!isInteractive || e.button !== 0) return;
    e.preventDefault();
    closeContextMenu();
    const rect = widget.getBoundingClientRect();
    dragging = true;
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    widget.classList.add('dragging');
    dragHandle.setPointerCapture(e.pointerId);
  });

  dragHandle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const pos = clampWidgetPos(e.clientX - dragOffsetX, e.clientY - dragOffsetY);
    widget.style.left = `${pos.x}px`;
    widget.style.top = `${pos.y}px`;
    hasCustomPos = true;
  });

  const finishDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    widget.classList.remove('dragging');
    try { dragHandle.releasePointerCapture(e.pointerId); } catch (_) {}
    const rect = widget.getBoundingClientRect();
    const pos = clampWidgetPos(rect.left, rect.top);
    widget.style.left = `${pos.x}px`;
    widget.style.top = `${pos.y}px`;
    send({ type: 'save-position', x: pos.x, y: pos.y });
  };
  dragHandle.addEventListener('pointerup', finishDrag);
  dragHandle.addEventListener('pointercancel', finishDrag);

  // Participant right-click context menu
  function closeContextMenu() {
    ctxTargetUserId = null;
    ctxMenu.hidden = true;
  }

  function updateSliderFill(vol) {
    const pct = Math.max(0, Math.min(100, (vol / 2) * 100));
    ctxVolumeSlider.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
  }

  function openContextMenu(participant, clientX, clientY) {
    if (!isInteractive || !participant || participant.isLocal) return;
    ctxTargetUserId = participant.id;
    ctxName.textContent = participant.name || 'Участник';
    const vol = Number.isFinite(Number(participant.volume)) ? Number(participant.volume) : 1;
    ctxVolumeSlider.value = String(vol);
    updateSliderFill(vol);
    ctxVolumePct.textContent = `${Math.round(vol * 100)}%`;
    ctxMuteToggle.checked = Boolean(participant.localMuted);
    ctxMenu.hidden = false;

    const menuW = ctxMenu.offsetWidth || 236;
    const menuH = ctxMenu.offsetHeight || 150;
    const left = Math.max(8, Math.min(clientX, window.innerWidth - menuW - 8));
    const top = Math.max(8, Math.min(clientY, window.innerHeight - menuH - 8));
    ctxMenu.style.left = `${left}px`;
    ctxMenu.style.top = `${top}px`;
  }

  ctxMenu.addEventListener('click', (e) => e.stopPropagation());
  ctxMenu.addEventListener('contextmenu', (e) => e.preventDefault());

  ctxVolumeSlider.addEventListener('input', () => {
    if (!ctxTargetUserId) return;
    const volume = parseFloat(ctxVolumeSlider.value);
    updateSliderFill(volume);
    ctxVolumePct.textContent = `${Math.round(volume * 100)}%`;
    send({ type: 'set-user-volume', userId: ctxTargetUserId, volume });
  });

  ctxMuteToggle.addEventListener('change', () => {
    if (!ctxTargetUserId) return;
    send({ type: 'set-user-mute', userId: ctxTargetUserId, muted: ctxMuteToggle.checked });
  });

  backdrop.addEventListener('click', () => {
    if (!ctxMenu.hidden) {
      closeContextMenu();
      return;
    }
    send('close');
  });
  widget.addEventListener('click', () => {
    if (!ctxMenu.hidden) closeContextMenu();
  });
  closeBtn.addEventListener('click', () => {
    closeContextMenu();
    send('close');
  });
  openMainBtn.addEventListener('click', () => {
    closeContextMenu();
    send('focus-main');
  });
  micBtn.addEventListener('click', () => send('toggle-mic'));
  deafenBtn.addEventListener('click', () => send('toggle-deafen'));
  disconnectBtn.addEventListener('click', () => send('disconnect'));
  pinBtn.addEventListener('click', () => send('toggle-pin'));

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!ctxMenu.hidden) {
        closeContextMenu();
        return;
      }
      send('close');
    }
  });

  function renderState(data) {
    if (!data) return;
    isInteractive = Boolean(data.interactive);
    root.classList.toggle('interactive', isInteractive);
    root.classList.toggle('passive', !isInteractive);
    if (!isInteractive) closeContextMenu();

    if (!dragging && data.widgetPos) {
      applyWidgetPos(data.widgetPos);
    } else if (!dragging && !hasCustomPos) {
      widget.style.left = '20px';
      widget.style.top = isInteractive ? '84px' : '20px';
    }

    const keys = Array.isArray(data.hotkeyLabels) && data.hotkeyLabels.length
      ? data.hotkeyLabels.join(' / ')
      : 'Esc';
    hotkeyHint.textContent = `Скрыть оверлей: ${keys} или Esc · ПКМ по участнику для громкости`;

    const inCall = Boolean(data.inCall);
    disconnectBtn.hidden = !inCall;
    micBtn.classList.toggle('muted-state', Boolean(data.micMuted));
    micLabel.textContent = data.micMuted ? 'Микрофон выкл.' : 'Микрофон вкл.';
    deafenBtn.classList.toggle('muted-state', Boolean(data.deafened));
    deafenLabel.textContent = data.deafened ? 'Звук выкл.' : 'Звук вкл.';

    pinBtn.classList.toggle('active', Boolean(data.pinned));
    pinLabel.textContent = data.pinned ? 'HUD закреплён' : 'Закрепить HUD';

    liveDot.classList.toggle('active', inCall);
    if (!inCall) {
      channelName.textContent = 'Нет активного звонка';
    } else if (Array.isArray(data.channelNameParts) && data.channelNameParts.length > 0) {
      const frag = document.createDocumentFragment();
      for (const part of data.channelNameParts) {
        if (part.type === 'emoji' && part.src) {
          const img = document.createElement('img');
          img.className = 'ov-channel-emoji';
          img.src = part.src;
          img.alt = part.name || '';
          frag.append(img);
        } else if (part.type === 'text' && part.value) {
          frag.append(document.createTextNode(part.value));
        }
      }
      channelName.replaceChildren(frag);
    } else {
      channelName.textContent = data.channelName || 'Голосовой звонок';
    }

    currentParticipants = Array.isArray(data.participants) ? data.participants : [];
    participantsEl.replaceChildren();
    if (!inCall) {
      const note = document.createElement('div');
      note.className = 'ov-empty-note';
      note.textContent = 'Подключитесь к голосовому каналу или звонку, чтобы видеть участников поверх игры.';
      participantsEl.append(note);
      return;
    }

    for (const p of currentParticipants) {
      const row = document.createElement('div');
      row.className = 'ov-participant' + (p.speaking ? ' speaking' : '') + (!p.isLocal ? ' is-remote' : '');

      if (!p.isLocal) {
        row.addEventListener('contextmenu', (e) => {
          if (!isInteractive) return;
          e.preventDefault();
          e.stopPropagation();
          openContextMenu(p, e.clientX, e.clientY);
        });
      }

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

      const icons = document.createElement('span');
      icons.className = 'ov-status-icons';
      if (p.muted) {
        const micImg = document.createElement('img');
        micImg.className = 'ov-status-icon mic-off';
        micImg.src = '../../../assets/MicrophoneOff.svg';
        micImg.alt = 'Микрофон выключен';
        icons.append(micImg);
      }
      if (p.deafened || p.localMuted) {
        const headImg = document.createElement('img');
        headImg.className = 'ov-status-icon';
        headImg.src = '../../../assets/HeadsetOff.svg';
        headImg.alt = p.localMuted ? 'Звук участника выключен вами' : 'Звук выключен';
        icons.append(headImg);
      }
      if (icons.childNodes.length) {
        row.append(icons);
      }

      participantsEl.append(row);
    }

    // Keep open context menu in sync if participant state updated
    if (!ctxMenu.hidden && ctxTargetUserId) {
      const target = currentParticipants.find(item => item.id === ctxTargetUserId);
      if (!target) {
        closeContextMenu();
      } else {
        ctxMuteToggle.checked = Boolean(target.localMuted);
      }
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

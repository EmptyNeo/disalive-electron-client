const resourceBase = 'https://disalive.ru/resources/';
const bundledLogo = new URL('../../../assets/LogoEmpty.svg?v=3', window.location.href).href;
const iconFiles = {
  app: bundledLogo,
  server: bundledLogo,
  chat: bundledLogo,
  friends: resourceBase + 'Friends.svg',
  discover: resourceBase + 'Discover.svg',
  profile: bundledLogo
};

document.querySelectorAll('[data-action]').forEach(button => {
  button.addEventListener('click', () => {
    window.desktopTitlebar.control(button.dataset.action);
  });
});

window.desktopTitlebar.onTitle(({ title, titleParts, type, icon: serverIcon, popout }) => {
  if (typeof popout === 'boolean') {
    document.documentElement.classList.toggle('is-popout', popout);
    const closeBtn = document.querySelector('.window-controls .close');
    if (closeBtn) closeBtn.setAttribute('aria-label', popout ? 'Закрыть окно' : 'Скрыть в трее');
  }
  const titleEl = document.getElementById('title');
  if (Array.isArray(titleParts) && titleParts.length > 0) {
    const frag = document.createDocumentFragment();
    for (const part of titleParts) {
      if (part.type === 'emoji' && part.src) {
        const img = document.createElement('img');
        img.className = 'title-emoji';
        img.src = part.src;
        img.alt = part.name || '';
        frag.append(img);
      } else if (part.type === 'text' && part.value) {
        frag.append(document.createTextNode(part.value));
      }
    }
    titleEl.replaceChildren(frag);
  } else {
    titleEl.textContent = title || 'Disalive';
  }
  const holder = document.getElementById('icon');
  const image = document.createElement('img');
  image.alt = '';
  image.src = type === 'server' && serverIcon ? serverIcon : (iconFiles[type] || iconFiles.app);
  image.onerror = () => {
    image.onerror = null;
    image.src = iconFiles.app;
  };
  image.classList.toggle('server-icon', type === 'server' && !!serverIcon);
  holder.replaceChildren(image);
});
window.desktopTitlebar.onNavigation(({ back, forward }) => {
  document.getElementById('back').disabled = !back;
  document.getElementById('forward').disabled = !forward;
});
window.desktopTitlebar.onMaximized(value => {
  const button = document.getElementById('maximize');
  button.querySelector('.maximize-icon').hidden = value;
  button.querySelector('.restore-icon').hidden = !value;
});
window.desktopTitlebar.onTheme(theme => {
  for (const [key, value] of Object.entries(theme)) {
    if (typeof value === 'string') document.documentElement.style.setProperty(`--${key}`, value);
  }
  document.documentElement.classList.toggle('snow-effects-enabled', Boolean(theme.snowEnabled));
  document.documentElement.classList.toggle('snow-light', Boolean(theme.isLight));
});

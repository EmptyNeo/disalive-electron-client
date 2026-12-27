const status = document.getElementById('status');
const progressWrap = document.getElementById('progress-wrap');
const progress = document.getElementById('progress');
const changelogBox = document.getElementById('changelog');
const changelogList = document.getElementById('changelog-list');
const choices = document.getElementById('choices');

function renderChangelog(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean);

  changelogList.replaceChildren();
  if (lines.length === 0) {
    changelogBox.hidden = true;
    return;
  }

  for (const line of lines) {
    const li = document.createElement('li');
    li.textContent = line;
    changelogList.appendChild(li);
  }
  changelogBox.hidden = false;
}

window.updateSplash.onState(state => {
  status.textContent = state.text || '';
  progress.style.width = `${Math.max(0, Math.min(100, Number(state.progress) || 0))}%`;
  const showChoices = Boolean(state.choices);
  choices.hidden = !showChoices;
  if (showChoices && state.changelog) {
    renderChangelog(state.changelog);
    progressWrap.hidden = true;
  } else {
    changelogBox.hidden = true;
    progressWrap.hidden = false;
  }
});

document.getElementById('install').addEventListener('click', () => {
  choices.hidden = true;
  changelogBox.hidden = true;
  progressWrap.hidden = false;
  window.updateSplash.choose('install');
});

document.getElementById('later').addEventListener('click', () => {
  choices.hidden = true;
  window.updateSplash.choose('later');
});

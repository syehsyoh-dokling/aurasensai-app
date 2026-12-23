import './style.css';
import { Engine, MODES } from './engine.js';
import { Detector } from './detector.js';
import { ALERTS, DEFAULT_ENABLED } from './sounds.js';

const $ = (id) => document.getElementById(id);
const base = import.meta.env.BASE_URL;

const SOURCES = [
  {
    id: 'mic',
    name: 'My microphone',
    icon: '🎙️',
    note: 'Put on earphones first, then start. Without earphones the speaker feeds back into the microphone.',
  },
  {
    id: 'cafe',
    name: 'Demo: café',
    icon: '☕',
    clip: 'demo/cafe.wav',
    note: 'A friend talking across a busy café. Switch between Original and AURASENSAI to compare.',
  },
  {
    id: 'street',
    name: 'Demo: street',
    icon: '🚦',
    clip: 'demo/street.wav',
    note: 'Directions given over traffic. A car horn sounds at 4 s and a siren passes from 9 s: watch the alerts.',
  },
  {
    id: 'home',
    name: 'Demo: home',
    icon: '🏠',
    clip: 'demo/home.wav',
    note: 'Fan and television in the background. The phone rings at 5 s and a smoke alarm starts at 10 s.',
  },
];

// ---- saved preferences -------------------------------------------------------------

const STORAGE_KEY = 'aurasensai.settings.v1';
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
  } catch {
    return {};
  }
})();
const prefs = {
  source: 'cafe',
  mode: 'conversation',
  clarity: 0.4,
  volume: 0.8,
  letThrough: true,
  alerts: DEFAULT_ENABLED,
  ...saved,
};
if (!MODES[prefs.mode]) prefs.mode = 'conversation';
if (!SOURCES.some((s) => s.id === prefs.source)) prefs.source = 'cafe';
const savePrefs = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));

const engine = new Engine();
const detector = new Detector();
engine.update({ mode: prefs.mode, clarity: prefs.clarity, volume: prefs.volume, letThrough: prefs.letThrough });
detector.setEnabled(prefs.alerts);
let detectorLoading = null;

// ---- source and power --------------------------------------------------------------

function renderSources() {
  $('sources').replaceChildren(
    ...SOURCES.map((source) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice';
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(source.id === prefs.source));
      button.innerHTML = `<span aria-hidden="true">${source.icon}</span>${source.name}`;
      button.addEventListener('click', () => selectSource(source.id));
      return button;
    }),
  );
  $('sourceNote').textContent = SOURCES.find((s) => s.id === prefs.source).note;
}

async function selectSource(id) {
  prefs.source = id;
  savePrefs();
  renderSources();
  if (engine.running) await start();
}

function showError(message) {
  $('error').textContent = message;
  $('error').hidden = !message;
}

async function start() {
  showError('');
  const source = SOURCES.find((s) => s.id === prefs.source);
  $('power').disabled = true;
  try {
    detector.reset();
    engine.setAlertActive(false);
    history.length = 0;
    if (source.clip) await engine.startClip(base + source.clip);
    else await engine.startMicrophone();
    loadDetector();
  } catch (error) {
    const denied = error.name === 'NotAllowedError' || error.name === 'NotFoundError';
    showError(
      denied
        ? 'No microphone available, or permission was refused. Allow microphone access, or try one of the demo scenes.'
        : `Could not start: ${error.message}`,
    );
    await engine.stop();
  } finally {
    $('power').disabled = false;
  }
}

function loadDetector() {
  if (detectorLoading) return;
  $('detectorStatus').textContent = 'Loading…';
  detectorLoading = detector.load().then(
    () => {
      $('detectorStatus').textContent = 'Listening for alerts';
      $('detectorStatus').classList.add('on');
    },
    (error) => {
      console.error(error);
      $('detectorStatus').textContent = 'Unavailable';
      detectorLoading = null;
    },
  );
}

$('power').addEventListener('click', () => (engine.running ? engine.stop() : start()));

engine.addEventListener('state', () => {
  $('power').textContent = engine.running ? 'Stop' : 'Start listening';
  $('power').classList.toggle('on', engine.running);
  document.body.classList.toggle('running', engine.running);
  if (!engine.running) {
    $('speaking').textContent = 'No voice';
    $('speaking').classList.remove('on');
    if (detector.classifier) $('detectorStatus').textContent = 'Paused';
  } else if (detector.classifier) {
    $('detectorStatus').textContent = 'Listening for alerts';
  }
});
engine.addEventListener('error', (event) => showError(event.detail));

// ---- mix controls ------------------------------------------------------------------

function renderCompare() {
  for (const button of $('compare').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String((button.dataset.enhanced === 'true') === engine.settings.enhanced));
  }
  document.body.classList.toggle('bypassed', !engine.settings.enhanced);
}
$('compare').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  engine.update({ enhanced: button.dataset.enhanced === 'true' });
  renderCompare();
});

function renderModes() {
  $('modes').replaceChildren(
    ...Object.entries(MODES).map(([id, mode]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice';
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(id === prefs.mode));
      button.textContent = mode.name;
      button.addEventListener('click', () => {
        prefs.mode = id;
        savePrefs();
        engine.update({ mode: id });
        renderModes();
      });
      return button;
    }),
  );
  $('modeHint').textContent = MODES[prefs.mode].hint;
  renderSliders();
}

function renderSliders() {
  const s = engine.settings;
  $('ambient').value = s.ambientDb;
  $('ambientOut').textContent = s.ambientDb === 0 ? 'unchanged' : `${s.ambientDb} dB`;
  $('clarity').value = Math.round(s.clarity * 100);
  $('clarityOut').textContent = `${Math.round(s.clarity * 100)}%`;
  $('volume').value = Math.round(s.volume * 100);
  $('volumeOut').textContent = `${Math.round(s.volume * 100)}%`;
  $('letThrough').checked = s.letThrough;
}

$('ambient').addEventListener('input', (event) => {
  engine.update({ ambientDb: Number(event.target.value) });
  renderSliders();
});
$('clarity').addEventListener('input', (event) => {
  prefs.clarity = Number(event.target.value) / 100;
  savePrefs();
  engine.update({ clarity: prefs.clarity });
  renderSliders();
});
$('volume').addEventListener('input', (event) => {
  prefs.volume = Number(event.target.value) / 100;
  savePrefs();
  engine.update({ volume: prefs.volume });
  renderSliders();
});
$('letThrough').addEventListener('change', (event) => {
  prefs.letThrough = event.target.checked;
  savePrefs();
  engine.update({ letThrough: prefs.letThrough });
});

// ---- sounds that matter ------------------------------------------------------------

function renderAlertList() {
  $('alertList').replaceChildren(
    ...ALERTS.map((alert) => {
      const label = document.createElement('label');
      label.className = 'alert-toggle';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = prefs.alerts.includes(alert.id);
      input.addEventListener('change', () => {
        prefs.alerts = input.checked ? [...prefs.alerts, alert.id] : prefs.alerts.filter((id) => id !== alert.id);
        savePrefs();
        detector.setEnabled(prefs.alerts);
      });
      const text = document.createElement('span');
      text.innerHTML = `<span aria-hidden="true">${alert.icon}</span> ${alert.name}`;
      label.append(input, text);
      return label;
    }),
  );
}

let bannerTimer = 0;
function showBanner(alert) {
  const banner = $('banner');
  banner.innerHTML = `<span class="banner-icon" aria-hidden="true">${alert.icon}</span><span><b>${alert.name}</b><small>heard just now</small></span>`;
  banner.classList.toggle('urgent', alert.urgent);
  banner.hidden = false;
  // Restart the entrance animation when one alert follows another.
  banner.style.animation = 'none';
  void banner.offsetWidth;
  banner.style.animation = '';
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => (banner.hidden = true), 5000);
  navigator.vibrate?.(alert.urgent ? [300, 120, 300, 120, 300] : [200, 100, 200]);
}
$('banner').addEventListener('click', () => ($('banner').hidden = true));

function addLogEntry(alert, score) {
  const log = $('log');
  if (log.querySelector('.muted')) log.replaceChildren();
  const item = document.createElement('li');
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  item.innerHTML = `<span aria-hidden="true">${alert.icon}</span><b>${alert.name}</b><span class="muted">${Math.round(score * 100)}% sure · ${time}</span>`;
  log.prepend(item);
  while (log.children.length > 30) log.lastChild.remove();
}
$('clearLog').addEventListener('click', () => {
  $('log').innerHTML = '<li class="muted">No alerts yet</li>';
});

detector.addEventListener('alert', (event) => {
  const { alert, score } = event.detail;
  showBanner(alert);
  addLogEntry(alert, score);
  history.push({ marker: alert.icon });
});
detector.addEventListener('labels', (event) => {
  engine.setAlertActive(detector.anyActive);
  const chips = event.detail.top.map(([name, score]) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = `${name} ${Math.round(score * 100)}%`;
    return chip;
  });
  $('labels').replaceChildren(...(chips.length ? chips : [Object.assign(document.createElement('span'), { className: 'muted', textContent: 'Quiet' })]));
});
engine.addEventListener('tap', (event) => detector.push(event.detail));

// ---- live scope --------------------------------------------------------------------

const history = [];
const HISTORY_LENGTH = 300; // 12 s at one reading every 40 ms

engine.addEventListener('meter', (event) => {
  history.push(event.detail);
  while (history.length > HISTORY_LENGTH) history.shift();
  const speaking = event.detail.speaking;
  $('speaking').textContent = speaking ? 'Voice detected' : 'No voice';
  $('speaking').classList.toggle('on', speaking);
});

const level = (rms) => Math.min(1, Math.max(0, (20 * Math.log10(rms + 1e-6) + 60) / 54));

function drawScope() {
  const canvas = $('scope');
  const g = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  g.clearRect(0, 0, w, h);
  const step = w / HISTORY_LENGTH;
  const x0 = w - history.length * step;

  const area = (key, colour) => {
    g.beginPath();
    g.moveTo(x0, h);
    history.forEach((point, i) => {
      if (!point.marker) g.lineTo(x0 + i * step, h - level(point[key]) * (h - 24));
    });
    g.lineTo(w, h);
    g.closePath();
    g.fillStyle = colour;
    g.fill();
  };
  area('ambient', 'rgba(148, 163, 184, 0.55)');
  area('voice', 'rgba(45, 212, 191, 0.8)');

  g.beginPath();
  g.setLineDash([6, 6]);
  let started = false;
  history.forEach((point, i) => {
    if (point.marker) return;
    const y = h - level(point.raw) * (h - 24);
    if (started) g.lineTo(x0 + i * step, y);
    else g.moveTo(x0 + i * step, y);
    started = true;
  });
  g.strokeStyle = 'rgba(226, 232, 240, 0.7)';
  g.lineWidth = 2;
  g.stroke();
  g.setLineDash([]);

  g.font = '22px system-ui, "Segoe UI Emoji", sans-serif';
  g.textAlign = 'center';
  history.forEach((point, i) => {
    if (!point.marker) return;
    const x = x0 + i * step;
    g.fillStyle = 'rgba(251, 191, 36, 0.9)';
    g.fillRect(x - 1, 26, 2, h - 26);
    g.fillText(point.marker, Math.min(w - 14, Math.max(14, x)), 20);
  });
  requestAnimationFrame(drawScope);
}

// ---- go ----------------------------------------------------------------------------

renderSources();
renderCompare();
renderModes();
renderAlertList();
requestAnimationFrame(drawScope);

// Lets the test tools and curious developers poke at the running app.
window.aurasensai = { engine, detector, history };

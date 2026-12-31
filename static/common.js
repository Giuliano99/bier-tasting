const $ = (selector) => document.querySelector(selector);
const app = $('#app');

const esc = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function api(path, { body, headers = {} } = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 8000);
  try {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
      signal: abort.signal,
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  } catch (err) {
    if (!err.status) err.message = 'Keine Verbindung zum Server. Neuer Versuch läuft …';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function setStatus(message) {
  $('#status').hidden = !message;
  $('#status').textContent = message || '';
}

// Bierglas mit Nummer; level 0 bis 1 ist der Füllstand
function glass(number, level = 1) {
  const top = 50 - 40 * level;
  const inset = (y) => 5 + (y - 4) * 0.08;
  const beer = level
    ? `<path class="beer" d="M${inset(top)} ${top}H${40 - inset(top)}L${40 - inset(50)} 50H${inset(50)}Z"/>
       <path class="foam" d="M${inset(top)} ${top}q5-6 10-2q5-5 10 0q5-4 ${20 - 2 * inset(top)} 2v4H${inset(top)}Z"/>` : '';
  return `<svg class="glass" viewBox="0 0 40 54" aria-hidden="true">${beer}
    <path class="rim" d="M4 3L8 51H32L36 3"/>
    <text x="20" y="37" class="${level > 0.4 ? 'on-beer' : ''}">${number}</text></svg>`;
}

// Neu zeichnen, ohne den Tastaturfokus zu verlieren
function draw(html) {
  const focused = document.activeElement && document.activeElement.id;
  app.innerHTML = html;
  const again = focused && document.getElementById(focused);
  if (again) again.focus({ preventScroll: true });
}

const isTyping = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);

// Nach einem Update lädt sich eine offene Seite neu, höchstens einmal je Version
function reloadIfOutdated(version) {
  if (version === document.documentElement.dataset.version || isTyping()) return;
  if (sessionStorage.getItem('reloaded') === version) return;
  sessionStorage.setItem('reloaded', version);
  location.reload();
}

// --- Timer ---
// Der Server schickt die Restzeit, gezählt wird lokal. So stören falsch gehende Handy-Uhren nicht.

let clock = { remaining: 0, at: 0 };

function takeTimer(timer) {
  clock = { remaining: timer.remaining, at: Date.now() };
  delete timer.remaining; // sonst gälte jeder Abgleich als Änderung und würde neu zeichnen
}

const timeLeft = (timer) => Math.max(0, clock.remaining - (timer.running ? (Date.now() - clock.at) / 1000 : 0));

const timerView = () => `<section class="timer" id="timer" role="timer">
  <div class="line"><strong></strong><span></span></div><div class="bar"><i></i></div></section>`;

function tick() {
  const box = $('#timer');
  if (!box || !state) return;
  const { timer, beers } = state;
  const left = timeLeft(timer);
  const seconds = Math.ceil(left);
  let label = `Glas ${timer.glass}`;
  if (!timer.glass) label = 'Gleich geht es los mit Glas 1';
  else if (!left) label = timer.glass < beers.length ? `Zeit für Glas ${timer.glass} ist um` : 'Die Zeit für alle Gläser ist um';
  else if (!timer.running) label += ' · Pause';
  box.querySelector('strong').textContent = label;
  box.querySelector('span').textContent = timer.glass
    ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
  box.querySelector('i').style.width = `${timer.glass ? (left / timer.total) * 100 : 100}%`;
  box.classList.toggle('low', timer.glass > 0 && left <= Math.min(60, timer.total / 4));
}
setInterval(tick, 250);

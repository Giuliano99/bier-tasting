const tv = location.pathname === '/tv'; // reine Anzeige, zählt nicht als Mitspieler
let invite = null;      // Link und QR-Code, nur für die TV-Anzeige
let token = tv ? '' : localStorage.getItem('token') || '';
let state = null;
let me = null;          // eigene Eingaben; lokal führend, solange ungespeichert
let tab = 'guess';
let current = 1;        // gerade gezeigtes Glas
let edits = 0;          // zählt lokale Änderungen
let saved = 0;          // bis zu welcher Änderung gespeichert ist
let busy = false;
let drawn = '';

const beerName = (id) => (state.beers.find((b) => b.id === id) || {}).name;
const glasses = () => state.beers.map((_, i) => i + 1);

// --- Abgleich mit dem Server ---

async function sync() {
  if (busy) return;
  busy = true;
  try {
    if (saved < edits) {
      const upTo = edits;
      try {
        await api('/api/me', { body: me, headers: { 'X-Token': token } });
      } catch (err) {
        // Phase vorbei oder abgemeldet: Serverstand übernehmen
        if (!err.status) throw err;
      }
      saved = upTo;
    }
    if (tv && !invite) invite = await api('/api/invite');
    const next = await api('/api/state', { headers: { 'X-Token': token } });
    takeTimer(next.timer);
    // Neues Glas gestartet: alle springen dorthin
    const glassStarted = next.timer.glass > 0 && (!state || state.timer.glass !== next.timer.glass);
    if (glassStarted) {
      current = next.timer.glass;
      tab = 'guess';
    }
    const phaseChanged = !state || glassStarted || state.phase !== next.phase || !state.me !== !next.me
      || (next.reveal && JSON.stringify(next.reveal) !== JSON.stringify(state.reveal));
    const newBeer = state && next.reveal
      && next.reveal.beers.length > (state.reveal ? state.reveal.beers.length : 0);
    state = next;
    if (saved === edits) reloadIfOutdated(next.version);
    if (saved === edits) me = next.me; // sonst gingen neuere Eingaben verloren
    if (state.beers.length && current > state.beers.length) current = 1;
    setStatus('');
    const signature = JSON.stringify([state, me]);
    if (phaseChanged || (signature !== drawn && !isTyping())) {
      if (phaseChanged) scrollTo(0, 0);
      render();
      if (newBeer) animateBoard();
    }
  } catch (err) {
    setStatus(err.message);
    if (!state) draw('<div class="center"><p>Verbinde …</p></div>');
  } finally {
    busy = false;
  }
  if (saved < edits && $('#status').hidden) sync();
}

function changed(redraw = true) {
  edits += 1;
  if (redraw) render();
  sync();
}

// --- Ansichten ---

function render() {
  drawn = JSON.stringify([state, me]);
  app.dataset.view = state.phase;
  if (state.phase === 'revealed') draw(resultsView());
  else if (state.phase === 'revealing') draw(revealView());
  else if (tv) draw(state.phase === 'setup' ? tvLobbyView() : tvTastingView());
  else if (!me) draw(joinView());
  else if (state.phase === 'setup') draw(lobbyView());
  else draw(tab === 'guess' ? guessView() : rankView());
  tick();
}

const joinView = () => `
  <form class="center" data-form="join">
    ${glass('?', 0.9)}
    <h1>Bier-Tasting</h1>
    <p>Welches Bier ist in welchem Glas, und welches schmeckt dir am besten?</p>
    <label for="name">Dein Name</label>
    <input id="name" maxlength="24" autocomplete="given-name" required>
    <p class="error" id="error" role="alert"></p>
    <button class="primary">Mitspielen</button>
  </form>`;

const lobbyView = () => `
  <div class="center">
    ${glass('', 0.5)}
    <h1>Hallo ${esc(me.name)}!</h1>
    <p>Gleich geht es los. Sobald die Spielleitung startet, siehst du hier das erste Glas.</p>
    <p class="chips">${state.players.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</p>
  </div>`;

const inviteView = () => `
  <section class="card invite">
    <div class="qr" role="img" aria-label="QR-Code zum Mitspielen">${invite.qr}</div>
    <div><h2>Mitspielen</h2><p>${esc(invite.url)}</p>
      <p class="chips">${state.players.map((n) => `<span class="chip">${esc(n)}</span>`).join('')}</p></div>
  </section>`;

const tvLobbyView = () => `
  <header><h1>Bier-Tasting</h1><p class="muted">Code scannen, Namen eingeben, gleich geht es los.</p></header>
  ${inviteView()}`;

const tvTastingView = () => `
  <section class="card now">${glass(state.timer.glass || '?')}${timerView()}</section>
  <div class="side">
    <section class="card"><h2>Diese Biere sind dabei</h2>
      <ul class="results">${state.beers.map((b) => `<li><strong>${esc(b.name)}</strong></li>`).join('')}</ul></section>
    ${inviteView()}
  </div>`;

function header() {
  const n = state.beers.length;
  const guessed = Object.keys(me.guesses).length;
  const done = guessed === n && me.ranking.length === n;
  return `${timerView()}
  <header class="top">
    <h1>${tab === 'guess' ? 'Welches Bier ist es?' : 'Deine Rangliste'}</h1>
    <p>${done ? 'Alles ausgefüllt. Bis zur Auflösung kannst du noch ändern.' : tab === 'guess'
      ? 'Probiert die Gläser der Reihe nach.' : 'Tippe die Gläser an, das beste zuerst.'}</p>
  </header>`;
}

function tabs() {
  const n = state.beers.length;
  const item = (id, label, count) => `
    <button id="tab-${id}" data-tab="${id}" ${tab === id ? 'aria-current="page"' : ''}>
      ${label}<span>${count} von ${n}</span></button>`;
  return `<nav class="tabs">
    ${item('guess', 'Raten', Object.keys(me.guesses).length)}
    ${item('rank', 'Rangliste', me.ranking.length)}</nav>`;
}

function guessView() {
  const usedIn = (id) => glasses().find((g) => me.guesses[g] === id);
  const last = current === state.beers.length;
  return `${header()}
  <div class="shelf">${glasses().map((g) => `
    <button id="glass-${g}" data-glass="${g}" ${g === current ? 'aria-current="true"' : ''}
      aria-label="Glas ${g}${me.guesses[g] ? ', dein Tipp: ' + esc(beerName(me.guesses[g])) : ', noch kein Tipp'}">
      ${glass(g, me.guesses[g] ? 0.9 : 0)}</button>`).join('')}
  </div>
  <section class="card">
    <h2>Glas ${current}</h2>
    <div class="options">${state.beers.map((b) => {
      const g = usedIn(b.id);
      return `<button id="beer-${b.id}" data-beer="${b.id}" aria-pressed="${g === current}">
        <span>${esc(b.name)}</span>${g && g !== current ? `<small>Glas ${g}</small>` : ''}</button>`;
    }).join('')}</div>
    <label for="note">Notiz für dich</label>
    <textarea id="note" rows="2" maxlength="300" placeholder="malzig, leicht süß">${esc(me.notes[current] || '')}</textarea>
    <button class="primary" id="next" data-next>${last ? 'Weiter zur Rangliste' : `Weiter zu Glas ${current + 1}`}</button>
  </section>${tabs()}`;
}

function rankView() {
  const open = glasses().filter((g) => !me.ranking.includes(g));
  const hint = (g) => [beerName(me.guesses[g]), me.notes[g]].filter(Boolean).map(esc).join(' · ');
  return `${header()}
  ${open.length ? `<div class="shelf">${open.map((g) => `
    <button id="pick-${g}" data-pick="${g}" aria-label="Glas ${g} auf Platz ${me.ranking.length + 1} setzen">${glass(g)}</button>`).join('')}
  </div>` : ''}
  <ol class="ranking">${me.ranking.map((g, i) => `
    <li>
      <b class="place">${i + 1}</b>${glass(g)}
      <div><strong>Glas ${g}</strong><small>${hint(g) || 'Noch kein Tipp'}</small></div>
      <button class="icon" id="up-${g}" data-move="${g}" data-by="-1" ${i ? '' : 'disabled'} aria-label="Glas ${g} nach oben">↑</button>
      <button class="icon" id="down-${g}" data-move="${g}" data-by="1" ${i < me.ranking.length - 1 ? '' : 'disabled'} aria-label="Glas ${g} nach unten">↓</button>
      <button class="icon" id="out-${g}" data-unpick="${g}" aria-label="Glas ${g} entfernen">×</button>
    </li>`).join('')}
    ${open.map((_, i) => `<li class="empty"><b class="place">${me.ranking.length + i + 1}</b><div>frei</div></li>`).join('')}
  </ol>${tabs()}`;
}

const average = (b) => b.average.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 2 });

const guessersCard = (guessers, n) => `
  <section class="card">
      <h2>Beste Biernasen</h2>
      <ol class="results">${guessers.map((p) => `
        <li class="${me && me.name === p.name ? 'mine' : ''}">
          <b class="place">${p.place}</b>
          <div class="line"><strong>${esc(p.name)}</strong><span>${p.correct} von ${n} richtig</span></div>
        </li>`).join('')}</ol>
    </section>`;

function revealView() {
  const { total, beers } = state.reveal;
  if (!beers.length) {
    return `<div class="center">${glass('?', 0.9)}<h1>Die Auflösung beginnt</h1>
      <p>Glas für Glas erfahrt ihr, welches Bier drin war.</p></div>`;
  }
  const b = beers[beers.length - 1];
  return `
  <header class="winner reveal">
    <p>Bier ${beers.length} von ${total}</p>
    ${glass(b.glass)}
    <p>In Glas ${b.glass} war</p>
    <h1>${esc(b.name)}</h1>
  </header>
  ${boardCard(beers)}
  ${beers.length > 1 ? `<section class="card"><h2>Schon aufgedeckt</h2>
    <ol class="results">${beers.slice(0, -1).map((x) => `
      <li><b class="place">${x.glass}</b><div><strong>${esc(x.name)}</strong></div></li>`).join('')}</ol></section>` : ''}`;
}

// Zwischenstand beim Raten nach den übergebenen Bieren
function standings(beers, players) {
  const rows = players.map((name) => ({
    name, points: beers.filter((b) => b.tips.some((t) => t.name === name && t.hit)).length,
  }));
  rows.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, 'de'));
  for (const row of rows) row.place = 1 + rows.filter((r) => r.points > row.points).length;
  return rows;
}

function boardCard(beers) {
  const { tips } = beers[beers.length - 1];
  const players = tips.map((t) => t.name);
  const before = standings(beers.slice(0, -1), players);
  return `<section class="card standings">
    <h2>Tipps und Zwischenstand</h2>
    <ol class="board" style="--rows:${players.length}">${standings(beers, players).map((row) => {
      const tip = tips.find((t) => t.name === row.name);
      const from = before.findIndex((r) => r.name === row.name);
      const old = before[from];
      const moved = beers.length > 1 ? old.place - row.place : 0;
      return `<li class="${tip.hit ? 'hit' : 'miss'} ${me && me.name === row.name ? 'mine' : ''}"
          data-from="${from}" data-old-place="${old.place}" data-old-points="${old.points}">
        <b class="place">${row.place}</b>
        <div><strong>${esc(row.name)}</strong>
          <small><i>${tip.hit ? '✓' : '×'}</i> ${esc(tip.guess || 'kein Tipp')}</small></div>
        <span class="moved">${moved ? `${moved > 0 ? '▲' : '▼'} ${Math.abs(moved)}` : ''}</span>
        <b class="points">${row.points}</b></li>`;
    }).join('')}</ol>
  </section>`;
}

// Gezeichnet ist schon der Endstand. Die Animation stellt den alten Stand her und läuft dann hin:
// Tipps erscheinen einzeln, werden gewertet, danach rutschen die Zeilen auf ihre neuen Plätze.
function animateBoard() {
  const rows = [...document.querySelectorAll('.board li')];
  if (!rows.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const tops = rows.map((row) => row.offsetTop);
  const judge = 1300 + rows.length * 250;
  const slide = judge + 1000;
  rows.forEach((row, i) => {
    const from = Number(row.dataset.from);
    const place = row.querySelector('.place');
    const points = row.querySelector('.points');
    const final = [place.textContent, points.textContent];
    place.textContent = row.dataset.oldPlace;
    points.textContent = row.dataset.oldPoints;
    row.classList.add('unseen', 'open', 'unmoved');
    row.style.transform = `translateY(${tops[from] - tops[i]}px)`;
    setTimeout(() => row.classList.remove('unseen'), 1000 + from * 250);
    setTimeout(() => {
      row.classList.remove('open');
      points.textContent = final[1];
    }, judge);
    setTimeout(() => {
      row.classList.remove('unmoved');
      row.style.transform = '';
      place.textContent = final[0];
    }, slide);
  });
}

function resultsView() {
  const r = state.results;
  const n = r.beers.length;
  const people = r.guessers.length;
  const winners = r.beers.filter((b) => b.place === 1);
  return `
  ${r.rankings ? `<header class="winner">
    ${glass(winners.length === 1 ? winners[0].glass : 1)}
    <p>${winners.length > 1 ? 'Gleichstand! Eure Lieblingsbiere' : 'Euer Lieblingsbier'}</p>
    <h1>${winners.map((b) => esc(b.name)).join(' & ')}</h1>
  </header>` : '<header class="top"><h1>Auflösung</h1><p>Niemand hat eine vollständige Rangliste abgegeben.</p></header>'}
  <section class="card">
    <h2>So hat es geschmeckt</h2>
    ${r.rankings ? '<p class="muted">Durchschnittlicher Platz aus allen vollständigen Ranglisten, 1 ist der beste.</p>' : ''}
    <ol class="results">${r.beers.map((b) => `
      <li>
        <b class="place">${r.rankings ? b.place : '–'}</b>
        <div>
          <div class="line"><strong>${esc(b.name)}</strong>${r.rankings ? `<span>Ø ${average(b)}</span>` : ''}</div>
          ${r.rankings ? `<div class="bar"><i style="width:${((n - b.average + 1) / n) * 100}%"></i></div>` : ''}
          <small>Glas ${b.glass} · ${b.recognized_by.length} von ${people} lagen richtig${b.firsts ? ` · ${b.firsts}× Platz 1` : ''}</small>
        </div>
      </li>`).join('')}</ol>
  </section>
  ${guessersCard(r.guessers, n)}
  ${me ? `<section class="card">
    <h2>Deine Tipps</h2>
    <ol class="results">${Object.keys(r.solution).map((g) => {
      const hit = me.guesses[g] === r.solution[g];
      return `<li><b class="place ${hit ? 'hit' : 'miss'}" aria-label="${hit ? 'richtig' : 'falsch'}">${hit ? '✓' : '×'}</b>
        <div><strong>Glas ${g}: ${esc(beerName(r.solution[g]))}</strong>
        ${hit ? '' : `<small>Dein Tipp: ${esc(beerName(me.guesses[g]) || 'keiner')}</small>`}
        ${me.notes[g] ? `<small>Notiz: ${esc(me.notes[g])}</small>` : ''}</div></li>`;
    }).join('')}</ol>
  </section>` : ''}`;
}

// --- Bedienung ---

app.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if (d.tab) {
    tab = d.tab;
    render();
    scrollTo(0, 0);
  } else if (d.glass) {
    current = Number(d.glass);
    render();
  } else if ('next' in d) {
    if (current < state.beers.length) current += 1;
    else tab = 'rank';
    render();
    scrollTo(0, 0);
  } else if (d.beer) {
    const wasHere = me.guesses[current] === d.beer;
    for (const g of glasses()) if (me.guesses[g] === d.beer) delete me.guesses[g];
    if (!wasHere) me.guesses[current] = d.beer;
    changed();
  } else if (d.pick) {
    me.ranking.push(Number(d.pick));
    changed();
  } else if (d.unpick) {
    me.ranking = me.ranking.filter((g) => g !== Number(d.unpick));
    changed();
  } else if (d.move) {
    const from = me.ranking.indexOf(Number(d.move));
    const to = from + Number(d.by);
    [me.ranking[from], me.ranking[to]] = [me.ranking[to], me.ranking[from]];
    changed();
  }
});

let noteTimer;
app.addEventListener('input', (event) => {
  if (event.target.id !== 'note') return;
  me.notes[current] = event.target.value;
  edits += 1;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(sync, 600);
});

app.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    token = (await api('/api/join', { body: { name: $('#name').value } })).token;
    localStorage.setItem('token', token);
    sync();
  } catch (err) {
    $('#error').textContent = err.message;
  }
});

if (tv) {
  document.documentElement.classList.add('tv');
  // Bildschirm wach halten, wo der Browser das kann
  const stayAwake = () => navigator.wakeLock && !document.hidden && navigator.wakeLock.request('screen').catch(() => {});
  stayAwake();
  document.addEventListener('visibilitychange', stayAwake);
}
sync();
setInterval(sync, 2500);
document.addEventListener('visibilitychange', () => document.hidden || sync());

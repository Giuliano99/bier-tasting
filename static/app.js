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
let houseOps = [];      // Haus-Tipps, die noch zum Server müssen
let choosing = false;   // Haus wird gerade gewechselt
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
    while (houseOps.length && saved === edits) {
      try {
        await api('/api/house-guess', { body: houseOps[0], headers: { 'X-Token': token } });
      } catch (err) {
        if (!err.status) throw err;
      }
      houseOps.shift();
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
      || Boolean(state.house && state.house.name) !== Boolean(next.house && next.house.name)
      || (next.reveal && JSON.stringify(next.reveal) !== JSON.stringify(state.reveal));
    const newBeer = state && next.reveal
      && next.reveal.beers.length > (state.reveal ? state.reveal.beers.length : 0);
    state = next;
    houseOps.forEach(applyHouseOp);
    if (saved === edits) reloadIfOutdated(next.version);
    if (saved === edits) me = next.me; // sonst gingen neuere Eingaben verloren
    if (state.beers.length && current > state.beers.length) current = 1;
    setStatus('');
    const signature = JSON.stringify([state, me]);
    if (phaseChanged || (signature !== drawn && !isTyping())) {
      if (phaseChanged) scrollTo(0, 0);
      render();
      if (newBeer) animateBoards();
    }
  } catch (err) {
    setStatus(err.message);
    if (!state) draw('<div class="center"><p>Verbinde …</p></div>');
  } finally {
    busy = false;
  }
  if ((saved < edits || houseOps.length) && $('#status').hidden) sync();
}

function applyHouseOp({ glass: g, beer }) {
  if (!state.house) return;
  const { guesses } = state.house;
  for (const other of Object.keys(guesses)) if (guesses[other] === beer) delete guesses[other];
  if (beer) guesses[g] = beer;
  else delete guesses[g];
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
  app.classList.toggle('with-houses', Boolean(state.houses && Object.values(state.houses).some(Boolean)));
  if (state.phase === 'revealed') draw(resultsView());
  else if (state.phase === 'revealing') draw(revealView());
  else if (tv) draw(state.phase === 'setup' ? tvLobbyView() : tvTastingView());
  else if (!me) draw(joinView());
  else if (state.house && (!state.house.name || (choosing && state.house.can_choose))) draw(houseView());
  else if (state.phase === 'setup') draw(lobbyView());
  else draw(tab === 'guess' ? guessView() : rankView());
  tick();
}

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];

const chips = () => `<p class="chips">${state.players.map((n) => {
  const house = state.houses && state.houses[n];
  return `<span class="chip ${house ? `house ${house}` : ''}">${esc(n)}</span>`;
}).join('')}</p>`;

const houseView = () => `
  <div class="center">
    <h1>In welches Haus gehörst du?</h1>
    <p>Mit deinem Haus einigst du dich bei jedem Glas auf einen gemeinsamen Tipp.</p>
    <div class="houses">${HOUSES.map((h) => {
      const names = Object.keys(state.houses).filter((n) => state.houses[n] === h);
      return `<button id="house-${h}" class="house ${h}" data-house="${h}"><strong>${h}</strong>
        <span>${names.length ? names.map(esc).join(', ') : 'Noch niemand'}</span></button>`;
    }).join('')}</div>
    <p class="error" id="error" role="alert"></p>
  </div>`;

const switchHouse = () => (state.house && state.house.can_choose
  ? '<button class="secondary" id="switch" data-switch>Haus wechseln</button>' : '');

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
    ${state.house ? `<p>Du spielst für <span class="chip house ${state.house.name}">${state.house.name}</span></p>` : ''}
    ${chips()}${switchHouse()}
  </div>`;

const inviteView = () => `
  <section class="card invite">
    <div class="qr" role="img" aria-label="QR-Code zum Mitspielen">${invite.qr}</div>
    <div><h2>Mitspielen</h2><p>${esc(invite.url)}</p>
      ${chips()}</div>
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
  const done = guessed === n && me.ranking.length === n
    && (!state.house || Object.keys(state.house.guesses).length === n);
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

// Gemeinsamer Tipp des Hauses für das gezeigte Glas
function houseTip() {
  if (!state.house) return '';
  const { name, guesses, waiting } = state.house;
  const title = `<h2><span class="chip house ${name}">${name}</span> Euer Tipp</h2>`;
  if (!me.guesses[current]) {
    return `<div class="team">${title}<p class="muted">Gib erst deinen eigenen Tipp ab, dann einigt ihr euch im Haus.</p></div>`;
  }
  const open = (waiting[current] || []).filter((n) => n !== me.name);
  return `<div class="team">${title}
    <p class="muted">${open.length ? `Noch ohne eigenen Tipp: ${open.map(esc).join(', ')}` : 'Einigt euch auf ein Bier. Einer tippt es für alle an.'}</p>
    <div class="options compact">${state.beers.map((b) => {
      const g = glasses().find((x) => guesses[x] === b.id);
      return `<button id="team-${b.id}" data-team="${b.id}" aria-pressed="${g === current}">
        <span>${esc(b.name)}</span>${g && g !== current ? `<small>Glas ${g}</small>` : ''}</button>`;
    }).join('')}</div></div>`;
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
    ${houseTip()}
    <button class="primary" id="next" data-next>${last ? 'Weiter zur Rangliste' : `Weiter zu Glas ${current + 1}`}</button>
  </section>${switchHouse()}${tabs()}`;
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
  ${boardCard('Tipps und Zwischenstand', beers, 'tips', me && me.name)}
  ${(b.houses || []).length ? boardCard('Hauspokal', beers, 'houses', state.house && state.house.name) : ''}
  ${beers.length > 1 ? `<section class="card earlier"><h2>Schon aufgedeckt</h2>
    <ol class="results">${beers.slice(0, -1).map((x) => `
      <li><b class="place">${x.glass}</b><div><strong>${esc(x.name)}</strong></div></li>`).join('')}</ol></section>` : ''}`;
}

// Zwischenstand beim Raten nach den übergebenen Bieren
function standings(beers, players, key) {
  const rows = players.map((name) => ({
    name, points: beers.filter((b) => b[key].some((t) => t.name === name && t.hit)).length,
  }));
  rows.sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, 'de'));
  for (const row of rows) row.place = 1 + rows.filter((r) => r.points > row.points).length;
  return rows;
}

// key: 'tips' für die Einzelwertung, 'houses' für die Häuser
function boardCard(title, beers, key, mine) {
  const tips = beers[beers.length - 1][key];
  const players = tips.map((t) => t.name);
  const before = standings(beers.slice(0, -1), players, key);
  return `<section class="card standings ${key}">
    <h2>${title}</h2>
    <ol class="board" style="--rows:${players.length}">${standings(beers, players, key).map((row) => {
      const tip = tips.find((t) => t.name === row.name);
      const from = before.findIndex((r) => r.name === row.name);
      const old = before[from];
      const moved = beers.length > 1 ? old.place - row.place : 0;
      return `<li class="${tip.hit ? 'hit' : 'miss'} ${mine === row.name ? 'mine' : ''} ${key === 'houses' ? `house-row ${row.name}` : ''}"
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
const animateBoards = () => document.querySelectorAll('.board').forEach(animateBoard);

function animateBoard(board) {
  const rows = [...board.children];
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
  ${(r.houses || []).length ? `<section class="card">
    <h2>Hauspokal</h2>
    <ol class="results">${r.houses.map((h) => `
      <li><b class="place">${h.place}</b>
        <div class="line"><span class="chip house ${h.name}">${h.name}</span><span>${h.correct} von ${n} richtig</span></div></li>`).join('')}</ol>
  </section>` : ''}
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
  if (d.house) {
    if (!state.house.can_choose) return;
    api('/api/house', { body: { house: d.house }, headers: { 'X-Token': token } })
      .then(() => { choosing = false; })
      .catch((err) => { $('#error').textContent = err.message; })
      .then(sync);
  } else if ('switch' in d) {
    choosing = true;
    render();
    scrollTo(0, 0);
  } else if (d.team) {
    const op = { glass: current, beer: state.house.guesses[current] === d.team ? null : d.team };
    houseOps.push(op);
    applyHouseOp(op);
    render();
    sync();
  } else if (d.tab) {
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

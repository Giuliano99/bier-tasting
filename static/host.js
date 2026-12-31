let pin = sessionStorage.getItem('pin') || '';
let state = null;
let invite = null;
let draft = [];         // Bierliste während der Vorbereitung
let drawn = '';
let version = 0;        // verwirft Abfragen, die von einer Aktion überholt wurden

const headers = () => ({ 'X-Pin': pin });
const newBeer = () => ({
  id: Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join(''),
  name: '',
});

function accept(next, force = false) {
  takeTimer(next.timer);
  const phaseChanged = !state || state.phase !== next.phase;
  state = next;
  if (phaseChanged && state.phase === 'setup') {
    draft = state.beers.map((b) => ({ ...b }));
    while (draft.length < state.beer_count) draft.push(newBeer());
  }
  if (!phaseChanged && !force && JSON.stringify(state) === drawn) return;
  // Beim Ausfüllen nur die Mitspielerliste erneuern, damit Eingabe und Auswahl offen bleiben
  if (!phaseChanged && !force && isTyping()) $('#players').outerHTML = playersCard();
  else render();
}

async function load() {
  if (!pin) return draw(pinView());
  const started = version;
  try {
    if (!invite) invite = await api('/api/invite');
    const next = await api('/api/host', { headers: headers() });
    setStatus('');
    reloadIfOutdated(next.version);
    if (started === version) accept(next);
  } catch (err) {
    if (err.status === 403) {
      pin = '';
      sessionStorage.removeItem('pin');
      state = null;
      draw(pinView(err.message));
    } else setStatus(err.message);
  }
}

async function act(action, body) {
  version += 1;
  try {
    const next = await api(`/api/host/${action}`, { body, headers: headers() });
    version += 1;
    setStatus('');
    accept(next, action === 'timer');
    return true;
  } catch (err) {
    setStatus(err.message);
    return false;
  }
}

// --- Ansichten ---

const pinView = (error = '') => `
  <form class="center">
    ${glass('', 0.7)}
    <h1>Spielleitung</h1>
    <p>Die PIN steht in der Ausgabe des Servers auf dem Raspberry Pi.</p>
    <label for="pin">PIN</label>
    <input id="pin" inputmode="numeric" autocomplete="off" required>
    <p class="error" role="alert">${esc(error)}</p>
    <button class="primary">Anmelden</button>
  </form>`;

const inviteCard = () => `
  <section class="card invite">
    <div class="qr" role="img" aria-label="QR-Code zum Mitspielen">${invite.qr}</div>
    <div><h2>Einladen</h2><p>Code scannen oder im Browser öffnen:</p><p><strong>${esc(invite.url)}</strong></p>
    <p>Anzeige für den Fernseher:</p><p><strong>${esc(invite.url)}tv</strong></p></div>
  </section>`;

function playersCard() {
  const n = state.beers.length;
  const progress = (p) => (state.phase === 'setup' ? 'dabei'
    : p.guessed === n && p.ranked === n ? 'fertig' : `${p.guessed}/${n} geraten · ${p.ranked}/${n} sortiert`);
  return `<section class="card" id="players">
    <h2>Mitspieler (${state.players.length})</h2>
    ${state.players.length ? `<ul class="results">${state.players.map((p) => `
      <li><div class="line"><strong>${esc(p.name)}${p.house ? ` <span class="chip house ${p.house}">${p.house}</span>` : ''}</strong><span>${progress(p)}</span></div>
        <button class="icon" id="remove-${p.id}" data-remove="${p.id}" aria-label="${esc(p.name)} entfernen">×</button></li>`).join('')}</ul>`
      : '<p class="muted">Noch niemand da.</p>'}
    ${state.houses && state.houses.length && n ? `<h2>Tipps der Häuser</h2><ul class="results">${state.houses.map((h) => `
      <li><div class="line"><span class="chip house ${h.name}">${h.name}</span><span>${h.guessed}/${n}</span></div></li>`).join('')}</ul>` : ''}
  </section>`;
}

const setupCard = () => `
  <section class="card">
    <h2>Welche Biere gibt es?</h2>
    <p class="muted">Die Reihenfolge ist egal. Die Mitspieler sehen die Namen alphabetisch.</p>
    ${draft.map((b, i) => `<div class="row">
      <input id="beer-${b.id}" data-draft="${i}" value="${esc(b.name)}" maxlength="40" placeholder="Bier ${i + 1}" aria-label="Bier ${i + 1}">
      <button class="icon" id="drop-${b.id}" data-drop="${i}" aria-label="Bier ${i + 1} entfernen">×</button></div>`).join('')}
    <button class="secondary" id="add" data-add ${draft.length >= 12 ? 'disabled' : ''}>Bier hinzufügen</button>
    <button class="primary" id="start" data-start>Tasting starten</button>
  </section>`;

const solutionCard = () => `
  <section class="card">
    <h2>Auflösung</h2>
    <p class="muted">Was war in welchem Glas? Das bleibt bis zum Aufdecken geheim. Wenn du selbst miträtst, lass es am Ende die Person eintragen, die eingeschenkt hat.</p>
    ${state.beers.map((_, i) => `<div class="row">
      <label for="sol-${i + 1}">Glas ${i + 1}</label>
      <select id="sol-${i + 1}" data-solution="${i + 1}"><option value="">Bitte wählen</option>
        ${state.beers.map((b) => `<option value="${b.id}" ${state.solution[i + 1] === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select></div>`).join('')}
    <button class="primary" id="reveal" data-reveal ${Object.keys(state.solution).length === state.beers.length ? '' : 'disabled'}>Auflösung starten</button>
  </section>`;

function timerCard() {
  const { glass: now, running } = state.timer;
  const n = state.beers.length;
  return `<section class="card">
    ${timerView()}
    ${now < n ? `<button class="primary" id="timer-start" data-timer="start">Glas ${now + 1} starten</button>`
      : '<p class="muted">Das war das letzte Glas. Wenn alle fertig sind, geht es unten mit der Auflösung weiter.</p>'}
    ${now ? `<button class="secondary" id="timer-toggle" data-timer="${running ? 'pause' : 'resume'}">${running ? 'Pause' : 'Weiter'}</button>` : ''}
  </section>`;
}

function revealCard() {
  const { total, beers } = state.reveal;
  const last = beers[beers.length - 1];
  const step = beers.length + 1;
  return `<section class="card">
    <p class="muted">${beers.length} von ${total} Bieren aufgedeckt</p>
    <h2>${last ? `Glas ${last.glass}: ${esc(last.name)}` : 'Alle schauen aufs Handy? Dann los.'}</h2>
    ${step > total ? '<button class="primary" id="final" data-final>Lieblingsbiere zeigen</button>'
      : `<button class="primary" id="step" data-step="${step}">Glas ${step} aufdecken</button>`}
    <button class="secondary" id="hide" data-hide>Lösung korrigieren</button>
  </section>`;
}

function render() {
  drawn = JSON.stringify(state);
  const title = { setup: 'Tasting vorbereiten', tasting: 'Tasting läuft', revealing: 'Auflösung', revealed: 'Aufgedeckt' }[state.phase];
  draw(`<header class="top"><h1>${title}</h1><p><a href="/">Selbst mitspielen oder Ergebnis ansehen</a></p></header>
  ${{
    setup: () => setupCard() + inviteCard() + playersCard(),
    tasting: () => timerCard() + playersCard() + inviteCard() + solutionCard()
      + '<button class="secondary" id="edit" data-edit>Biere bearbeiten</button>',
    revealing: () => revealCard() + playersCard(),
    revealed: () => `<section class="card"><p>Alle sehen jetzt das Ergebnis auf ihrem Handy.</p>
      <a class="primary" href="/">Ergebnis ansehen</a>
      <button class="secondary" id="hide" data-hide>Lösung korrigieren</button></section>${playersCard()}`,
  }[state.phase]()}
  <button class="secondary danger" id="reset" data-reset>Alles löschen und neu beginnen</button>`);
  tick();
}

// --- Bedienung ---

app.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if ('add' in d) {
    draft.push(newBeer());
    render();
    document.getElementById(`beer-${draft[draft.length - 1].id}`).focus();
  } else if (d.drop) {
    draft.splice(Number(d.drop), 1);
    render();
    act('beers', { beers: draft });
  } else if ('start' in d) {
    if (await act('beers', { beers: draft })) act('phase', { phase: 'tasting' });
  } else if ('edit' in d) {
    if (confirm('Zurück zur Vorbereitung? Die Mitspieler pausieren so lange. Ihre Eingaben bleiben erhalten.')) act('phase', { phase: 'setup' });
  } else if (d.timer) {
    const next = state.timer.glass + 1;
    if (d.timer === 'start' && timeLeft(state.timer) > 0
      && !confirm(`Glas ${state.timer.glass} hat noch Zeit. Trotzdem Glas ${next} starten?`)) return;
    act('timer', { command: d.timer, glass: next });
  } else if ('reveal' in d) {
    const n = state.beers.length;
    const open = state.players.filter((p) => p.guessed < n || p.ranked < n).map((p) => p.name);
    if (state.houses) open.push(...state.houses.filter((h) => h.guessed < n).map((h) => h.name));
    if (confirm(`${open.length ? `Noch nicht fertig: ${open.join(', ')}.\n\n` : ''}Auflösung starten? Tipps lassen sich dann nicht mehr ändern.`)) act('phase', { phase: 'revealing' });
  } else if (d.step) {
    act('step', { step: Number(d.step) });
  } else if ('final' in d) {
    act('phase', { phase: 'revealed' });
  } else if ('hide' in d) {
    if (confirm('Auflösung abbrechen? Danach beginnt sie von vorn, und bis dahin können alle ihre Tipps wieder ändern.')) act('phase', { phase: 'tasting' });
  } else if (d.remove) {
    const player = state.players.find((p) => p.id === d.remove);
    if (confirm(`${player.name} entfernen? Alle Eingaben gehen verloren.`)) act('remove', { id: d.remove });
  } else if ('reset' in d) {
    if (confirm('Alle Biere, Mitspieler und Ergebnisse löschen?')) act('reset', {});
  }
});

app.addEventListener('input', (event) => {
  const { draft: index } = event.target.dataset;
  if (index) draft[index].name = event.target.value;
});

app.addEventListener('change', async (event) => {
  const d = event.target.dataset;
  if (d.draft) act('beers', { beers: draft });
  if (d.solution) {
    const solution = { ...state.solution };
    for (const g of Object.keys(solution)) if (solution[g] === event.target.value) delete solution[g];
    solution[d.solution] = event.target.value;
    await act('solution', { solution });
    render();
  }
});

app.addEventListener('submit', (event) => {
  event.preventDefault();
  pin = $('#pin').value.trim();
  sessionStorage.setItem('pin', pin);
  load();
});

load();
setInterval(() => pin && load(), 2500);

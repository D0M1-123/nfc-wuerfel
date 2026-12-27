// NFC-Würfel Trinkspiel – statische Web-App (kein Build, kein Server nötig)
// URL: index.html?w=07  → Würfel-ID 07. Spielstand liegt pro Würfel im localStorage.
'use strict';

const PARAMS = new URLSearchParams(location.search);
const JOKER_SCAN = PARAMS.has('joker');   // 2. Tag: ?w=07&joker
const BOMB_SCAN = PARAMS.has('bombe');    // 3. Tag (Kanonenkugel): ?w=07&bombe
const TEST = PARAMS.has('test');         // ?w=07&test: Leiste zum Auslösen der Specials
const DICE_ID = (PARAMS.get('w') || '00').replace(/[^\w-]/g, '').slice(0, 12) || '00';
const STORE_KEY = 'nfcw_' + DICE_ID;
const SHUFFLE_MS = 1300;
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STALE_MS = 30 * 60000;   // so lange nach Ablauf gilt ein liegengebliebenes Spiel als beendet

const app = document.getElementById('app');
let DATA = null;
let S = null;          // Spielstand
let tick = null;

// ---------- Hilfsfunktionen ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch (e) { /* privat-Modus */ } };
const load = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { return null; } };
const fresh = () => ({ screen: 'start', mode: 'party', minutes: 15, players: [], turn: 0, round: 0, list: [], pick: 0, special: null, startedAt: 0, lastSpecialAt: 0, nextSpecialIn: 0, drank: [], joker: null, crown: null, crownEvent: '', over: false, boost: 0, notice: '', last: {}, fstep: 0, res: null, prevCrown: null, bags: {}, queue: {}, played: {}, bombScan: false });
const remainingMs = () => S.startedAt ? S.startedAt + S.minutes * 60000 - Date.now() : S.minutes * 60000;
const clock = () => { const s = Math.max(0, Math.ceil(remainingMs() / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const clockText = () => timeUp() ? 'Letzte Runde' : 'Noch ' + clock();
const progress = () => Math.min(100, Math.max(0, 100 - remainingMs() / (S.minutes * 600)));
const current = () => S.players[S.turn % S.players.length];
const timeUp = () => S.startedAt && remainingMs() <= 0;
// Läuft bis zum Finale, auch wenn die Zeit um ist und die letzte Runde noch fertig gespielt wird
const running = () => S.startedAt && !S.over && remainingMs() > -STALE_MS && S.players.length;
const roundNo = () => Math.floor((S.round - 1) / S.players.length) + 1;   // Runde = alle waren einmal dran
const phase = () => `${S.mode === 'party' ? 'Party' : 'Kamikaze'} · Runde ${roundNo()}`;
const nextLabel = () => {
  const n = (S.turn + 1) % S.players.length;
  return timeUp() && n === 0 ? 'Fertig · zum Finale' : `Fertig · weiter zu ${S.players[n].name}`;
};
const points = (n) => `${n} Punkt${n === 1 ? '' : 'e'}`;
// Joker-Grenze hängt von der Spielzeit ab
const JK = () => {
  const j = Object.assign({ unit: 2, specialPoints: 3, color: '#5B21B6' }, DATA.joker || {});
  return { ...j, minPoints: (j.minPointsByMinutes || {})[S.minutes] || Math.round(S.minutes * 0.8) };
};
const pts = (p) => p.pts || 0;
const ranking = () => S.players.map((p, i) => ({ ...p, i })).sort((a, b) => pts(b) - pts(a));

const ICON_UP = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const ICON_X = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const ICON_MENU = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
const ICON_BACK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
const DICE = (pips) => '<svg class="dice" viewBox="0 0 72 72" fill="none" aria-hidden="true"><rect x="4" y="4" width="64" height="64" rx="14" stroke="#FAFAFA" stroke-width="3"/>' +
  pips.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="#FAFAFA"/>`).join('') + '</svg>';

// ---------- Aufgaben erzeugen ----------
function pickOther() {
  const me = current().name;
  const others = S.players.filter((p) => p.name !== me);
  return others.length ? rnd(others).name : me;
}

// Sätze, Fragen und Kategorien kommen erst wieder dran, wenn alle anderen einmal gezeigt wurden
function nextExtra(key) {
  const all = (DATA.extras || {})[key] || [];
  S.bags = S.bags || {};
  let bag = (S.bags[key] || []).filter((x) => all.includes(x));
  if (!bag.length) bag = shuffle(all);
  const x = bag.pop();
  S.bags[key] = bag;
  return x || '…';
}

const MONATE = ['Januar bis März', 'April bis Juni', 'Juli bis September', 'Oktober bis Dezember'];
// ctx merkt sich Kategorie/Frage/Satz, damit Titel, Unterzeile und Text einer Aufgabe zusammenpassen
function fill(text, n, other, ctx = {}) {
  const me = current().name;
  other = other || pickOther();
  const extra = (key) => () => (ctx[key] = ctx[key] || nextExtra(key));
  return String(text || '')
    .replace(/\{Würfler\}/g, () => me)
    .replace(/\{Spieler\}/g, () => other)
    .replace(/\{Zahl\}/g, n)
    .replace(/\{Kategorie\}/g, extra('Kategorie'))
    .replace(/\{Frage\}/g, extra('Frage'))
    .replace(/\{NieSaetze\}/g, extra('NieSaetze'))
    .replace(/\{Zungenbrecher\}/g, extra('Zungenbrecher'))
    .replace(/\{Quartal\}/g, extra('Quartal'))
    .replace(/\{Monate\}/g, () => MONATE[extra('Quartal')() - 1]);
}

// Auslosung: pro Kategorie eine Warteschlange. Gezogen wird vorn, Gezogenes geht nach hinten.
// So kommt jede Aufgabe erst wieder, wenn die anderen ihrer Kategorie dran waren.
const allTasks = () => DATA.tasks.concat(DATA.insider || []).filter((t) => t.active !== false);
const catOf = (t) => ['mittel', 'spiel'].includes(t.cat) ? t.cat : 'standard';   // Insider zählen zu Standard
function queueFor(cat) {
  S.queue = S.queue || {};
  const ids = allTasks().filter((t) => catOf(t) === cat).map((t) => t.id);
  const q = (S.queue[cat] || []).filter((id) => ids.includes(id));
  for (const id of shuffle(ids.filter((x) => !q.includes(x)))) q.splice(Math.floor(Math.random() * (q.length + 1)), 0, id);
  return (S.queue[cat] = q);
}
function draw(cat, n, ok, picked) {
  const byId = Object.fromEntries(allTasks().map((t) => [t.id, t]));
  S.played = S.played || {};
  for (const pass of [1, 2]) {
    for (const id of queueFor(cat).slice()) {
      if (n <= 0) return;
      const t = byId[id];
      if (picked.includes(t) || !ok(t)) continue;
      const q = S.queue[cat];
      const back = () => { q.splice(q.indexOf(id), 1); q.splice(q.length - Math.floor(Math.random() * Math.min(3, q.length + 1)), 0, id); };
      // Schon gespielte Aufgaben setzen einmal extra aus
      if (pass === 1 && S.played[id]) { delete S.played[id]; back(); continue; }
      picked.push(t); n--; back();
    }
  }
}

function newList() {
  const maxE2 = DATA.maxE2PerRound ?? 2;
  let picked = [];
  const ok = (t) => (!t.modes || t.modes.includes(S.mode)) && S.players.length >= (t.minPlayers || 2) && S.players.length <= (t.maxPlayers || 99)
    // Doppelte Runde: nur einfache Aufgaben (E1), die dann mit der höheren Menge angezeigt werden
    && (S.boost ? t.unit === 1 && !t.outcomes : t.unit !== 2 || picked.filter((x) => x.unit === 2).length < maxE2);
  const mix = (DATA.mix || {})[S.mode] || { standard: 6 };
  const num = (v) => Array.isArray(v) ? v[0] + Math.floor(Math.random() * (v[1] - v[0] + 1)) : v || 0;
  for (const cat of ['spiel', 'mittel']) draw(cat, num(mix[cat]), ok, picked);
  for (const cat of ['standard', 'mittel', 'spiel']) draw(cat, 6 - picked.length, ok, picked);
  picked = shuffle(picked);
  // „Höher oder niedriger als {Zahl}“ nicht auf 1 oder 6, sonst ist die Antwort klar
  const z = picked.findIndex((t) => (t.head || '').includes('als {Zahl}'));
  if (z === 0 || z === 5) { const m = 2 + Math.floor(Math.random() * 2); [picked[z], picked[m]] = [picked[m], picked[z]]; }
  S.list = picked.map((t, i) => {
    const other = pickOther(), ctx = {};
    const f = (x) => fill(x, i + 1, other, ctx);
    return { id: t.id, cat: t.cat, unit: S.boost || t.unit || 0, timer: t.timer || 0, open: !!t.open,
      title: f(t.title), sub: f(t.sub), head: f(t.head || t.title), text: f(t.text) + (t.bigGroup && S.players.length >= t.bigGroup.from ? ' ' + f(t.bigGroup.text) : ''), who: f(t.who),
      outcomes: (t.outcomes || []).map((o) => ({ if: f(o.if), then: f(o.then), who: f(o.who), unit: o.unit || 0 })) };
  });
}

// Menge als Text: bei einer konkreten Person deren Getränk, sonst (oder wenn offen ist, wer trinkt) beide
const both = (unit) => `${DATA.units[unit].Schluck} / ${DATA.units[unit].Shot}`;
function amountText(t) {
  const p = !t.open && S.players.find((x) => x.name === t.who);
  return p ? DATA.units[t.unit][p.drink === 'Shot' ? 'Shot' : 'Schluck'] : both(t.unit);
}
// E1/E2 sind nur Kürzel in tasks.json, angezeigt wird immer die Menge
// E2(Lisa) = Menge in Lisas Getränk
const subText = (t) => t.sub ? withAmounts(t.sub.replace('{Menge}', () => t.unit ? amountText(t) : '')) : t.unit ? amountText(t) : '';
const withAmounts = (text) => String(text).replace(/\bE([123])\(([^)]*)\)/g, (_, u, who) => amountText({ unit: +u, who })).replace(/\bE([123])\b/g, (_, u) => both(u));

// ---------- Punkte ----------
// Vorauswahl „Wer hat getrunken?“: eindeutige Person, „Alle“, „Alle außer X“. Sonst leer, wird angetippt.
function preselect(who) {
  const idx = (n) => S.players.findIndex((p) => p.name === n);
  const all = S.players.map((_, i) => i);
  if (!who) return [];
  if (who === 'Alle') return all;
  const m = who.match(/^Alle außer (.+)$/);
  if (m) return all.filter((i) => i !== idx(m[1]));
  const both2 = who.split(' & ').map(idx);
  if (both2.length === 2 && both2[0] >= 0) return both2.filter((i) => i >= 0);   // „Max & Partner“: Max vorauswählen
  // „A bis B“ (Wasserfall): alle in Sitzreihenfolge von A bis B
  const r = who.match(/^(.+) bis (.+)$/);
  if (r && idx(r[1]) >= 0 && idx(r[2]) >= 0) {
    const out = [idx(r[1])];
    while (out[out.length - 1] !== idx(r[2])) out.push((out[out.length - 1] + 1) % S.players.length);
    return out;
  }
  const i = idx(who);
  return i >= 0 ? [i] : [];
}

// Punkte pro getrunkener Person: Aufgabe = Einheit (E1 = 1, E2 = 2, Einheit im Text = 1), Special = 3
// Bei Ergebnis-Kacheln zählt die Einheit des angetippten Ergebnisses
function taskUnit() {
  const t = S.list[S.pick], o = S.res != null && t.outcomes && t.outcomes[S.res];
  return (o && o.unit) || t.unit || 1;
}
function bookPoints() {
  const per = S.screen === 'special' ? JK().specialPoints : S.screen === 'task' ? taskUnit() : 0;
  for (const i of S.drank) if (S.players[i]) S.players[i].pts = pts(S.players[i]) + per;
  S.drank = [];
}

function drankChips(per) {
  const chips = S.players.map((p, i) => `<button class="chip ${S.drank.includes(i) ? 'sel' : ''}" aria-pressed="${S.drank.includes(i)}" data-a="drank" data-i="${i}">${esc(p.name)}</button>`).join('');
  return `<div class="drank"><div class="top mid"><h3>Wer hat getrunken?</h3><button class="chip all" data-a="all">${allLabel()}</button></div>
    <p class="sub">Antippen, wer getrunken hat: +${points(per)} für den Joker.</p>
    <div class="chips">${chips}</div></div>`;
}
const allLabel = () => S.drank.length === S.players.length ? 'Keiner' : 'Alle';
// Nur die Buttons umschalten: ein laufender Minispiel-Timer bleibt erhalten
function syncChips() {
  app.querySelectorAll('[data-a=drank]').forEach((b) => { const on = S.drank.includes(+b.dataset.i); b.classList.toggle('sel', on); b.setAttribute('aria-pressed', on); });
  const a = app.querySelector('[data-a=all]'); if (a) a.textContent = allLabel();
  save();
}

const noticeBox = () => S.notice ? `<div class="notice">${esc(S.notice)}</div>` : '';

// Chips auf dem Runden-Screen: Weg bis zum Joker und wer die Krone hat
function chipRow() {
  const p = current(), n = pts(p), min = JK().minPoints;
  const jk = p.jokerUsed ? '<span class="tag">Joker schon benutzt</span>'
    : n >= min ? '<span class="tag free">Joker frei: Joker scannen</span>'
      : `<span class="tag"><span class="track"><span style="width:${n / min * 100}%"></span></span>${n}/${min} bis Joker</span>`;
  const cr = crownName() ? `<span class="tag gold">${CROWN}<span class="cut">${esc(crownName())} hat die Krone</span></span>` : '';
  return `<div class="tags">${jk}${cr}</div>`;
}

const testBar = () => TEST ? `<div class="test"><span>Test:</span>${DATA.specials.filter((x) => x.active !== false).map((x) =>
  `<button data-a="test" data-v="${x.id}">${esc(x.name.replace('!', ''))}</button>`).join('')}<button data-a="test" data-v="final">Finale</button></div>` : '';

function scoreList(highlight) {
  const min = JK().minPoints;
  return ranking().map((p, r) => `<div class="score ${highlight && r === 0 && pts(p) > 0 ? 'top' : ''}">
      <span class="pos">${r + 1}</span><span class="name">${esc(p.name)}</span>
      <span class="jk">${highlight ? '' : p.jokerUsed ? 'Joker benutzt' : pts(p) >= min ? 'Joker frei' : ''}</span>
      <b>${pts(p)}</b></div>`).join('');
}

// ---------- Ablauf ----------
function go(screen) { S.screen = screen; save(); render(); }

function startGame() {
  if (S.players.length < 2) return;
  S.startedAt = Date.now();
  S.lastSpecialAt = Date.now();
  S.nextSpecialIn = jitter();
  S.turn = 0; S.round = 1;
  S.players.forEach((p) => { p.pts = 0; p.jokerUsed = false; });
  S.crown = null; S.crownEvent = ''; S.over = false; S.boost = 0; S.notice = ''; S.last = {}; S.fstep = 0; S.res = null;
  newList();
  shuffleTo('round');
}

// Abstand der Specials skaliert mit der Spielzeit: 10 min ≈ alle 3 min, 20 min ≈ alle 6 min (≈ specialsPerGame pro Spiel)
function jitter() {
  const base = S.minutes * 60000 / ((DATA.specialsPerGame || 3) + 0.5);
  return base * (0.85 + Math.random() * 0.3);
}

function startFinal() { S.over = true; S.last = {}; S.fstep = 0; go('final'); }

function startSpecial(x) {
  S.special = { id: x.id, name: x.name, color: x.color, nfc: x.nfc || '', fuse: x.fuse || null, sound: x.sound || '', who: x.who || '', amount: x.amount || '', boost: x.boost || 0, text: fill(x.text, '') };
  S.playSound = true;
  S.bomb = null; S.bombScan = false;
  S.drank = x.who === 'Alle' ? S.players.map((_, i) => i) : [];
  S.lastSpecialAt = Date.now();
  S.nextSpecialIn = jitter();
}

function nextTurn() {
  // Wirkung des Specials auf die nächste Runde, mit Hinweis dort
  const sp = S.screen === 'special' ? S.special : null;
  S.boost = (sp && sp.boost) || 0;
  S.notice = S.boost ? `${sp.name.replace('!', '')}: Die höhere Menge ist bei allen Aufgaben schon eingerechnet.`
    : sp && sp.who === 'Alle' ? `${sp.name.replace('!', '')}: +${points(JK().specialPoints)} für alle, schon addiert.` : '';
  S.turn = (S.turn + 1) % S.players.length;
  // Zeit um: laufende Runde fertig spielen, Finale erst wenn alle gleich oft dran waren
  if (timeUp() && S.turn === 0) return startFinal();
  S.round += 1;
  const specials = DATA.specials.filter((x) => x.active !== false);
  if (S.screen !== 'special' && specials.length && Date.now() - S.lastSpecialAt >= S.nextSpecialIn) {
    startSpecial(rnd(specials));
    return shuffleTo('special');   // Special ersetzt die Runde
  }
  newList();
  shuffleTo('round');
}

function shuffleTo(target) {
  S.screen = 'shuffle'; save(); render();
  setTimeout(() => go(target), REDUCE ? 0 : SHUFFLE_MS);
}

// ---------- Screens ----------
const views = {
  start() {
    const run = running();
    return `<section class="screen">
      <div class="label">Würfel #${esc(DICE_ID)}</div>
      <div class="center">${DICE([[22, 22], [50, 22], [36, 36], [22, 50], [50, 50]])}
        <h1>${run ? 'Spiel läuft' : 'Kein Spiel aktiv'}</h1>
        <p class="muted">${run ? `${timeUp() ? 'Zeit um, letzte Runde' : 'Noch ' + clock()} · ${esc(current().name)} ist dran. Tippe auf „Weiterspielen“.` : 'Dieser Würfel ist bereit. Tippe auf „Spiel starten?“, das Spiel läuft komplett auf diesem Handy.'}</p>
        ${run ? `<div class="stack" style="gap:6px"><div class="sub">Punkte · Joker ab ${JK().minPoints}</div>${scoreList()}</div>` : ''}
      </div>
      ${run ? '<button class="btn" data-a="resume">Weiterspielen</button><button class="btn-ghost" data-a="reset">Neues Spiel</button>'
                : '<button class="btn" data-a="setup">Spiel starten?</button>'}
    </section>`;
  },
  setup() {
    const players = S.players.map((p, i) => `<div class="player">
        <span class="pos">${i + 1}</span><span class="name">${esc(p.name)}</span>
        <span class="duo">${['Schluck', 'Shot'].map((d) => `<button class="${p.drink === d ? 'sel' : ''}" aria-pressed="${p.drink === d}" data-a="drink" data-i="${i}" data-v="${d}">${d}</button>`).join('')}</span>
        <button class="icon" data-a="up" data-i="${i}" aria-label="${esc(p.name)} nach oben">${ICON_UP}</button>
        <button class="icon" data-a="del" data-i="${i}" aria-label="${esc(p.name)} entfernen">${ICON_X}</button>
      </div>`).join('');
    const mode = (id, name, desc) => `<button class="opt ${S.mode === id ? 'sel' : ''}" data-a="mode" data-v="${id}"><b>${name}</b><span>${desc}</span></button>`;
    const time = (m) => `<button class="seg ${S.minutes === m ? 'sel' : ''}" data-a="time" data-v="${m}">${m} min</button>`;
    return `<section class="screen">
      <div class="top"><h2>Neues Spiel</h2><span class="label">Würfel #${esc(DICE_ID)}</span></div>
      <p class="hint">Namen in Sitzreihenfolge eintragen, Getränk wählen, Modus und Zeit festlegen.</p>
      <div class="stack">
        ${players}
        <form class="add" data-a="add"><input name="n" maxlength="16" placeholder="Name" aria-label="Spielername" autocomplete="off"><button aria-label="Spieler hinzufügen">+</button></form>
      </div>
      <div class="stack"><div class="sub">Modus</div><div class="grid2">
        ${mode('kamikaze', 'Kamikaze', 'Nur würfeln, trinken, Specials')}${mode('party', 'Party', 'Länger, mit kurzen Trinkspielen')}
      </div></div>
      <div class="stack"><div class="sub">Spielzeit</div><div class="grid3">${[10, 15, 20].map(time).join('')}</div><p class="sub">Joker gibt es ab ${JK().minPoints} Punkten.</p></div>
      <button class="btn" data-a="start" ${S.players.length < 2 ? 'disabled style="opacity:.4"' : ''}>Los geht's</button>
    </section>`;
  },
  shuffle() {
    return `<section class="screen"><div class="center" style="align-items:center;text-align:center">
      <div class="spin">${DICE([[22, 22], [36, 36], [50, 50]])}</div>
      <p class="muted">Neue Aufgaben werden gemischt …</p>
      <h2>${esc(current().name)} ist dran</h2></div></section>`;
  },
  round() {
    const rows = S.list.map((t, i) => `<button class="task row-in" style="animation-delay:${i === 5 ? 900 : i * 90}ms" data-a="pick" data-i="${i}">
        <span class="n">${i + 1}</span><span class="t"><span class="tt">${esc(t.title || t.text)}</span><span class="ts">${esc(subText(t))}</span></span></button>`).join('');
    return `<section class="screen round">
      <div class="stack"><div class="top mid"><span class="sub" data-phase>${phase()}</span>
          <span class="right"><span class="clock" data-clock>${clockText()}</span><button class="menu" data-a="home" aria-label="Menü">${ICON_MENU}</button></span></div>
        <div class="bar"><div data-bar style="width:${progress()}%"></div></div></div>
      <div><h2 class="turn">${esc(current().name)} würfelt</h2><p class="hint" style="margin-top:6px">Würfeln, dann die Zahl antippen.</p></div>
      ${chipRow()}
      ${noticeBox()}
      <div class="stack" style="gap:8px">${rows}</div>
      ${testBar()}
    </section>`;
  },
  task() {
    const t = S.list[S.pick], oc = t.outcomes || [];
    const tiles = oc.map((o, i) => `<button class="outcome ${S.res === i ? 'sel' : ''}" aria-pressed="${S.res === i}" data-a="res" data-i="${i}"><span>${esc(o.if)}</span><b>${esc(withAmounts(o.then))}</b></button>`).join('');
    return `<section class="screen">
      <div class="top mid"><button class="back" data-a="wrong">${ICON_BACK}Falsche Zahl</button><span class="clock" data-clock style="font-size:18px">${clockText()}</span></div>
      <div class="lead">
        <div class="label">${esc(current().name)} hat eine ${S.pick + 1} gewürfelt</div>
        ${oc.length ? `<h1>${esc(t.head)}</h1>` : `${t.who ? `<h1 class="who">${esc(t.who)}</h1>` : ''}${t.unit ? `<div class="amount">${amountText(t)}</div>` : ''}`}
        <p class="desc">${esc(withAmounts(t.text))}</p>
        ${oc.length ? `<div class="stack" style="gap:8px"><p class="sub">Was ist passiert? Ergebnis antippen.</p>${tiles}</div>` : ''}
        ${t.timer ? `<button class="timer" data-a="timer" data-v="${t.timer}"><span data-timer>${t.timer}</span> s · Timer starten</button>` : ''}
      </div>
      ${S.boost ? noticeBox() : ''}
      ${crownBox()}
      ${drankChips(taskUnit())}
      <button class="btn cut" data-a="next" data-next>${esc(nextLabel())}</button>
    </section>`;
  },
  special() {
    const x = S.special;
    const ask = x.nfc === 'bombe';   // nur bei der Bombe steht fest, wer getrunken hat
    const waiting = ask && !(S.bomb && S.bomb.boom);   // Bombe tickt noch: kein „Fertig“
    return `<section class="screen special">
      <div class="label" style="color:rgba(255,255,255,.8)">Special</div>
      ${ask ? bombBody() : `<div class="center">
        ${x.id === 'x01' ? '<div class="alarm" aria-hidden="true"></div><div class="lamp" aria-hidden="true"></div>' : ''}
        <h1 style="font-size:52px">${esc(x.name)}</h1>
        ${x.amount ? `<div class="amount">Alle: ${esc(x.amount)}</div>` : ''}
        <p style="font-size:18px">${esc(withAmounts(x.text))}</p>
        ${x.who === 'Alle' ? `<p class="sub">+${points(JK().specialPoints)} für alle, wird automatisch addiert.</p>` : ''}
        ${x.sound ? '<button class="btn-ghost light" data-a="sound">Ton nochmal</button>' : ''}
      </div>`}
      ${waiting ? '' : `${ask ? drankChips(JK().specialPoints) : ''}<button class="btn cut" data-a="next" data-next style="color:${esc(x.color)}">${esc(nextLabel())}</button>`}
    </section>`;
  },
  // Finale: ein Screen pro Person, danach die Rangliste
  final() {
    const n = S.players.length, k = S.fstep || 0, last = S.last || {};
    const back = k > 0 ? `<button class="btn-ghost light cut" data-a="fback">Zurück zu ${esc(S.players[k - 1].name)}</button>` : '';
    if (k < n) {
      const p = S.players[k], q = S.players[k - 1];
      return `<section class="screen special">
        <div class="top mid"><span class="label" style="color:#FECDD3">Finale · ${k + 1} von ${n}</span>
          <span class="dots" aria-hidden="true">${S.players.map((_, i) => `<i class="${i <= k ? 'on' : ''}"></i>`).join('')}</span></div>
        <div class="center"><p>${k === 0 ? 'Die Zeit ist um. Jeder würfelt ein letztes Mal.' : 'Letzter Wurf'}</p>
          <h1 style="font-size:52px;overflow-wrap:anywhere">${esc(p.name)} würfelt</h1><p>Was ist gefallen? Antippen und trinken.</p></div>
        <div class="grid2">${[[1, '1–3'], [2, '4–6']].map(([u, z]) =>
          `<button class="throw ${last[k] === u ? 'sel' : ''}" data-a="last" data-v="${u}"><b>${z}</b><span>${amountText({ unit: u, who: p.name })}</span></button>`).join('')}</div>
        ${q ? `<div class="prev"><span class="cut">${esc(q.name)}</span><span>${last[k - 1] === 2 ? '4–6' : '1–3'} · +${points(last[k - 1] || 0)}</span></div>` : ''}
        ${back}
      </section>`;
    }
    const top = ranking(), best = pts(top[0]), win = top.filter((p) => pts(p) === best).map((p) => p.name);
    return `<section class="screen special">
      <div class="label" style="color:#FECDD3">Finale · Ergebnis</div>
      <div class="center"><p>${win.length > 1 ? 'Gleichstand' : 'Sieger'} mit ${best} ${best === 1 ? 'Punkt' : 'Punkten'}</p><h1 style="font-size:${win.length > 2 ? 36 : 56}px;overflow-wrap:anywhere">${esc(win.join(' & '))}</h1></div>
      <div class="stack" style="gap:6px"><div class="label" style="color:#FECDD3">Rangliste</div>${scoreList(true)}</div>
      ${back}
      <button class="btn" data-a="reset" style="color:var(--final)">Spiel beenden</button>
    </section>`;
  },
  joker() {
    const j = S.joker || {};
    const min = JK().minPoints;
    if (!running()) {
      return `<section class="screen"><div class="center"><div class="label">Joker</div><h1>Kein Spiel aktiv</h1>
        <p class="muted">Der Joker funktioniert nur während eines laufenden Spiels auf diesem Handy (Würfel #${esc(DICE_ID)}).</p></div>
        <button class="btn" data-a="jkback">Zurück</button></section>`;
    }
    if (j.step === 'done') {
      const by = S.players[j.by], to = S.players[j.to];
      return `<section class="screen special">
        <div class="label" style="color:rgba(255,255,255,.8)">Joker eingesetzt</div>
        <div class="center"><h1 style="font-size:48px">Joker!</h1>
          <p style="font-size:18px">${esc(by.name)} lässt ${esc(to.name)} trinken. Danach geht das Spiel normal weiter.</p>
          <h1 class="who">${esc(to.name)}</h1><div class="amount">${amountText({ unit: JK().unit, who: to.name })}</div></div>
        <button class="btn" data-a="jkback" style="color:${esc(JK().color)}">Zurück zum Spiel</button></section>`;
    }
    const pick = j.step === 'to';
    const rows = S.players.map((p, i) => {
      const n = pts(p), off = pick ? i === j.by : p.jokerUsed || n < min;
      const note = p.jokerUsed ? 'schon benutzt' : n >= min ? 'Joker frei' : `${n}/${min} Punkte`;
      return `<button class="jrow ${!pick && !off ? 'free' : ''}" data-a="${pick ? 'jkto' : 'jkby'}" data-i="${i}" ${off ? 'disabled' : ''}>
        <span class="tt cut">${esc(p.name)}</span>${pick ? `<span class="ts">${amountText({ unit: JK().unit, who: p.name })}</span>`
          : `<span class="ts">${note}</span>${p.jokerUsed ? '' : `<span class="track"><span style="width:${Math.min(100, n / min * 100)}%"></span></span>`}`}</button>`;
    }).join('');
    return `<section class="screen">
      <div class="top"><span class="label">Joker · 1× pro Spiel</span><span class="clock" data-clock style="font-size:18px">${clockText()}</span></div>
      <div><h2>${pick ? `Wen trifft es?` : 'Wer setzt den Joker ein?'}</h2>
        <p class="muted" style="margin-top:6px">${pick ? `${esc(S.players[j.by].name)}, tippe an, wer trinken muss.` : `Tippe auf deinen Namen. Jeder kann den Joker ab ${min} Punkten einmal pro Spiel setzen.`}</p></div>
      <div class="stack" style="gap:8px">${rows}</div>
      <button class="btn-ghost" data-a="${pick ? 'jkredo' : 'jkback'}">${pick ? 'Zurück' : 'Abbrechen'}</button>
    </section>`;
  }
};

// ---------- Krone (physisches Objekt, ohne NFC) ----------
const CROWN = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#F5A524" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z"/></svg>';
const crownName = () => (S.crown != null && S.players[S.crown] ? S.players[S.crown].name : '');
function crownBox() {
  if (S.crownEvent === 'new') return `<div class="crown-box">${CROWN}<div><b>6 gewürfelt: Nimm dir die Krone!</b><span>Trinkst du, trinkt jemand deiner Wahl mit. Bei der nächsten 6 wandert sie weiter.</span></div></div>`;
  if (S.crownEvent === 'keep') return `<div class="crown-box">${CROWN}<div><b>Wieder eine 6: Du behältst die Krone.</b></div></div>`;
  if (crownName()) return `<p class="sub">${esc(crownName())} hat die Krone und lässt bei jedem Trinken jemanden mittrinken.</p>`;
  return '';
}

// ---------- Töne (synthetisch, keine Audiodateien nötig) ----------
let AC = null;
function audio() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* nur iOS */ }
  try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state !== 'running') AC.resume().catch(() => {}); } catch (e) { AC = null; }
  return AC;
}
function tone(ac, { type = 'sine', f0, f1 = f0, t = 0, dur, vol = 0.4, lp = 0 }) {
  const o = ac.createOscillator(), g = ac.createGain(), start = ac.currentTime + t;
  o.type = type; o.frequency.setValueAtTime(f0, start); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, start + dur);
  g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(vol, start + 0.04); g.gain.setValueAtTime(vol, start + dur - 0.15);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  let node = o.connect(g);
  if (lp) { const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; node = g.connect(f); }
  node.connect(ac.destination); o.start(start); o.stop(start + dur + 0.05);
}
const SOUNDS = {
  // Schnapshorn: tiefer Horn-Akkord, viermal lang
  horn: (ac) => [0, 1.9, 3.8, 5.7].forEach((t) => [110, 138.6, 165].forEach((f) => tone(ac, { type: 'sawtooth', f0: f * 0.97, f1: f, t, dur: 1.7, vol: 0.18, lp: 900 }))),
  // U-Boot: Alarmsirene, viermal auf- und abschwellend (gleicher Takt wie das rote Licht: 1,6 s)
  uboot: (ac) => {
    const t0 = ac.currentTime + 0.05, n = 4, cyc = 1.6;
    const g = ac.createGain(), lp = ac.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1600;
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.22, t0 + 0.1);
    g.gain.setValueAtTime(0.22, t0 + n * cyc - 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t0 + n * cyc);
    lp.connect(g); g.connect(ac.destination);
    [['sawtooth', 1], ['square', 1.01]].forEach(([type, k]) => {
      const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(260 * k, t0);
      for (let c = 0; c < n; c++) {
        o.frequency.exponentialRampToValueAtTime(620 * k, t0 + (c + 0.5) * cyc);
        o.frequency.exponentialRampToValueAtTime(260 * k, t0 + (c + 1) * cyc);
      }
      o.connect(lp); o.start(t0); o.stop(t0 + n * cyc + 0.05);
    });
  },
  boom: (ac) => explosion(ac, ac.currentTime + 0.02)
};
// Explosion: Rauschen plus Druckwelle. Mitten betont, weil Handy-Lautsprecher tiefe Töne kaum wiedergeben
function explosion(ac, at) {
  const len = 2.4, buf = ac.createBuffer(1, Math.ceil(ac.sampleRate * len), ac.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const out = ac.createDynamicsCompressor(); out.connect(ac.destination);
  const n = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  n.buffer = buf; f.type = 'lowpass'; f.frequency.setValueAtTime(5000, at); f.frequency.exponentialRampToValueAtTime(250, at + len);
  g.gain.setValueAtTime(1, at); g.gain.exponentialRampToValueAtTime(0.001, at + len);
  n.connect(f); f.connect(g); g.connect(out); n.start(at);
  const o = ac.createOscillator(), og = ac.createGain();
  o.type = 'square'; o.frequency.setValueAtTime(420, at); o.frequency.exponentialRampToValueAtTime(60, at + 0.7);
  og.gain.setValueAtTime(0.7, at); og.gain.exponentialRampToValueAtTime(0.001, at + 0.9);
  o.connect(og); og.connect(out); o.start(at); o.stop(at + 1);
  return [n, o];
}
// Knall wird schon beim Zünden fest eingeplant. Das leise Ticken hält den Ton bis dahin wach.
let fuseFor = 0;
function planBoom() {
  const ac = audio(), end = S.bomb && S.bomb.endsAt;
  if (!ac || !end || S.bomb.boom || fuseFor === end) return;
  const plan = () => {
    const left = (end - Date.now()) / 1000;
    if (ac.state !== 'running' || left <= 0 || fuseFor === end) return;
    fuseFor = end;
    const at = ac.currentTime + left;
    for (let t = 0.3; t < left - 0.2; t += 1) tone(ac, { type: 'square', f0: 1100, t, dur: 0.2, vol: 0.03 });
    explosion(ac, at);
  };
  if (ac.state === 'running') plan(); else ac.resume().then(plan).catch(() => {});
}

const SOUND_MS = { horn: 7400, uboot: 6500 };
let soundUntil = 0;   // „Ton nochmal“ erst wieder, wenn der Ton durch ist (sonst überlagert er sich)
function play(name) {
  const ac = audio();
  if (!ac || !SOUNDS[name] || (SOUND_MS[name] && Date.now() < soundUntil)) return;
  if (SOUND_MS[name] && ac.state === 'running') soundUntil = Date.now() + SOUND_MS[name];
  SOUNDS[name](ac);
}

// ---------- Bombe (Kanonenkugel mit eigenem NFC-Tag) ----------
const BALL = '<svg class="ball" viewBox="0 0 150 150" fill="none" aria-hidden="true"><circle cx="70" cy="85" r="52" fill="#1C1917"/><circle cx="52" cy="66" r="12" fill="#44403C"/><path d="M104 46c8-10 16-14 26-12" stroke="#D6D3D1" stroke-width="5" stroke-linecap="round"/><circle class="spark" cx="132" cy="33" r="8" fill="#FDBA74"/></svg>';
function bombBody() {
  const b = S.bomb;
  // Nach dem Scan ist die Seite neu geladen: erst ein Tippen erlaubt dem Browser den Ton
  if (!b && S.bombScan) return `${BALL}<h1 style="font-size:52px">Kugel erkannt!</h1>
      <p style="font-size:18px">Tippe auf „Lunte zünden“ und gib die Kugel sofort weiter. Beim Knall trinkt, wer sie hält: ${both(2)}.</p>
      <div style="flex:1"></div><button class="btn ignite" data-a="bomb">Lunte zünden</button>`;
  if (!b) {
    const steps = ['Kugel ans Handy halten, dann auf „Lunte zünden“ tippen.', 'Kugel schnell reihum weitergeben. Das Handy bleibt liegen.', `Beim Knall trinkt, wer die Kugel hält: ${both(2)}.`];
    return `${BALL}<h1 style="font-size:52px">Bombe!</h1>
      <ol class="steps">${steps.map((t, i) => `<li><b>${i + 1}</b><span>${t}</span></li>`).join('')}</ol>
      <div style="flex:1"></div><button class="btn-ghost light" data-a="bomb">Keine Kugel da? Ohne Scan zünden</button>`;
  }
  if (!b.boom) return `<div class="center lit">${BALL}<h1>Die Lunte brennt!</h1><p style="font-size:18px">Kugel schnell reihum weitergeben. Das Handy bleibt liegen.</p><div class="fuse"></div></div>`;
  return `<div class="lead"><h1 style="font-size:52px">BUMM!</h1><p style="font-size:20px;font-weight:600">Wer die Kugel hält, trinkt ${both(2)}.</p></div>`;
}
function lightBomb() {
  const [a, b] = (S.special && S.special.fuse) || [20, 60];
  S.bomb = { endsAt: Date.now() + (a + Math.random() * (b - a)) * 1000, boom: false };
  S.bombScan = false;
  save(); render(); planBoom();
}
function boom() {
  S.bomb.boom = true; save(); render();
  if (navigator.vibrate) navigator.vibrate([300, 100, 600]);
  if (fuseFor !== S.bomb.endsAt) play('boom');   // Ersatz, falls der Knall nicht eingeplant werden konnte
}

// ---------- Bildschirm bleibt an, solange ein Spiel läuft ----------
let wake = null, wakeBusy = false;
async function keepAwake() {
  if (!running()) { if (wake) { wake.release().catch(() => {}); wake = null; } return; }
  if (wake || wakeBusy || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  wakeBusy = true;
  try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } catch (e) { /* nicht erlaubt, z. B. Stromsparmodus */ }
  wakeBusy = false;
}
document.addEventListener('visibilitychange', () => { if (S && DATA) keepAwake(); });

function render() {
  keepAwake();
  const bg = S.screen === 'special' ? (S.bomb && S.bomb.boom ? 'var(--final)' : S.special.color) : S.screen === 'final' ? 'var(--final)'
    : S.screen === 'joker' && S.joker && S.joker.step === 'done' ? JK().color : 'var(--bg)';
  app.style.background = bg;
  document.body.style.background = bg;
  app.innerHTML = views[S.screen] ? views[S.screen]() : views.start();
  if (S.screen === 'special' && S.playSound) { S.playSound = false; save(); if (S.special.sound) play(S.special.sound); }
}

// ---------- Eingaben ----------
app.addEventListener('click', (e) => {
  audio();   // erstes Tippen schaltet Ton frei (iOS/Chrome-Autoplay-Regel)
  if (S.screen === 'special' && S.bomb) planBoom();
  const el = e.target.closest('[data-a]');
  if (!el || el.tagName === 'FORM') return;
  const i = +el.dataset.i;
  switch (el.dataset.a) {
    case 'setup': go('setup'); break;
    case 'resume': go(S.list.length ? 'round' : 'setup'); break;
    case 'reset': {   // Auslosung merken, damit auch das nächste Spiel andere Aufgaben bringt
      const { players, bags, queue, played, minutes, mode } = S;
      S = Object.assign(fresh(), { players, bags, queue, played, minutes, mode }); go('setup'); break;
    }
    case 'drink': S.players[i].drink = el.dataset.v; go('setup'); break;
    case 'up': if (i > 0) { [S.players[i - 1], S.players[i]] = [S.players[i], S.players[i - 1]]; } go('setup'); break;
    case 'del': S.players.splice(i, 1); go('setup'); break;
    case 'mode': S.mode = el.dataset.v; go('setup'); break;
    case 'time': S.minutes = +el.dataset.v; go('setup'); break;
    case 'start': startGame(); break;
    case 'pick': {
      S.pick = i; S.res = null; S.prevCrown = S.crown; S.drank = S.list[i].open || (S.list[i].outcomes || []).length ? [] : preselect(S.list[i].who); stopTimer();
      // Krone: wer eine 6 würfelt, bekommt sie (bzw. behält sie)
      S.crownEvent = '';
      if (i === 5) { const me = S.turn % S.players.length; S.crownEvent = S.crown === me ? 'keep' : 'new'; S.crown = me; }
      go('task'); break;
    }
    case 'timer': runTimer(el, +el.dataset.v); break;
    case 'next':
      stopTimer();
      if (S.screen === 'task') (S.played = S.played || {})[S.list[S.pick].id] = 1;
      bookPoints(); nextTurn(); break;
    case 'drank': S.drank = S.drank.includes(i) ? S.drank.filter((x) => x !== i) : S.drank.concat(i); syncChips(); break;
    case 'all': S.drank = S.drank.length === S.players.length ? [] : S.players.map((_, k) => k); syncChips(); break;
    case 'wrong': stopTimer(); S.crown = S.prevCrown; S.crownEvent = ''; S.drank = []; S.res = null; go('round'); break;
    case 'res': {   // Ergebnis-Kachel: wählt vor, wer trinkt, und bestimmt die Punkte
      S.res = S.res === i ? null : i;
      S.drank = S.res == null ? [] : preselect(S.list[S.pick].outcomes[i].who);
      go('task'); break;
    }
    case 'last': {   // Finale: Wurf eintragen, beim Korrigieren zählt nur der neue
      const k = S.fstep, u = +el.dataset.v, p = S.players[k];
      p.pts = pts(p) - (S.last[k] || 0) + u; S.last[k] = u; S.fstep = k + 1; go('final'); break;
    }
    case 'fback': S.fstep = Math.max(0, S.fstep - 1); go('final'); break;
    case 'test': {
      if (el.dataset.v === 'final') { startFinal(); break; }
      startSpecial(DATA.specials.find((x) => x.id === el.dataset.v)); go('special'); break;
    }
    case 'jkby': S.joker.by = i; S.joker.step = 'to'; go('joker'); break;
    case 'jkredo': S.joker.step = 'by'; go('joker'); break;
    case 'jkto': {
      const by = S.players[S.joker.by], to = S.players[i];
      by.jokerUsed = true;
      to.pts = pts(to) + JK().unit;   // Getrunkenes zählt auch beim Joker
      S.joker.to = i; S.joker.step = 'done'; go('joker'); break;
    }
    case 'jkback': { const back = (S.joker && S.joker.back) || 'start'; S.joker = null; go(back); break; }
    case 'bomb': lightBomb(); break;
    case 'sound': play(S.special.sound); break;
    case 'home': go('start'); break;
  }
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = e.target.querySelector('input');
  const name = input.value.trim();
  if (name) { S.players.push({ name, drink: 'Schluck' }); go('setup'); app.querySelector('.add input').focus(); }
});

// Minispiel-Timer (nur Anzeige, wird nicht gespeichert)
let gameTimer = null;
function stopTimer() { clearInterval(gameTimer); gameTimer = null; }
function runTimer(btn, sec) {
  stopTimer();
  let left = sec;
  btn.classList.add('running');
  btn.innerHTML = `<span data-timer>${left}</span> s`;
  gameTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      stopTimer();
      btn.classList.remove('running'); btn.classList.add('done');
      btn.textContent = 'Zeit um!';
      if (navigator.vibrate) navigator.vibrate(400);
      return;
    }
    btn.innerHTML = `<span data-timer>${left}</span> s`;
  }, 1000);
}

function startTick() {
  clearInterval(tick);
  tick = setInterval(() => {
    if (!S.startedAt) return;
    if (S.screen === 'special' && S.bomb && !S.bomb.boom && Date.now() >= S.bomb.endsAt) return boom();
    const c = app.querySelector('[data-clock]'); if (c) c.textContent = clockText();
    const nx = app.querySelector('[data-next]'); if (nx) nx.textContent = nextLabel();
    const ph = app.querySelector('[data-phase]'); if (ph) ph.textContent = phase();
    const b = app.querySelector('[data-bar]'); if (b) b.style.width = progress() + '%';
  }, 1000);
}

// ---------- Start ----------
fetch('data/tasks.json', { cache: 'no-store' })
  .then((r) => r.json())
  .then((d) => {
    DATA = d;
    S = Object.assign(fresh(), load() || {});
    if (S.screen === 'shuffle') S.screen = 'round';
    // Erneuter Scan während eines Spiels: direkt weiter, ohne Menü
    // (auch nach Ablauf der Zeit, das Finale kommt erst nach „Erledigt“). Nur alte Spiele werden beendet.
    if (S.startedAt && remainingMs() <= -STALE_MS && S.screen !== 'start') S.screen = 'final';
    if (S.screen === 'final') S.over = true;
    // Joker-Tag gescannt: Joker-Ablauf über das laufende Spiel legen, danach zurück
    if (JOKER_SCAN) {
      history.replaceState(null, '', location.pathname + '?w=' + encodeURIComponent(DICE_ID) + (TEST ? '&test' : ''));
      if (S.screen !== 'joker') S.joker = { step: 'by', back: S.screen === 'final' ? 'final' : S.screen };
      S.screen = 'joker'; save();
    }
    // Kanonenkugel gescannt: zeigt „Lunte zünden“, wenn gerade das Bomben-Special läuft
    if (BOMB_SCAN) {
      history.replaceState(null, '', location.pathname + '?w=' + encodeURIComponent(DICE_ID) + (TEST ? '&test' : ''));
      if (S.screen === 'special' && S.special && S.special.nfc === 'bombe' && !S.bomb) { S.bombScan = true; save(); }
    }
    render();
    startTick();
  })
  .catch(() => { app.innerHTML = '<section class="screen"><h2>Aufgaben konnten nicht geladen werden.</h2><p class="muted">Seite über einen Webserver öffnen (nicht per Doppelklick), siehe README.</p></section>'; });

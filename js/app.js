// NFC-Würfel Trinkspiel – statische Web-App (kein Build, kein Server nötig)
// URL: index.html?w=07  → Würfel-ID 07. Spielstand liegt pro Würfel im localStorage.
'use strict';

const PARAMS = new URLSearchParams(location.search);
const JOKER_SCAN = PARAMS.has('joker');   // 2. Tag: ?w=07&joker
const BOMB_SCAN = PARAMS.has('bombe');    // 3. Tag (Kanonenkugel): ?w=07&bombe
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
const fresh = () => ({ screen: 'start', mode: 'party', minutes: 15, players: [], turn: 0, round: 0, list: [], pick: 0, special: null, startedAt: 0, lastSpecialAt: 0, nextSpecialIn: 0, drank: [], joker: null, crown: null, crownEvent: '', over: false, boost: 0, notice: '', last: {}, bags: {} });
const remainingMs = () => S.startedAt ? S.startedAt + S.minutes * 60000 - Date.now() : S.minutes * 60000;
const clock = () => { const s = Math.max(0, Math.ceil(remainingMs() / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const progress = () => Math.min(100, Math.max(0, 100 - remainingMs() / (S.minutes * 600)));
const current = () => S.players[S.turn % S.players.length];
const timeUp = () => S.startedAt && remainingMs() <= 0;
// Läuft bis zum Finale, auch wenn die Zeit um ist und die letzte Runde noch fertig gespielt wird
const running = () => S.startedAt && !S.over && remainingMs() > -STALE_MS && S.players.length;
const roundNo = () => Math.floor((S.round - 1) / S.players.length) + 1;   // Runde = alle waren einmal dran
const phase = () => timeUp() ? 'Zeit um · letzte Runde' : `${S.mode === 'party' ? 'Party' : 'Kamikaze'} · Runde ${roundNo()}`;
const points = (n) => `${n} Punkt${n === 1 ? '' : 'e'}`;
const JK = () => Object.assign({ minPoints: 5, unit: 2, specialPoints: 3, color: '#5B21B6' }, DATA.joker || {});
const pts = (p) => p.pts || 0;
const ranking = () => S.players.map((p, i) => ({ ...p, i })).sort((a, b) => pts(b) - pts(a));

const ICON_UP = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const ICON_X = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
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

function fill(text, n, other) {
  const me = current().name;
  other = other || pickOther();
  return text
    .replace(/\{Würfler\}/g, me)
    .replace(/\{Spieler\}/g, other)
    .replace(/\{Zahl\}/g, n)
    .replace(/\{Kategorie\}/g, () => nextExtra('Kategorie'))
    .replace(/\{Frage\}/g, () => nextExtra('Frage'))
    .replace(/\{NieSaetze\}/g, () => nextExtra('NieSaetze'));
}

function newList() {
  const pool = DATA.tasks.concat(DATA.insider || [])
    .filter((t) => t.active !== false && (!t.modes || t.modes.includes(S.mode)) && S.players.length >= (t.minPlayers || 2))
    // Doppelte Runde: nur einfache Aufgaben (E1), die dann mit der höheren Menge angezeigt werden
    .filter((t) => !S.boost || (t.unit === 1 && !/\bE[123]\b/.test(t.text)));
  const isE2 = (t) => t.unit === 2 || /E2/.test(t.text);
  const maxE2 = DATA.maxE2PerRound ?? 1;
  const picked = [];
  let e2 = 0;
  for (const t of shuffle(pool)) {
    if (picked.length === 6) break;
    if (isE2(t)) { if (e2 >= maxE2) continue; e2++; }
    picked.push(t);
  }
  // „Höher oder niedriger als {Zahl}“ nicht auf 1 oder 6, sonst ist die Antwort klar
  const z = picked.findIndex((t) => t.text.includes('als {Zahl}'));
  if (z === 0 || z === 5) { const m = 2 + Math.floor(Math.random() * 2); [picked[z], picked[m]] = [picked[m], picked[z]]; }
  S.list = picked.map((t, i) => {
    const other = pickOther();
    return { id: t.id, cat: t.cat, unit: S.boost || t.unit || 0, timer: t.timer || 0, open: !!t.open,
      text: fill(t.text, i + 1, other), who: fill(t.who || '', i + 1, other) };
  });
}

// Menge als Text: bei einer konkreten Person deren Getränk, sonst (oder wenn offen ist, wer trinkt) beide
const both = (unit) => `${DATA.units[unit].Schluck} / ${DATA.units[unit].Shot}`;
function amountText(t) {
  const p = !t.open && S.players.find((x) => x.name === t.who);
  return p ? DATA.units[t.unit][p.drink === 'Shot' ? 'Shot' : 'Schluck'] : both(t.unit);
}
// E1/E2 sind nur Kürzel in tasks.json, angezeigt wird immer die Menge
const withAmounts = (text) => String(text).replace(/\bE([123])\b/g, (_, u) => both(u));

// ---------- Punkte ----------
// Vorauswahl „Wer hat getrunken?“: eindeutige Person, „Alle“, „Alle außer X“. Sonst leer, wird angetippt.
function preselect(who) {
  const idx = (n) => S.players.findIndex((p) => p.name === n);
  const all = S.players.map((_, i) => i);
  if (!who) return [];
  if (who === 'Alle') return all;
  const m = who.match(/^Alle außer (.+)$/);
  if (m) return all.filter((i) => i !== idx(m[1]));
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
function bookPoints() {
  const per = S.screen === 'special' ? JK().specialPoints : S.screen === 'task' ? (S.list[S.pick].unit || 1) : 0;
  for (const i of S.drank) if (S.players[i]) S.players[i].pts = pts(S.players[i]) + per;
  S.drank = [];
}

function drankChips(per) {
  const chips = S.players.map((p, i) => `<button class="chip ${S.drank.includes(i) ? 'sel' : ''}" aria-pressed="${S.drank.includes(i)}" data-a="drank" data-i="${i}">${esc(p.name)}</button>`).join('');
  return `<div class="drank"><div class="top"><h3>Wer hat getrunken?</h3><span class="sub">+${points(per)}</span></div>
    <p class="sub">Alle antippen, die getrunken haben. Das gibt Punkte für den Joker.</p>
    <div class="chips">${chips}</div></div>`;
}

const noticeBox = () => S.notice ? `<div class="notice">${esc(S.notice)}</div>` : '';

// Balken auf dem Runden-Screen: wie weit ist es für den aktuellen Spieler bis zum Joker?
function jokerBar() {
  const p = current(), n = pts(p), min = JK().minPoints;
  const state = p.jokerUsed ? 'used' : n >= min ? 'free' : '';
  const text = p.jokerUsed ? 'Joker schon benutzt' : n >= min ? 'Joker frei: Joker scannen'
    : `Joker in ${min - n} ${min - n === 1 ? 'Punkt' : 'Punkten'}`;
  return `<div class="jbar ${state}"><div class="top"><span>${esc(p.name)}: ${points(n)}</span><span class="jt">${text}</span></div>
    <div class="track"><div style="width:${Math.min(100, n / min * 100)}%"></div></div></div>`;
}

function scoreList(highlight) {
  const min = JK().minPoints;
  return ranking().map((p, r) => `<div class="score ${highlight && r === 0 && pts(p) > 0 ? 'top' : ''}">
      <span class="pos">${r + 1}</span><span class="name">${esc(p.name)}</span>
      <span class="jk">${p.jokerUsed ? 'Joker benutzt' : pts(p) >= min ? 'Joker frei' : ''}</span>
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
  S.crown = null; S.crownEvent = ''; S.over = false; S.boost = 0; S.notice = ''; S.last = {};
  newList();
  shuffleTo('round');
}

// Abstand der Specials skaliert mit der Spielzeit: 10 min ≈ alle 3 min, 20 min ≈ alle 6 min (≈ specialsPerGame pro Spiel)
function jitter() {
  const base = S.minutes * 60000 / ((DATA.specialsPerGame || 3) + 0.5);
  return base * (0.85 + Math.random() * 0.3);
}

function nextTurn() {
  // Wirkung des Specials auf die nächste Runde, mit Hinweis dort
  const sp = S.screen === 'special' ? S.special : null;
  S.boost = (sp && sp.boost) || 0;
  S.notice = S.boost ? `${sp.name.replace('!', '')}: Die höhere Menge ist bei allen Aufgaben schon eingerechnet.`
    : sp && sp.who === 'Alle' ? `${sp.name.replace('!', '')}: +${points(JK().specialPoints)} für alle, schon addiert.` : '';
  S.turn = (S.turn + 1) % S.players.length;
  // Zeit um: laufende Runde fertig spielen, Finale erst wenn alle gleich oft dran waren
  if (timeUp() && S.turn === 0) { S.over = true; return go('final'); }
  S.round += 1;
  const specials = DATA.specials.filter((x) => x.active !== false);
  if (S.screen !== 'special' && specials.length && Date.now() - S.lastSpecialAt >= S.nextSpecialIn) {
    const x = rnd(specials);
    S.special = { id: x.id, name: x.name, color: x.color, nfc: x.nfc || '', fuse: x.fuse || null, sound: x.sound || '', who: x.who || '', amount: x.amount || '', boost: x.boost || 0, text: fill(x.text, '') };
    S.playSound = true;
    S.bomb = null;
    S.drank = x.who === 'Alle' ? S.players.map((_, i) => i) : [];
    S.lastSpecialAt = Date.now();
    S.nextSpecialIn = jitter();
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
        <button class="drink" data-a="drink" data-i="${i}">${p.drink}</button>
        <button class="icon" data-a="up" data-i="${i}" aria-label="${esc(p.name)} nach oben">${ICON_UP}</button>
        <button class="icon" data-a="del" data-i="${i}" aria-label="${esc(p.name)} entfernen">${ICON_X}</button>
      </div>`).join('');
    const mode = (id, name, desc) => `<button class="opt ${S.mode === id ? 'sel' : ''}" data-a="mode" data-v="${id}"><b>${name}</b><span>${desc}</span></button>`;
    const time = (m) => `<button class="seg ${S.minutes === m ? 'sel' : ''}" data-a="time" data-v="${m}">${m} min</button>`;
    return `<section class="screen">
      <div class="top"><h2>Neues Spiel</h2><span class="label">Würfel #${esc(DICE_ID)}</span></div>
      <p class="hint">Namen in Sitzreihenfolge eintragen, Getränk wählen, Modus und Zeit festlegen.</p>
      <div class="stack"><div class="sub">Spieler in Würfel-Reihenfolge · Getränk antippen zum Wechseln</div>
        ${players}
        <form class="add" data-a="add"><input name="n" maxlength="16" placeholder="Name" aria-label="Spielername" autocomplete="off"><button aria-label="Spieler hinzufügen">+</button></form>
      </div>
      <div class="stack"><div class="sub">Modus</div><div class="grid2">
        ${mode('kamikaze', 'Kamikaze', 'Nur würfeln, trinken, Specials')}${mode('party', 'Party', 'Länger, mit kurzen Trinkspielen')}
      </div></div>
      <div class="stack"><div class="sub">Spielzeit</div><div class="grid3">${[10, 15, 20].map(time).join('')}</div></div>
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
        <span class="n">${i + 1}</span><span class="t"><span>${esc(withAmounts(t.text))}</span>${t.unit ? `<span class="amt">${amountText(t)}</span>` : ''}</span></button>`).join('');
    return `<section class="screen">
      <div class="stack"><div class="top"><span class="sub" data-phase>${phase()}</span><span class="clock" data-clock>${clock()}</span></div>
        <div class="bar"><div data-bar style="width:${progress()}%"></div></div></div>
      ${noticeBox()}
      ${crownLine()}
      <div><div class="sub">Am Würfel</div><h2 style="margin-top:4px">${esc(current().name)} würfelt</h2><p class="hint" style="margin-top:6px">Würfeln, dann die gewürfelte Zahl antippen.</p>${jokerBar()}</div>
      <div class="stack" style="gap:8px">${rows}</div>
      <button class="btn-ghost" data-a="home">Menü</button>
    </section>`;
  },
  task() {
    const t = S.list[S.pick];
    return `<section class="screen">
      <div class="top"><span class="sub">${esc(current().name)} hat eine ${S.pick + 1} gewürfelt</span><span class="clock" data-clock style="font-size:18px">${clock()}</span></div>
      <div class="lead">
        ${t.who ? `<h1 class="who">${esc(t.who)}</h1>` : ''}
        ${t.unit ? `<div class="amount">${amountText(t)}</div>` : ''}
        <p class="desc">${esc(withAmounts(t.text))}</p>
        ${t.timer ? `<button class="timer" data-a="timer" data-v="${t.timer}"><span data-timer>${t.timer}</span> s · Timer starten</button>` : ''}
      </div>
      ${S.boost ? noticeBox() : ''}
      ${crownBox()}
      ${drankChips(t.unit || 1)}
      <button class="btn" data-a="next">Erledigt · Würfel weitergeben</button>
    </section>`;
  },
  special() {
    const x = S.special;
    const ask = x.nfc === 'bombe';   // nur bei der Bombe steht fest, wer getrunken hat
    const waiting = x.nfc === 'bombe' && !(S.bomb && S.bomb.boom);   // Bombe tickt noch: kein „Erledigt“
    return `<section class="screen special">
      <div class="label" style="color:rgba(255,255,255,.8)">Special-Event · ${esc(current().name)} ist dran</div>
      <div class="${ask && !waiting ? 'lead' : 'center'}">
        ${x.id === 'x01' ? '<div class="alarm" aria-hidden="true"></div><div class="lamp" aria-hidden="true"></div>' : ''}
        <h1 style="font-size:48px">${esc(x.nfc === 'bombe' && S.bomb && S.bomb.boom ? 'BUMM!' : x.name)}</h1>
        ${x.amount ? `<div class="amount">Alle: ${esc(x.amount)}</div>` : ''}
        ${x.nfc === 'bombe' ? bombBody(x) : `<p style="font-size:18px">${esc(withAmounts(x.text))}</p>`}
        ${x.who === 'Alle' ? `<p class="sub">+${points(JK().specialPoints)} für alle, wird automatisch addiert.</p>` : ''}
        ${x.sound ? '<button class="btn-ghost" data-a="sound" style="color:#fff;border-color:rgba(255,255,255,.5)">Ton nochmal</button>' : ''}
      </div>
      ${waiting || !ask ? '' : drankChips(JK().specialPoints)}
      ${waiting ? '' : `<button class="btn" data-a="next" style="color:${esc(x.color)}">Erledigt · Würfel weitergeben</button>`}
    </section>`;
  },
  final() {
    return `<section class="screen special">
      <div class="label" style="color:#FECDD3">00:00 · Zeit ist um</div>
      <div class="center"><h1 style="font-size:64px">Finale</h1>
        <p style="font-size:20px;font-weight:500">${esc(withAmounts(DATA.finale))}</p></div>
      <div class="stack"><h3>Was wurde gewürfelt?</h3><p class="sub">Bei jedem antippen, die letzten Schlücke zählen für die Rangliste.</p>
        ${S.players.map((p, i) => `<div class="last"><span class="name">${esc(p.name)}</span>${[[1, '1–3'], [2, '4–6']].map(([u, z]) =>
          `<button class="chip ${(S.last || {})[i] === u ? 'sel' : ''}" aria-pressed="${(S.last || {})[i] === u}" data-a="last" data-i="${i}" data-v="${u}"><b>${z}</b><span>${amountText({ unit: u, who: p.name })}</span></button>`).join('')}</div>`).join('')}
      </div>
      <div class="stack" style="gap:6px"><div class="label" style="color:#FECDD3">Rangliste</div>${scoreList(true)}</div>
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
      let off = '', note = '';
      if (pick) { off = i === j.by ? 'disabled' : ''; }
      else if (p.jokerUsed) { off = 'disabled'; note = 'schon benutzt'; }
      else if (pts(p) < min) { off = 'disabled'; note = `noch ${min - pts(p)} Punkt${min - pts(p) === 1 ? '' : 'e'}`; }
      return `<button class="task" data-a="${pick ? 'jkto' : 'jkby'}" data-i="${i}" ${off} style="${off ? 'opacity:.4' : ''}">
        <span class="n">${pts(p)}</span><span class="t"><span>${esc(p.name)}</span><span>${note.toUpperCase()}</span></span></button>`;
    }).join('');
    return `<section class="screen">
      <div class="top"><span class="label">Joker · 1× pro Spiel</span><span class="clock" data-clock style="font-size:18px">${clock()}</span></div>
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
function crownLine() {
  return crownName() ? `<div class="crown-line">${CROWN}<span>${esc(crownName())} hat die Krone</span></div>` : '';
}
function crownBox() {
  if (S.crownEvent === 'new') return `<div class="crown-box">${CROWN}<div><b>6 gewürfelt: Nimm dir die Krone!</b><span>Solange du sie hast, muss jedes Mal, wenn du trinkst, jemand deiner Wahl mittrinken. Die Krone wandert erst weiter, wenn jemand anderes eine 6 würfelt.</span></div></div>`;
  if (S.crownEvent === 'keep') return `<div class="crown-box">${CROWN}<div><b>Wieder eine 6: Du behältst die Krone.</b></div></div>`;
  if (crownName()) return `<p class="sub">${esc(crownName())} hat die Krone: Trinkt ${esc(crownName())}, wählt er/sie jemanden, der mittrinkt.</p>`;
  return '';
}

// ---------- Töne (synthetisch, keine Audiodateien nötig) ----------
let AC = null;
function audio() {
  try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { AC = null; }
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
  boom: (ac) => tone(ac, { type: 'sawtooth', f0: 180, f1: 40, dur: 0.9, vol: 0.6 })
};
const SOUND_MS = { horn: 7400, uboot: 6500 };
let soundUntil = 0;   // „Ton nochmal“ erst wieder, wenn der Ton durch ist (sonst überlagert er sich)
function play(name) {
  const ac = audio();
  if (!ac || !SOUNDS[name] || (SOUND_MS[name] && Date.now() < soundUntil)) return;
  if (SOUND_MS[name] && ac.state === 'running') soundUntil = Date.now() + SOUND_MS[name];
  SOUNDS[name](ac);
}

// ---------- Bombe (Kanonenkugel mit eigenem NFC-Tag) ----------
function bombBody(x) {
  const b = S.bomb;
  if (!b) return `<p style="font-size:18px">${esc(withAmounts(x.text))}</p>
      <p style="color:rgba(255,255,255,.8)">Kugel scannen startet die Lunte. Die Zeit bleibt geheim.</p>
      <button class="btn-ghost" data-a="bomb" style="color:#fff;border-color:rgba(255,255,255,.5)">Ohne Scan zünden</button>`;
  if (!b.boom) return `<div class="fuse" aria-label="Lunte brennt"></div><p style="font-size:20px;font-weight:600">Die Lunte brennt … weitergeben!</p>`;
  return `<p style="font-size:20px;font-weight:600">Wer die Kugel hält, trinkt ${withAmounts('E2')}.</p>`;
}
function lightBomb() {
  const [a, b] = (S.special && S.special.fuse) || [20, 60];
  S.bomb = { endsAt: Date.now() + (a + Math.random() * (b - a)) * 1000, boom: false };
  save(); render();
}
function boom() {
  S.bomb.boom = true; save(); render();
  if (navigator.vibrate) navigator.vibrate([300, 100, 600]);
  play('boom');   // Browser erlauben Ton evtl. erst nach einem Tippen
}

function render() {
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
  const el = e.target.closest('[data-a]');
  if (!el || el.tagName === 'FORM') return;
  const i = +el.dataset.i;
  switch (el.dataset.a) {
    case 'setup': go('setup'); break;
    case 'resume': go(S.list.length ? 'round' : 'setup'); break;
    case 'reset': { const keep = S.players; S = fresh(); S.players = keep; go('setup'); break; }
    case 'drink': S.players[i].drink = S.players[i].drink === 'Shot' ? 'Schluck' : 'Shot'; go('setup'); break;
    case 'up': if (i > 0) { [S.players[i - 1], S.players[i]] = [S.players[i], S.players[i - 1]]; } go('setup'); break;
    case 'del': S.players.splice(i, 1); go('setup'); break;
    case 'mode': S.mode = el.dataset.v; go('setup'); break;
    case 'time': S.minutes = +el.dataset.v; go('setup'); break;
    case 'start': startGame(); break;
    case 'pick': {
      S.pick = i; S.drank = S.list[i].open ? [] : preselect(S.list[i].who); stopTimer();
      // Krone: wer eine 6 würfelt, bekommt sie (bzw. behält sie)
      S.crownEvent = '';
      if (i === 5) { const me = S.turn % S.players.length; S.crownEvent = S.crown === me ? 'keep' : 'new'; S.crown = me; }
      go('task'); break;
    }
    case 'timer': runTimer(el, +el.dataset.v); break;
    case 'next': stopTimer(); bookPoints(); nextTurn(); break;
    case 'drank': S.drank = S.drank.includes(i) ? S.drank.filter((x) => x !== i) : S.drank.concat(i);
      // nur den Button umschalten: ein laufender Minispiel-Timer bleibt erhalten
      el.classList.toggle('sel', S.drank.includes(i)); el.setAttribute('aria-pressed', S.drank.includes(i)); save(); break;
    case 'last': {   // Finale: letzter Wurf, erneutes Antippen nimmt ihn zurück
      const u = +el.dataset.v, old = (S.last = S.last || {})[i] || 0, now = old === u ? 0 : u;
      S.players[i].pts = pts(S.players[i]) - old + now; S.last[i] = now; go('final'); break;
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
    const c = app.querySelector('[data-clock]'); if (c) c.textContent = clock();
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
      history.replaceState(null, '', location.pathname + '?w=' + encodeURIComponent(DICE_ID));
      if (S.screen !== 'joker') S.joker = { step: 'by', back: S.screen === 'final' ? 'final' : S.screen };
      S.screen = 'joker'; save();
    }
    // Kanonenkugel gescannt: zündet die Bombe, wenn gerade das Bomben-Special läuft
    if (BOMB_SCAN) {
      history.replaceState(null, '', location.pathname + '?w=' + encodeURIComponent(DICE_ID));
      if (S.screen === 'special' && S.special && S.special.nfc === 'bombe' && !S.bomb) { lightBomb(); startTick(); return; }
    }
    render();
    startTick();
  })
  .catch(() => { app.innerHTML = '<section class="screen"><h2>Aufgaben konnten nicht geladen werden.</h2><p class="muted">Seite über einen Webserver öffnen (nicht per Doppelklick), siehe README.</p></section>'; });

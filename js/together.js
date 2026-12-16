// Two people (or more) solving one grid at the same time, through Louie's Firebase project
// hearts-659fc (the card games' project; anonymous sign-in, Realtime Database).
// A room lives at /tables/xw-CODE (the existing rules already let signed-in players use
// /tables/*; the lowercase "xw-" keeps it apart from the card games' upper-case codes):
//   meta    { kind: 'crossword', puzzle, created }
//   cells   { i: { v: letter, p: pencil, r: revealed, b: marked wrong } }   (empty squares absent)
//   clock   { base: seconds, at: server ms when it started running, or null when paused }
//   people  { uid: { name, color, cur, dir } }   removed by Firebase when that browser drops
import { firebaseConfig } from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const X = window.XW;
const COLORS = ['#1f5fd1', '#0a8f5a', '#e07b00', '#8a3ffc', '#00838f', '#c2185b'];
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';           // no I or O
const $ = (id) => document.getElementById(id);
const code = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z]/g, '');
const stored = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const store = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

let fb = null;        // { db, D, uid }
let base = '';        // database path of the room
let offset = 0;       // server clock − this clock, ms
let clock = { base: 0, at: null };
let people = {};
let me = { name: '', color: COLORS[0] };
let lastCursor = '';

async function connect() {
  if (fb) return fb;
  const [appMod, A, D] = await Promise.all([
    import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-database.js'),
  ]);
  const app = appMod.initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  await auth.authStateReady();
  if (!auth.currentUser) await A.signInAnonymously(auth);
  fb = { db: D.getDatabase(app), D, uid: auth.currentUser.uid };
  return fb;
}
const ref = (path) => fb.D.ref(fb.db, base + (path ? '/' + path : ''));

// ---------- the little dialog ----------
const dlg = document.createElement('div');
dlg.className = 'overlay'; dlg.id = 'xwDlg';
dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
dlg.innerHTML = '<div class="card"><div class="stamp" id="xwStamp">play together</div><h3 id="xwTitle"></h3><div id="xwBody"></div></div>';
document.body.appendChild(dlg);
function dialog(title, html, stamp = 'play together') {
  $('xwTitle').textContent = title; $('xwStamp').textContent = stamp; $('xwBody').innerHTML = html;
  dlg.classList.add('on');
  const f = dlg.querySelector('input, button'); if (f) f.focus();
}
const closeDialog = () => dlg.classList.remove('on');
dlg.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeDialog(); });

function defaultName() {
  const q = new URLSearchParams(location.search).get('name'); if (q) return cleanName(q);
  if (stored('xw.name')) return stored('xw.name');
  try { const a = JSON.parse(localStorage.getItem('cards.account')); if (a && a.name) return a.name; } catch {}
  return '';
}
const cleanName = (s) => String(s || '').trim().slice(0, 20);

// ---------- start / join ----------
const btn = $('together');
btn.hidden = false;
btn.addEventListener('click', () => {
  dialog('Solve with a friend',
    '<p>Start a room and send the link. Everyone in the room fills in the same grid, and you can see where each other is working.</p>' +
    '<input id="xwName" maxlength="20" placeholder="Your name" aria-label="Your name" value="">' +
    '<div class="row2"><button class="btn" id="xwStart">Start a room</button><button class="btn" id="xwCancel">Cancel</button></div>' +
    '<p style="margin:16px 0 8px">Have a room code?</p>' +
    '<input id="xwCode" maxlength="4" placeholder="Room code" aria-label="Room code" style="text-transform:uppercase">' +
    '<div class="row2"><button class="btn" id="xwJoin">Join</button></div><p id="xwErr" style="color:var(--bad);margin:10px 0 0"></p>');
  $('xwName').value = defaultName();
  $('xwCancel').onclick = closeDialog;
  $('xwStart').onclick = () => go(() => start());
  $('xwJoin').onclick = () => go(() => join(($('xwCode').value || '').toUpperCase().replace(/[^A-Z]/g, '')));
  $('xwCode').onkeydown = (ev) => { if (ev.key === 'Enter') $('xwJoin').click(); };
});
async function go(fn) {
  const name = cleanName($('xwName').value);
  if (!name) { $('xwErr').textContent = 'Type your name first.'; $('xwName').focus(); return; }
  me.name = name; store('xw.name', name);
  $('xwErr').textContent = 'Connecting…';
  try { await fn(); } catch (e) { $('xwErr').textContent = e.message || String(e); }
}

async function start() {
  await connect();
  for (let tries = 0; tries < 20; tries++) {
    const code = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
    base = 'tables/xw-' + code;
    const r = await fb.D.runTransaction(ref('meta'), (m) => (m ? undefined : { kind: 'crossword', puzzle: X.P.id, created: Date.now() }));
    if (!r.committed) continue;
    // The room starts from what this browser had already filled in.
    const cells = {};
    for (const x of X.cells) if (!x.blk && x.val) cells[x.i] = pack(x);
    await fb.D.update(ref(''), { cells, clock: { base: X.secs, at: fb.D.serverTimestamp() } });
    return enter(code, true);
  }
  throw new Error('Could not make a room code — try again.');
}

async function join(code) {
  if (code.length !== 4) throw new Error('A room code is 4 letters.');
  await connect();
  base = 'tables/xw-' + code;
  const meta = (await fb.D.get(ref('meta'))).val();
  if (!meta || meta.kind !== 'crossword') throw new Error(`There's no room ${code}.`);
  if (meta.puzzle !== X.P.id) throw new Error(`Room ${code} is for a different puzzle.`);
  return enter(code, false);
}

// ---------- in the room ----------
const pack = (x) => {
  const o = { v: x.val };
  if (x.pen) o.p = 1; if (x.rev) o.r = 1; if (x.bad) o.b = 1;
  return o;
};
const serverNow = () => Date.now() + offset;
const clockSecs = () => Math.max(0, Math.floor(clock.base + (clock.at ? (serverNow() - clock.at) / 1000 : 0)));

async function enter(code, created) {
  closeDialog();
  const url = location.origin + location.pathname + '?room=' + code;
  history.replaceState(null, '', url);
  store('xw.lastRoom', code);
  const { D, uid } = fb;

  // my colour: the first one nobody else in the room has
  const others = (await D.get(ref('people'))).val() || {};
  const taken = Object.entries(others).filter(([u]) => u !== uid).map(([, p]) => p.color);
  me.color = COLORS.find((c) => !taken.includes(c)) || COLORS[Object.keys(others).length % COLORS.length];

  X.hooks.room = true;
  X.done = false;
  for (const x of X.cells) if (!x.blk) { x.val = ''; x.pen = false; x.rev = false; x.bad = false; }

  X.hooks.cells = (list) => {
    const up = {};
    for (const i of list) { const x = X.cells[i]; if (!x.blk) up[i] = x.val ? pack(x) : null; }
    D.update(ref('cells'), up);
  };
  X.hooks.cursor = (cur, dir) => {
    const k = cur + dir; if (k === lastCursor) return; lastCursor = k;
    D.update(ref('people/' + uid), { cur, dir });
  };
  X.hooks.pause = (p) => {
    const now = clockSecs();
    D.set(ref('clock'), p ? { base: now, at: null } : { base: now, at: D.serverTimestamp() });
  };
  X.hooks.clock = (what) => {
    if (what === 'reset') { D.set(ref('clock'), { base: 0, at: D.serverTimestamp() }); return 0; }
    return clockSecs();
  };

  D.onValue(D.ref(fb.db, '.info/serverTimeOffset'), (s) => { offset = s.val() || 0; });
  // Be in the room whenever connected; Firebase removes me the moment this browser drops.
  D.onValue(D.ref(fb.db, '.info/connected'), (s) => {
    if (!s.val()) return;
    D.onDisconnect(ref('people/' + uid)).remove();
    D.set(ref('people/' + uid), { name: me.name, color: me.color, cur: X.cur, dir: X.dir });
    lastCursor = X.cur + X.dir;
  });

  D.onValue(ref('cells'), (s) => {
    const all = s.val() || {};
    let empty = false;
    for (const x of X.cells) {
      if (x.blk) continue;
      const c = all[x.i];
      x.val = c ? c.v || '' : ''; x.pen = !!(c && c.p); x.rev = !!(c && c.r); x.bad = !!(c && c.b);
      if (!x.val) empty = true;
    }
    if (empty && X.done) X.done = false;
    for (const x of X.cells) X.paintCell(x);
    X.highlight();
    if (!X.done) X.check(true);
  });
  D.onValue(ref('clock'), (s) => {
    clock = s.val() || { base: 0, at: null };
    const paused = !clock.at;
    if (paused === X.running) X.setPaused(paused, true);
    if (!X.done) { X.secs = clockSecs(); $('timer').textContent = X.fmt(X.secs); }
  });
  D.onValue(ref('people'), (s) => { people = s.val() || {}; drawPeople(); });

  roomBar(code, url);
  if (created) shareDialog(code, url);
}

function drawPeople() {
  for (const e of document.querySelectorAll('.cell.peer, .cell.peerword')) { e.classList.remove('peer', 'peerword'); e.style.removeProperty('--pc'); }
  for (const [u, p] of Object.entries(people)) {
    if (u === fb.uid || !p.name || p.cur == null || !X.el[p.cur]) continue;
    const e = (X.entryOf[p.dir] || {})[p.cur];
    if (e) for (const i of e.cells) { X.el[i].classList.add('peerword'); X.el[i].style.setProperty('--pc', p.color); }
    X.el[p.cur].classList.add('peer'); X.el[p.cur].style.setProperty('--pc', p.color);
  }
  const list = $('xwPeople'); if (!list) return;
  list.textContent = '';
  const add = (p, you) => {
    const c = document.createElement('span'); c.className = 'chip'; c.style.setProperty('--pc', p.color);
    const dot = document.createElement('i'); c.appendChild(dot);
    c.appendChild(document.createTextNode(p.name + (you ? ' (you)' : '')));
    list.appendChild(c);
  };
  add(me, true);
  for (const [u, p] of Object.entries(people)) if (u !== fb.uid && p.name) add(p, false);
  if (Object.keys(people).filter((u) => u !== fb.uid).length === 0) {
    const w = document.createElement('span'); w.style.color = 'var(--soft)'; w.textContent = 'Waiting for someone to join…'; list.appendChild(w);
  }
}

function roomBar(code, url) {
  btn.hidden = true;
  const bar = $('room');
  bar.classList.add('on');
  bar.innerHTML = '<b>Playing together</b><span class="code">Room ' + code + '</span>' +
    '<button class="btn" id="xwCopy">Copy link</button><span id="xwPeople" style="display:flex;gap:14px;flex-wrap:wrap"></span>' +
    '<span class="spacer"></span><button class="btn" id="xwLeave">Leave room</button>';
  $('xwCopy').onclick = () => copy(url, $('xwCopy'));
  $('xwLeave').onclick = () => { store('xw.lastRoom', ''); location.href = location.pathname; };
  drawPeople();
}

function shareDialog(code, url) {
  dialog('Room ' + code, '<p>Send this link to whoever you want to solve with:</p>' +
    '<input id="xwUrl" readonly aria-label="Room link">' +
    '<div class="row2"><button class="btn" id="xwCopy2">Copy link</button><button class="btn" id="xwOk">Start solving</button></div>', 'room open');
  $('xwUrl').value = url;
  $('xwUrl').onclick = () => $('xwUrl').select();
  $('xwCopy2').onclick = () => copy(url, $('xwCopy2'));
  $('xwOk').onclick = closeDialog;
}

async function copy(text, b) {
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copied!'; }
  catch { b.textContent = 'Select the link and copy it'; }
  setTimeout(() => { b.textContent = 'Copy link'; }, 2000);
}

// ---------- opened from a room link ----------
if (code) {
  const name = defaultName();
  const tryJoin = async () => {
    try { await join(code); } catch (e) {
      dialog('Can’t join', '<p>' + String(e.message || e).replace(/[<>&]/g, '') + '</p><div class="row2"><button class="btn" id="xwSolo">Solve on my own</button></div>', 'oops');
      $('xwSolo').onclick = () => { location.href = location.pathname; };
    }
  };
  if (name) { me.name = name; tryJoin(); }
  else {
    dialog('Join room ' + code, '<p>What should the others see you as?</p><input id="xwName" maxlength="20" placeholder="Your name" aria-label="Your name">' +
      '<div class="row2"><button class="btn" id="xwGo">Join</button></div><p id="xwErr" style="color:var(--bad);margin:10px 0 0"></p>');
    const goJoin = () => go(() => join(code));
    $('xwGo').onclick = goJoin;
    $('xwName').onkeydown = (ev) => { if (ev.key === 'Enter') goJoin(); };
  }
}

/* AMAS Foundation · N.O.P.A.W 2.0 · staff dashboard */
'use strict';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = (n, c = '') => `<svg class="ic ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const TZ = 'Africa/Lagos';
const fmtDate = d => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: TZ }) : '');
const fmtClock = d => (d ? new Date(d).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }) : '');
const fmtTime = d => (d ? `${fmtDate(d)}, ${fmtClock(d)}` : '');
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
const hue = n => [...String(n)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const avatar = (name, cls = '') => `<span class="avatar ${cls}" style="--h:${hue(name)}" aria-hidden="true">${esc(initials(name))}</span>`;
const sameDay = (a, b) => fmtDate(a) === fmtDate(b);
const digits = s => String(s).replace(/\D/g, '');

const AGES = ['12 & below', '13-20', '21-35', '36-50', '51 & above'];
const SOURCES = ['WhatsApp', 'Instagram', 'Facebook', 'TikTok', 'YouTube', 'X (Twitter)', 'Friend or family', 'Church', 'Flyer or poster', 'Radio or TV', 'Other'];
const PERMS = {
  scan: ['Scan passes', 'Use the camera scanner and check guests in.'],
  view: ['View registrants', 'See the list, filters and charts (includes contact details).'],
  export: ['Download data', 'Export CSV, Excel or JSON, and print the list.'],
  manage: ['Manage passes', 'Import people, undo check-ins and resend pass emails.'],
  delete: ['Delete registrations', 'Permanently remove a registration.'],
  audit: ['View activity log', 'See who did what, and when.'],
};
const ROLES = {
  'super-admin': ['Full access, including managing the team.', Object.keys(PERMS)],
  admin: ['Runs the event: scan, view, export and manage passes.', ['scan', 'view', 'export', 'manage']],
  scanner: ['Door staff: can only scan passes.', ['scan']],
  viewer: ['Read-only: numbers and the registrant list.', ['view']],
};
const ACTIONS = {
  login: 'Signed in', 'login-failed': 'Failed sign-in', 'password-changed': 'Changed password', 'check-in': 'Checked in',
  'scan-already-used': 'Scan: already used', 'scan-invalid': 'Scan: invalid', 'check-in-undone': 'Undid check-in', 'pass-resent': 'Resent pass',
  'registration-deleted': 'Deleted registration', export: 'Downloaded data', import: 'Imported people','user-created': 'Added team member', 'user-updated': 'Edited team member', 'user-removed': 'Removed team member',
};
const EVENT_START = Date.UTC(2026, 11, 11, 18, 0), EVENT_END = EVENT_START + 4 * 3600e3; // 7 PM Lagos
const roleLabel = r => ({ 'super-admin': 'Super admin', admin: 'Admin', scanner: 'Scanner', viewer: 'Viewer' })[r] || r;

let me = null;
const can = p => !!me && (me.role === 'super-admin' || me.perms.includes(p));

/* ---------- network ---------- */
async function req(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, { method, headers: { 'X-Requested-With': 'amas', ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me) { me = null; showLogin('Your session ended. Please sign in again.'); }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status, data });
  return data;
}
const api = (p, o) => req('/api/admin' + p, o);
async function checkInReq(code) { // 200 granted, 409 already used, 404 invalid: all carry a `status`
  const res = await fetch(`/api/tickets/${encodeURIComponent(code)}/checkin`, { method: 'POST', headers: { 'X-Requested-With': 'amas' } });
  if (res.status === 401) { me = null; showLogin('Your session ended. Please sign in again.'); return { status: 'signed-out' }; }
  return { http: res.status, ...(await res.json().catch(() => ({}))) };
}

/* ---------- toasts, theme ---------- */
function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
  t.innerHTML = `${icon({ ok: 'check-circle', bad: 'x-circle', warn: 'alert' }[kind] || 'info')}<span></span>`;
  t.lastChild.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, 3800);
  return t;
}
function copyText(text) {
  (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(() => toast(`Copied ${text}`, 'ok'), () => toast('Couldn’t copy. Select and copy it by hand.', 'bad'));
}
function setTheme(t, save) {
  document.documentElement.dataset.theme = t;
  if (save) try { localStorage.setItem('amas:theme', t); } catch {}
  $('#themeBtn').innerHTML = icon(t === 'dark' ? 'sun' : 'moon');
  $('#themeBtn').setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  $('#themeBtn').title = t === 'dark' ? 'Light theme' : 'Dark theme';
  $('meta[name=theme-color]').content = t === 'dark' ? '#061619' : '#04363d';
}
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', e => { if (!localStorage.getItem('amas:theme')) setTheme(e.matches ? 'dark' : 'light'); });
setTheme(document.documentElement.dataset.theme);

/* ---------- floating menu (one instance, so tables can't clip it) ---------- */
let menuEl, menuScrim, menuAnchor, menuAbort;
function closeMenu(refocus = true) {
  if (!menuEl) return;
  menuAbort.abort(); menuEl.remove(); menuScrim.remove();
  if (refocus && menuAnchor?.isConnected) menuAnchor.focus();
  menuEl = menuScrim = menuAnchor = null;
}
function openMenu(anchor, items, { head } = {}) {
  closeMenu(false);
  items = items.filter(Boolean);
  menuAnchor = anchor; menuAbort = new AbortController();
  const { signal } = menuAbort;
  menuScrim = Object.assign(document.createElement('div'), { className: 'menu-scrim' });
  menuEl = Object.assign(document.createElement('div'), { className: 'menu' });
  menuEl.setAttribute('role', 'menu');
  menuEl.innerHTML = (head ? `<div class="m-head">${head}</div><hr>` : '') + items.map((it, i) => it.divider ? '<hr>'
    : it.href ? `<a role="menuitem" href="${esc(it.href)}" data-i="${i}">${icon(it.icon)}${esc(it.label)}</a>`
    : `<button role="menuitem" type="button" class="${it.danger ? 'danger' : ''}" data-i="${i}">${icon(it.icon)}${esc(it.label)}</button>`).join('');
  document.body.append(menuScrim, menuEl);
  const a = anchor.getBoundingClientRect(), m = menuEl.getBoundingClientRect();
  menuEl.style.left = `${Math.min(Math.max(8, a.right - m.width), innerWidth - m.width - 8)}px`;
  const below = a.bottom + 6;
  menuEl.style.top = `${below + m.height > innerHeight - 8 ? Math.max(8, a.top - m.height - 6) : below}px`;
  menuScrim.addEventListener('click', () => closeMenu(), { signal });
  menuEl.addEventListener('click', e => {
    const b = e.target.closest('[data-i]'); if (!b) return;
    const it = items[+b.dataset.i];
    closeMenu(false); it.run?.();
  }, { signal });
  menuEl.addEventListener('keydown', e => {
    const list = $$('[role=menuitem]', menuEl), i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); list.at(-1).focus(); }
    else if (e.key === 'Tab') closeMenu();
  }, { signal });
  addEventListener('scroll', () => closeMenu(false), { capture: true, signal });
  addEventListener('resize', () => closeMenu(false), { signal });
  $('[role=menuitem]', menuEl)?.focus();
}

/* ---------- dialogs ---------- */
$$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); }));
function confirmBox({ title, body, ok = 'Confirm', danger = false, ic = 'alert' }) {
  return new Promise(resolve => {
    const d = $('#confirmDlg');
    $('#confirmIc').className = `chip-ic confirm-ic ${danger ? 't-bad' : 't-teal'}`;
    $('#confirmIc').innerHTML = icon(ic, 'lg');
    $('#confirmTitle').textContent = title; $('#confirmBody').textContent = body;
    const okBtn = $('#confirmOk'); okBtn.textContent = ok; okBtn.className = `btn ${danger ? 'danger solid' : 'pri'}`;
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true });
    d.showModal();
  });
}

/* ---------- sign in / out ---------- */
function showLogin(msg = '') {
  stopCam(); closeMenu(false); closeDrawer(); clearInterval(ovTimer);
  rowsByCode.clear(); regLoaded = false; auditLoaded = false; statsCache = lastStats = null; // don't leave people's details in the page
  for (const id of ['#rows', '#arows', '#users', '#latest', '#log', '#importOut']) $(id).innerHTML = '';
  for (const d of $$('dialog[open]')) d.close();
  $('#app').hidden = true; $('#login').hidden = false; $('#loginErr').textContent = msg;
  document.title = 'Sign in · N.O.P.A.W 2.0 Admin';
}
$('#pwToggle').onclick = () => {
  const i = $('#loginForm [name=password]'), show = i.type === 'password';
  i.type = show ? 'text' : 'password';
  $('#pwToggle').innerHTML = icon(show ? 'eye-off' : 'eye'); $('#pwToggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
};
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const f = new FormData(e.target), btn = $('button[type=submit]', e.target);
  btn.disabled = true;
  try { me = (await api('/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } })).user; }
  catch (err) { btn.disabled = false; return void ($('#loginErr').textContent = err.message); }
  btn.disabled = false; e.target.reset();
  const next = new URLSearchParams(location.search).get('next'); // from a pass page: go back and check that guest in
  if (next && /^\/t\/[A-Za-z0-9-]+$/.test(next)) return void (location.href = next);
  start();
};
async function logout() { await api('/logout', { method: 'POST' }).catch(() => {}); me = null; showLogin(); }

/* ---------- shell: nav, drawer, topbar ---------- */
const NAV = [
  { id: 'overview', label: 'Overview', icon: 'dashboard', group: 'Event', ok: () => can('view') },
  { id: 'registrants', label: 'Registrants', icon: 'users', group: 'Event', ok: () => can('view') },
  { id: 'scan', label: 'Scan passes', icon: 'scan', group: 'Event', ok: () => can('scan') },
  { id: 'audit', label: 'Activity log', icon: 'history', group: 'Administration', ok: () => can('audit') },
  { id: 'team', label: 'Team', icon: 'shield', group: 'Administration', ok: () => me.role === 'super-admin' },
];
const shell = $('#app'), WIDE = matchMedia('(min-width: 1100px)');
let tab = '', ovTimer;

function start() {
  $('#login').hidden = true; shell.hidden = false;
  const nav = NAV.filter(n => n.ok()), groups = [...new Set(nav.map(n => n.group))];
  $('#nav').innerHTML = groups.map(g => `<div class="nav-group"><div class="nav-label">${g}</div>${nav.filter(n => n.group === g).map(n =>
    `<a class="nav-item" href="#${n.id}" data-id="${n.id}">${icon(n.icon)}<span class="t">${n.label}</span>${n.id === 'registrants' ? '<span class="count" id="navCount" hidden></span>' : ''}</a>`).join('')}</div>`).join('');
  $('#userBtn').innerHTML = avatar(me.name, 'xs');
  $('#userCard').innerHTML = `${avatar(me.name)}<div class="who"><b>${esc(me.name)}</b><small>${roleLabel(me.role)}</small></div><button class="icon-btn" id="logoutBtn" type="button" aria-label="Sign out" title="Sign out">${icon('logout')}</button>`;
  $('#logoutBtn').onclick = logout;
  $('#exportBtn').hidden = !can('export');
  $('#importBtn').hidden = !can('manage');
  try { shell.classList.toggle('rail', localStorage.getItem('amas:rail') === '1'); } catch {}
  syncRail(); tickCountdown(); route();
}
function syncRail() { // in the icon rail the labels are gone, so give each icon a tooltip
  const rail = WIDE.matches && shell.classList.contains('rail');
  $$('.nav-item').forEach(a => (rail ? a.setAttribute('title', $('.t', a).textContent) : a.removeAttribute('title')));
  $('#menuBtn').setAttribute('aria-label', WIDE.matches ? (rail ? 'Expand sidebar' : 'Collapse sidebar') : 'Open menu');
}
function openDrawer() {
  shell.dataset.drawer = 'open'; $('#menuBtn').setAttribute('aria-expanded', 'true'); $('.main-col').inert = true; document.body.style.overflow = 'hidden';
  $('.nav-item[aria-current=page]', shell)?.focus() ?? $('.nav-item')?.focus();
}
function closeDrawer(refocus) {
  if (shell.dataset.drawer !== 'open') return;
  shell.dataset.drawer = 'closed'; $('#menuBtn').setAttribute('aria-expanded', 'false'); $('.main-col').inert = false; document.body.style.overflow = '';
  if (refocus) $('#menuBtn').focus();
}
$('#menuBtn').onclick = () => {
  if (WIDE.matches) { const r = shell.classList.toggle('rail'); try { localStorage.setItem('amas:rail', r ? '1' : '0'); } catch {} syncRail(); }
  else shell.dataset.drawer === 'open' ? closeDrawer(true) : openDrawer();
};
$('#scrim').onclick = () => closeDrawer(true);
$('#sbClose').onclick = () => closeDrawer(true);
$('#nav').addEventListener('click', e => { if (e.target.closest('a')) closeDrawer(); });
WIDE.addEventListener('change', () => { closeDrawer(); syncRail(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && shell.dataset.drawer === 'open') closeDrawer(true);
  if (e.key === '/' && !e.target.closest('input, select, textarea, dialog') && ['registrants', 'audit'].includes(tab)) {
    e.preventDefault(); $(tab === 'audit' ? '#aq' : '#q').focus();
  }
});
$('#userBtn').onclick = e => openMenu(e.currentTarget, [
  { label: 'Change password', icon: 'key', run: () => { $('#pwForm').reset(); $('#pwErr').textContent = ''; $('#pwDlg').showModal(); } },
  { divider: true },
  { label: 'Sign out', icon: 'logout', run: logout },
], { head: `${avatar(me.name)}<div><b>${esc(me.name)}</b><small>${esc(me.email)}</small></div>` });

function tickCountdown() {
  const now = Date.now(), s = EVENT_START - now, d = Math.floor(s / 864e5), h = Math.floor((s % 864e5) / 36e5), m = Math.floor((s % 36e5) / 6e4);
  $('#countdown').textContent = now > EVENT_END ? 'The event has ended' : s <= 0 ? 'Happening now' : d ? `Starts in ${d}d ${h}h` : h ? `Starts in ${h}h ${m}m` : `Starts in ${m}m`;
}
setInterval(() => me && tickCountdown(), 60000);

function route() {
  if (!me) return;
  const ok = NAV.filter(n => n.ok());
  let id = location.hash.slice(1);
  if (!ok.some(n => n.id === id)) { id = ok[0].id; history.replaceState(null, '', '#' + id); } // e.g. door staff land on Scan
  showPage(id);
}
function showPage(id) {
  if (tab === 'scan' && id !== 'scan') stopCam();
  clearInterval(ovTimer); closeMenu(false); closeDrawer();
  tab = id;
  const n = NAV.find(x => x.id === id);
  $$('.nav-item').forEach(a => a.setAttribute('aria-current', a.dataset.id === id ? 'page' : 'false'));
  $$('.page').forEach(p => (p.hidden = p.id !== 'p-' + id));
  $('#pageTitle').textContent = n.label; document.title = `${n.label} · N.O.P.A.W 2.0 Admin`;
  $('#quickScan').hidden = !can('scan') || id === 'scan';
  if (id === 'overview') { firstPaint = true; overview(); ovTimer = setInterval(() => !document.hidden && overview(), 30000); } // live numbers on the night
  if (id === 'registrants') { syncFilterUi(); loadRows(); }
  if (id === 'scan') verdict('idle');
  if (id === 'audit') loadAudit();
  if (id === 'team') loadTeam();
  scrollTo(0, 0); $('#main').focus({ preventScroll: true });
}
addEventListener('hashchange', route);

/* ---------- shared table bits ---------- */
const pageNums = (p, n) => {
  if (n <= 7) return Array.from({ length: n }, (_, i) => i + 1);
  const set = new Set([1, n, p - 1, p, p + 1]); if (p <= 3) [2, 3, 4].forEach(x => set.add(x)); if (p >= n - 2) [n - 3, n - 2, n - 1].forEach(x => set.add(x));
  const a = [...set].filter(x => x >= 1 && x <= n).sort((x, y) => x - y), out = [];
  a.forEach((x, i) => { if (i && x - a[i - 1] > 1) out.push('…'); out.push(x); });
  return out;
};
function renderPager(el, { page, pages, total, size }, sizes, onPage, onSize) {
  const from = total ? (page - 1) * size + 1 : 0, to = Math.min(total, page * size);
  el.innerHTML = `<div class="info">${total ? `Showing <b>${from}–${to}</b> of <b>${total.toLocaleString()}</b>` : 'No results'}</div>
    <div class="pager-right">${sizes ? `<label class="pp">Rows<select class="select sm" data-size aria-label="Rows per page">${sizes.map(s => `<option ${s === size ? 'selected' : ''}>${s}</option>`).join('')}</select></label>` : ''}
    <nav class="pages" aria-label="Pagination"><button class="pg" type="button" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Previous page">${icon('chev-l', 'sm')}</button>${pageNums(page, pages).map(p => p === '…' ? '<span class="pg ell">…</span>' : `<button class="pg num" type="button" data-page="${p}" ${p === page ? 'aria-current="page"' : ''} aria-label="Page ${p}">${p}</button>`).join('')}<button class="pg" type="button" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="Next page">${icon('chev-r', 'sm')}</button></nav></div>`;
  el.onclick = e => { const b = e.target.closest('[data-page]'); if (b && !b.disabled) onPage(+b.dataset.page); };
  el.onchange = e => { if (e.target.matches('[data-size]')) onSize(+e.target.value); };
}
const skeletonRows = n => Array.from({ length: n }, () => '<tr class="sk-row"><td colspan="9"><i class="sk line"></i></td></tr>').join('');
const emptyState = (ic, title, text, action = '') => `<div class="empty"><span class="chip-ic t-muted">${icon(ic)}</span><b>${esc(title)}</b><span>${esc(text)}</span>${action}</div>`;
const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

/* ---------- overview ---------- */
let statsCache = null, statsAt = 0, lastStats = null, firstPaint = true;
const prevKpi = {};
async function getStats(force) {
  if (!force && statsCache && Date.now() - statsAt < 15000) return statsCache;
  statsCache = await api('/stats'); statsAt = Date.now();
  const s = statsCache;
  $('#nAll').textContent = s.registrations; $('#nIn').textContent = s.checkedIn; $('#nWait').textContent = s.passes - s.checkedIn; $('#nNo').textContent = s.declined;
  const c = $('#navCount'); if (c) { c.textContent = s.registrations; c.hidden = false; }
  return s;
}
const countUp = (el, to, from = 0) => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || from === to) return void (el.textContent = to.toLocaleString());
  const t0 = performance.now();
  (function step(t) { const p = Math.min(1, (t - t0) / 700); el.textContent = Math.round(from + (to - from) * (1 - (1 - p) ** 3)).toLocaleString(); if (p < 1) requestAnimationFrame(step); })(t0);
};
async function overview(manual) {
  try { lastStats = await getStats(true); } catch (e) { if (manual === true) toast(e.message, 'bad'); return; }
  const s = lastStats, waiting = s.passes - s.checkedIn, pct = s.passes ? Math.round(100 * s.checkedIn / s.passes) : 0;
  $('#p-overview').classList.toggle('anim', firstPaint);
  const kpis = [
    { k: 'Registrations', v: s.registrations, sub: `${s.passes} passes · ${s.declined} declined`, ic: 'users', tone: 't-teal' },
    { k: 'Visited', v: s.checkedIn, sub: `${pct}% of passes scanned`, ic: 'user-check', tone: 't-ok', meter: pct },
    { k: 'Not yet arrived', v: waiting, sub: 'Passes not scanned yet', ic: 'hourglass', tone: 't-gold' },
    { k: 'Need transport', v: s.riders, sub: 'Free rides requested', ic: 'bus', tone: 't-info' },
  ];
  $('#kpis').innerHTML = kpis.map((x, i) => `<article class="card kpi ${x.tone}" style="--i:${i}"><div class="kpi-top"><span>${x.k}</span><span class="chip-ic">${icon(x.ic)}</span></div><b data-k="${x.k}" data-v="${x.v}">${(prevKpi[x.k] ?? x.v).toLocaleString()}</b><small>${x.sub}</small>${x.meter != null ? `<div class="meter" role="progressbar" aria-valuenow="${x.meter}" aria-valuemin="0" aria-valuemax="100"><i style="--w:${x.meter}%"></i></div>` : ''}</article>`).join('');
  $$('#kpis b').forEach(b => { countUp(b, +b.dataset.v, prevKpi[b.dataset.k] ?? 0); prevKpi[b.dataset.k] = +b.dataset.v; });
  $('#updated').textContent = `Live · updated ${new Date().toLocaleTimeString('en-GB')}`;
  drawCharts(); loadLatest();
  if (manual === true) toast('Numbers refreshed', 'ok');
  firstPaint = false;
}
// manual refresh: the button spins until the fresh numbers are in, and can't be pressed twice
const spin = async (btn, work) => { btn.disabled = true; btn.classList.add('busy'); try { await work(); } finally { btn.disabled = false; btn.classList.remove('busy'); } };
$('#refresh').onclick = e => spin(e.currentTarget, () => overview(true));
$('#refreshRows').onclick = e => spin(e.currentTarget, async () => { statsAt = 0; if (await loadRows()) toast('List refreshed', 'ok'); }); // same page, search and filters

function bars(data, w, { tone = '', gap = 44 } = {}) {
  if (!data.length) return emptyState('inbox', 'Nothing here yet', 'Numbers appear once people register.');
  const H = 210, L = 34, B = 30, T = 10, ph = H - B - T, n = data.length, slot = (w - L) / n, bw = Math.max(4, Math.min(44, slot * .62));
  const step = Math.max(1, Math.ceil(Math.max(...data.map(d => d.v)) / 4)), every = Math.ceil(n / Math.max(1, Math.floor((w - L) / gap)));
  const grid = [0, 1, 2, 3, 4].map(i => { const y = T + ph * (1 - i / 4); return `<line class="ax-line" x1="${L}" x2="${w}" y1="${y}" y2="${y}"/><text class="ax-txt" x="${L - 8}" y="${y + 4}" text-anchor="end">${i * step}</text>`; }).join('');
  const rects = data.map((d, i) => { const h = ph * d.v / (step * 4), x = L + i * slot + (slot - bw) / 2; return `${d.v ? `<rect class="bar-r ${tone} gbar" style="--i:${i}" x="${x}" y="${T + ph - h}" width="${bw}" height="${h}" rx="${Math.min(6, bw / 2)}"><title>${esc(d.label)}: ${d.v}</title></rect>` : ''}${i % every ? '' : `<text class="ax-txt" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${esc(d.label)}</text>`}`; }).join('');
  return `<svg class="chart" viewBox="0 0 ${w} ${H}" width="${w}" height="${H}" role="img" aria-label="Bar chart">${grid}${rects}</svg>`;
}
function donut(a, b) {
  const tot = a + b, r = 56, c = 2 * Math.PI * r, pct = tot ? Math.round(100 * a / tot) : 0;
  return `<div class="donut"><svg viewBox="0 0 160 160" role="img" aria-label="${pct}% visited"><g transform="translate(80 80) rotate(-90)"><circle class="d-track" r="${r}"/><circle class="d-arc dseg" style="--c:${c}" r="${r}" stroke-dasharray="${c * (tot ? a / tot : 0)} ${c}"/></g><text class="d-pct" x="80" y="85" text-anchor="middle">${pct}%</text><text class="d-sub" x="80" y="104" text-anchor="middle">visited</text></svg>
    <ul class="legend"><li><i class="dot"></i>Visited <b>${a}</b></li><li><i class="dot wait"></i>Not yet arrived <b>${b}</b></li></ul></div>`;
}
function hbars(data) {
  if (!data.length) return emptyState('inbox', 'Nothing here yet', 'Numbers appear once people register.');
  const max = Math.max(1, ...data.map(d => d.n));
  return `<div class="hb">${data.map(d => `<div><div class="hb-top"><span>${esc(d.k)}</span><span class="muted"><b>${d.in}</b> / ${d.n}</span></div><div class="hb-track"><div class="hb-fill" style="--w:${100 * d.n / max}%"><div class="hb-in" style="--w:${100 * d.in / d.n}%"></div></div></div></div>`).join('')}</div>`;
}
function drawCharts() {
  const s = lastStats; if (!s) return;
  const day = k => new Date(k + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const days = new Set(s.perHour.map(d => d.k.slice(0, 10))), hr = k => { const h = +k.slice(11, 13); return `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`; };
  const put = (el, html) => { el.classList.remove('sk', 'slot'); el.innerHTML = html; };
  const d1 = $('#chDay'), d2 = $('#chHour');
  if (d1.clientWidth) put(d1, bars(s.perDay.map(d => ({ label: day(d.k), v: d.n })), d1.clientWidth));
  if (d2.clientWidth) put(d2, bars(s.perHour.map(d => ({ label: days.size > 1 ? `${day(d.k.slice(0, 10))} ${hr(d.k)}` : hr(d.k), v: d.n })), d2.clientWidth, { tone: 'ok', gap: days.size > 1 ? 84 : 44 }));
  put($('#chDonut'), donut(s.checkedIn, s.passes - s.checkedIn)); $('#chDonut').closest('.card-body').classList.remove('sk');
  put($('#chAge'), hbars(AGES.map(k => s.age.find(a => a.k === k)).filter(Boolean)));
  put($('#chSrc'), hbars(s.source));
}
let chartW = 0;
new ResizeObserver(() => { const w = $('#ovGrid').clientWidth; if (w && w !== chartW) { chartW = w; requestAnimationFrame(drawCharts); } }).observe($('#ovGrid'));
async function loadLatest() {
  try {
    const r = await api('/registrations?' + new URLSearchParams({ status: 'checked', sort: 'checkedInAt', dir: 'desc', size: 10 }));
    $('#latest').innerHTML = r.rows.length
      ? `<ul class="feed">${r.rows.slice(0, 6).map(d => `<li>${avatar(d.name, 'xs')}<div class="grow"><b>${esc(d.name)}</b><span class="sub">${d.checkedInBy ? `Scanned by ${esc(d.checkedInBy)}` : 'Checked in'}</span></div><span class="sub">${fmtClock(d.checkedInAt)}</span></li>`).join('')}</ul>`
      : emptyState('scan', 'No one yet', 'Guests appear here as they are scanned.');
  } catch { /* the rest of the overview still works */ }
}
$('#viewVisited').addEventListener('click', () => { Q.view = 'checked'; Q.page = 1; });

/* ---------- registrants ---------- */
const Q = { view: '', q: '', transport: '', age: '', source: '', from: '', to: '', sort: 'createdAt', dir: 'desc', page: 1, size: 25 };
const REG_COLS = [['name', 'Person'], ['email', 'Contact'], ['ageRange', 'Age', 'c-age'], ['heardFrom', 'Source', 'c-src'], ['checkedInAt', 'Status'], ['createdAt', 'Registered', 'c-date']];
const FIRST_DIR = { createdAt: 'desc', checkedInAt: 'desc' }; // newest first is what people want from a date column
const SORTS = [['createdAt:desc', 'Newest registered'], ['createdAt:asc', 'Oldest registered'], ['name:asc', 'Name A–Z'], ['name:desc', 'Name Z–A'], ['checkedInAt:desc', 'Latest check-in'], ['checkedInAt:asc', 'Not arrived first'], ['email:asc', 'Email A–Z'], ['email:desc', 'Email Z–A'], ['ageRange:asc', 'Age, youngest first'], ['ageRange:desc', 'Age, oldest first'], ['heardFrom:asc', 'Heard from A–Z'], ['heardFrom:desc', 'Heard from Z–A']];
let rowsByCode = new Map(), regLoaded = false, regSeq = 0;
$('#fAge').innerHTML = '<option value="">Any</option>' + AGES.map(a => `<option>${esc(a)}</option>`).join('');
$('#fSource').innerHTML = '<option value="">Any</option>' + SOURCES.map(a => `<option>${esc(a)}</option>`).join('');
$('#mSort').innerHTML = SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');

function regQuery(extra = {}) {
  const p = new URLSearchParams();
  if (Q.view === 'declined') p.set('attending', 'no'); else if (Q.view) p.set('status', Q.view);
  for (const [k, v] of Object.entries({ q: Q.q, transport: Q.transport, age: Q.age, source: Q.source, from: Q.from, to: Q.to, sort: Q.sort, dir: Q.dir, ...extra })) if (v !== '' && v != null) p.set(k, v);
  return p.toString();
}
const CHIPS = { transport: v => (v === 'yes' ? 'Needs transport' : 'No transport'), age: v => `Age ${v}`, source: v => `Heard from ${v}`, from: v => `From ${v}`, to: v => `Until ${v}` };
const FIELDS = { transport: '#fTransport', age: '#fAge', source: '#fSource', from: '#fFrom', to: '#fTo' };
function syncFilterUi() {
  $('#q').value = Q.q; $('#mSort').value = `${Q.sort}:${Q.dir}`;
  for (const [k, sel] of Object.entries(FIELDS)) $(sel).value = Q[k];
  $$('#viewSeg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === Q.view));
  const seg = $('#viewSeg'), on = $('[aria-pressed=true]', seg); // on a phone the strip scrolls: keep the chosen tab in view
  if (seg.scrollWidth > seg.clientWidth) seg.scrollTo({ left: on.offsetLeft - (seg.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' });
  const active = Object.keys(CHIPS).filter(k => Q[k]);
  $('#fCount').hidden = !active.length; $('#fCount').textContent = active.length;
  $('#chips').hidden = !active.length;
  $('#chips').innerHTML = active.map(k => `<span class="chip">${esc(CHIPS[k](Q[k]))}<button type="button" data-clear="${k}" aria-label="Remove filter: ${esc(CHIPS[k](Q[k]))}">${icon('x', 'sm')}</button></span>`).join('') + (active.length > 1 ? '<button type="button" class="reset" data-clear="*">Clear all</button>' : '');
  $('#thead').innerHTML = REG_COLS.map(([k, l, c = '']) => `<th class="${c}" ${Q.sort === k ? `aria-sort="${Q.dir === 'asc' ? 'ascending' : 'descending'}"` : ''}><button class="th-sort" type="button" data-sort="${k}">${l}${icon('arrow-up')}</button></th>`).join('') + '<th colspan="2"><span class="sr">Actions</span></th>';
}
const applyFilters = () => { Q.page = 1; syncFilterUi(); loadRows(); };
$('#q').addEventListener('input', debounce(() => { Q.q = $('#q').value.trim(); Q.page = 1; syncFilterUi(); loadRows(); }));
$('#qClear').onclick = () => { $('#q').value = ''; Q.q = ''; applyFilters(); $('#q').focus(); };
$('#viewSeg').onclick = e => { const b = e.target.closest('[data-v]'); if (b) { Q.view = b.dataset.v; applyFilters(); } };
for (const [k, sel] of Object.entries(FIELDS)) $(sel).addEventListener('change', e => { Q[k] = e.target.value; applyFilters(); });
$('#mSort').onchange = e => { [Q.sort, Q.dir] = e.target.value.split(':'); applyFilters(); };
$('#chips').onclick = e => {
  const b = e.target.closest('[data-clear]'); if (!b) return;
  for (const k of b.dataset.clear === '*' ? Object.keys(CHIPS) : [b.dataset.clear]) Q[k] = '';
  applyFilters();
};
$('#fBtn').onclick = () => {
  const open = $('#fPanel').dataset.open !== 'true';
  $('#fPanel').dataset.open = open; $('#fPanel').inert = !open; $('#fBtn').setAttribute('aria-expanded', open);
};
$('#thead').onclick = e => {
  const k = e.target.closest('[data-sort]')?.dataset.sort; if (!k) return;
  Q.dir = Q.sort === k ? (Q.dir === 'asc' ? 'desc' : 'asc') : FIRST_DIR[k] || 'asc'; Q.sort = k; applyFilters();
};

const statusOf = d => (!d.attending ? ['off', 'Declined'] : d.checkedInAt ? ['ok', 'Visited'] : ['wait', 'Not yet arrived']);
const canIn = d => d.attending && !d.checkedInAt && can('scan');
function rowHtml(d, i) {
  const [cls, label] = statusOf(d);
  return `<tr class="row click" data-code="${esc(d.code)}" style="--i:${Math.min(i, 12)}">
    <td class="c-who"><div class="who">${avatar(d.name)}<div class="who-t"><button class="name-link" type="button" data-act="open">${esc(d.name)}</button><button class="code" type="button" data-act="copy" title="Copy pass code">${esc(d.code)}</button></div></div></td>
    <td class="c-contact"><span class="cell-2"><span class="trunc" title="${esc(d.email)}">${d.email ? esc(d.email) : '<span class="muted">No email</span>'}</span><span class="sub">${esc(d.phone)}</span></span></td>
    <td class="c-age">${esc(d.ageRange)}</td>
    <td class="c-src">${esc(d.heardFrom)}</td>
    <td class="c-status"><span class="cell-2"><span><span class="badge ${cls}">${label}</span></span>${d.checkedInAt ? `<span class="sub" ${d.checkedInBy ? `title="Checked in by ${esc(d.checkedInBy)}"` : ''}>${fmtClock(d.checkedInAt)}</span>` : ''}</span></td>
    <td class="c-date"><span class="cell-2"><span>${fmtDate(d.createdAt)}</span><span class="sub">${fmtClock(d.createdAt)}</span></span></td>
    <td class="c-meta sub">${[d.ageRange, d.heardFrom, `Registered ${fmtDate(d.createdAt)}`].filter(Boolean).map(esc).join(' · ')}</td>
    <td class="c-checkin">${canIn(d) ? `<button class="btn pri sm" type="button" data-act="checkin">${icon('check', 'sm')}Check in</button>` : ''}</td>
    <td class="c-menu"><button class="icon-btn" type="button" data-act="menu" aria-haspopup="menu" aria-label="Actions for ${esc(d.name)}">${icon('more')}</button></td></tr>`;
}
async function loadRows() {
  const tb = $('#rows'), seq = ++regSeq;
  if (!regLoaded) tb.innerHTML = skeletonRows(6); else tb.classList.add('loading');
  let r;
  try { r = await api('/registrations?' + regQuery({ page: Q.page, size: Q.size })); }
  catch (e) { tb.classList.remove('loading'); return void (seq === regSeq && toast(e.message, 'bad')); }
  if (seq !== regSeq) return; // a newer request has already answered
  regLoaded = true; Q.page = r.page; tb.classList.remove('loading');
  rowsByCode = new Map(r.rows.map(d => [d.code, d]));
  tb.classList.remove('fresh'); void tb.offsetWidth; tb.classList.add('fresh');
  tb.innerHTML = r.rows.length ? r.rows.map(rowHtml).join('') : `<tr><td colspan="9">${emptyState('search', 'No one matches', 'Try a different search or clear the filters.', Q.q || Q.view || Object.keys(CHIPS).some(k => Q[k]) ? '<button class="btn sm" type="button" id="emptyReset">Clear search and filters</button>' : '')}</td></tr>`;
  $('#regSub').textContent = `${r.total.toLocaleString()} ${r.total === 1 ? 'person' : 'people'}${r.total ? ' match' + (r.total === 1 ? 'es' : '') : ''} your filters`;
  if (!Q.q && !Q.view && !Object.keys(CHIPS).some(k => Q[k])) $('#regSub').textContent = `${r.total.toLocaleString()} ${r.total === 1 ? 'person has' : 'people have'} registered`;
  renderPager($('#pager'), r, [10, 25, 50, 100], p => { Q.page = p; loadRows(); }, s => { Q.size = s; Q.page = 1; loadRows(); });
  getStats().catch(() => {});
  return true;
}
$('#rows').addEventListener('click', e => {
  if (e.target.closest('#emptyReset')) { Object.assign(Q, { view: '', q: '', transport: '', age: '', source: '', from: '', to: '' }); return applyFilters(); }
  const tr = e.target.closest('tr.row'); if (!tr) return;
  const d = rowsByCode.get(tr.dataset.code), act = e.target.closest('[data-act]')?.dataset.act;
  if (!act && getSelection().toString()) return; // someone is selecting text to copy: don't pop the sheet open
  if (act === 'copy') return copyText(d.code);
  if (act === 'checkin') return doAction.checkin(d);
  if (act === 'menu') return openMenu(e.target.closest('[data-act]'), rowMenu(d), { head: innerWidth <= 640 ? `${avatar(d.name)}<div><b>${esc(d.name)}</b><small>${esc(d.code)}</small></div>` : '' });
  openDetails(d);
});
const rowMenu = d => [
  { label: 'View details', icon: 'eye', run: () => openDetails(d) },
  canIn(d) && { label: 'Check in', icon: 'check', run: () => doAction.checkin(d) },
  d.checkedInAt && can('manage') && { label: 'Undo check-in', icon: 'undo', run: () => doAction.undo(d) },
  d.attending && d.email && can('manage') && { label: 'Resend pass email', icon: 'mail', run: () => doAction.resend(d) },
  { label: 'Copy pass code', icon: 'copy', run: () => copyText(d.code) },
  can('delete') && { divider: true },
  can('delete') && { label: 'Delete registration', icon: 'trash', danger: true, run: () => doAction.remove(d) },
];

const changed = () => { statsAt = 0; if (tab === 'registrants') loadRows(); else if (tab === 'overview') overview(); };
const doAction = {
  async checkin(d) {
    const r = await checkInReq(d.code);
    if (r.status === 'checked-in') toast(`${d.name} checked in`, 'ok');
    else if (r.status === 'already') toast(`${d.name} was already checked in`, 'warn');
    else if (r.status !== 'signed-out') toast(r.error || 'Could not check in', 'bad');
    changed();
  },
  async undo(d) {
    if (!await confirmBox({ title: 'Undo this check-in?', body: `${d.name}’s pass will work again, so it can be scanned a second time.`, ok: 'Undo check-in', ic: 'undo' })) return;
    try { await api(`/registrations/${d.code}/undo-checkin`, { method: 'POST' }); toast('Check-in undone', 'ok'); } catch (e) { toast(e.message, 'bad'); }
    changed();
  },
  async resend(d) {
    const wait = toast(`Sending pass to ${d.email}…`); // the mail server can take a few seconds
    try { const r = await api(`/registrations/${d.code}/resend`, { method: 'POST' }); toast(r.emailed ? `Pass emailed to ${d.email}` : 'The email couldn’t be sent. Check the address.', r.emailed ? 'ok' : 'bad'); }
    catch (e) { toast(e.message, 'bad'); }
    finally { wait.remove(); }
    changed();
  },
  async remove(d) {
    if (!await confirmBox({ title: `Delete ${d.name}?`, body: 'Their pass stops working and the registration is removed for good. A record stays in the activity log.', ok: 'Delete registration', danger: true, ic: 'trash' })) return;
    try { await api(`/registrations/${d.code}`, { method: 'DELETE' }); toast('Registration deleted', 'ok'); } catch (e) { toast(e.message, 'bad'); }
    changed();
  },
};

function openDetails(d) {
  const [cls, label] = statusOf(d), dd = (k, v) => `<div><dt>${k}</dt><dd>${v || '<span class="muted">–</span>'}</dd></div>`;
  $('#detailHead').innerHTML = `${avatar(d.name, 'lg')}<div><h2 id="detailTitle">${esc(d.name)}</h2><span><span class="badge ${cls}">${label}</span></span></div>`;
  $('#detailBody').innerHTML = `
    <div><div class="sec-t">Pass</div><dl class="dl">${dd('Code', `<button class="code big" type="button" data-copy="${esc(d.code)}">${esc(d.code)}</button>`)}${d.attending ? dd('Pass emailed', d.emailedAt ? fmtTime(d.emailedAt) : `<span class="badge bad">Not sent</span>${d.email ? ' <span class="sub">Use Resend pass</span>' : ''}`) : ''}</dl></div>
    <div><div class="sec-t">Contact</div><dl class="dl">${dd('Email', d.email && `<a href="mailto:${esc(d.email)}">${esc(d.email)}</a>`)}${dd('Phone', d.phone && `<a href="tel:${esc(d.phone)}">${esc(d.phone)}</a>`)}</dl>
      <div class="quick">${d.phone ? `<a class="btn sm" href="tel:${esc(d.phone)}">${icon('phone', 'sm')}Call</a><a class="btn sm" href="https://wa.me/${digits(d.phone)}" target="_blank" rel="noopener">${icon('chat', 'sm')}WhatsApp</a>` : ''}${d.email ? `<a class="btn sm" href="mailto:${esc(d.email)}">${icon('mail', 'sm')}Email</a>` : ''}</div></div>
    <div><div class="sec-t">About</div><dl class="dl">${dd('Age', esc(d.ageRange))}${dd('Heard from', esc(d.heardFrom) + (d.heardFromOther ? ` · ${esc(d.heardFromOther)}` : ''))}${dd('Church', esc(d.church))}${dd('Transport', d.transport ? `Needs a ride from <b>${esc(d.pickup)}</b>` : 'No')}</dl></div>
    <div><div class="sec-t">Notes</div><dl class="dl">${dd('Needs help with', esc(d.assistance))}${dd('Prayer request', esc(d.prayer))}${dd('Wants updates', d.updates ? 'Yes' : 'No')}</dl></div>
    <div><div class="sec-t">Timeline</div><dl class="dl">${dd('Registered', fmtTime(d.createdAt))}${dd('Checked in', d.checkedInAt ? `${fmtTime(d.checkedInAt)}${d.checkedInBy ? ` by ${esc(d.checkedInBy)}` : ''}` : '')}</dl></div>`;
  $('#detailFoot').innerHTML = [
    can('delete') && `<button class="btn danger" type="button" data-do="remove">${icon('trash', 'sm')}Delete</button>`,
    d.attending && d.email && can('manage') && `<button class="btn" type="button" data-do="resend">${icon('mail', 'sm')}Resend pass</button>`,
    d.checkedInAt && can('manage') && `<button class="btn" type="button" data-do="undo">${icon('undo', 'sm')}Undo check-in</button>`,
    canIn(d) && `<button class="btn pri" type="button" data-do="checkin">${icon('check', 'sm')}Check in</button>`,
  ].filter(Boolean).join('') || '<span class="sub">You can view this person but not change them.</span>';
  $('#detailDlg').dataset.code = d.code;
  $('#detailDlg').showModal();
  $('#detailBody').scrollTop = 0;
}
$('#detailDlg').addEventListener('click', e => {
  const c = e.target.closest('[data-copy]'); if (c) return copyText(c.dataset.copy);
  const b = e.target.closest('[data-do]'); if (!b) return;
  const d = rowsByCode.get($('#detailDlg').dataset.code); $('#detailDlg').close();
  if (d) doAction[b.dataset.do](d);
});

/* ---------- import: the file is only read here; the server checks every row, first as a preview ---------- */
function parseCsv(text) {
  text = text.replace(/\r\n?/g, '\n'); // Excel on a Mac can end lines with \r alone
  const head1 = text.split('\n', 1)[0], sep = [',', ';', '\t'].sort((a, b) => head1.split(b).length - head1.split(a).length)[0];
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { rows.push([...row, cell]); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  const [head = [], ...body] = rows.filter(r => r.some(v => v.trim()));
  // our own export puts ' in front of =, +, - and @ so spreadsheets don't run them as formulas: take it off again
  return body.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').replace(/^'(?=[=+@\t\r-])/, '')])));
}
async function readImport(file) { // → { rows, first: the file's row number of the first person }
  if (/\.xlsx?$/i.test(file.name)) throw new Error('That’s an Excel file. In Excel choose File → Save As → CSV, then pick the CSV.');
  if (file.size > 2e6) throw new Error('That file is too big. Split it into files under 2 MB.');
  const text = (await file.text()).replace(/^﻿/, '');
  if (!/\.json$/i.test(file.name) && !/^\s*[[{]/.test(text)) return { rows: parseCsv(text), first: 2 };
  let data; try { data = JSON.parse(text); } catch { throw new Error('That JSON file couldn’t be read. Check it is valid JSON.'); }
  return { rows: Array.isArray(data) ? data : data?.rows ?? data?.registrations ?? [], first: 1 };
}
const importReport = (r, first) => `
  <div class="imp-sum"><div><b>${r.ready}</b><span>ready to import</span></div><div><b>${r.skipped}</b><span>will be skipped</span></div></div>
  ${r.sample.length ? `<div><div class="sec-t">${r.ready > r.sample.length ? `First ${r.sample.length} to be added` : 'To be added'}</div><ul class="imp-list">${r.sample.map(p => `<li><b>${esc(p.name)}</b><span class="sub">${esc([p.email, p.phone].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul></div>` : ''}
  ${r.problems.length ? `<div><div class="sec-t">Skipped</div><ul class="imp-list">${r.problems.map(p => `<li><b>Row ${p.i + first} · ${esc(p.name)}</b><span class="sub">${esc(p.reason)}</span></li>`).join('')}</ul>${r.skipped > r.problems.length ? `<p class="sub">…and ${r.skipped - r.problems.length} more.</p>` : ''}</div>` : ''}
  <p class="hint">Importing doesn’t email anyone. To send someone their pass, open their menu and choose “Resend pass email”.</p>`;
let pendingImport = null, importSeq = 0;
function resetImport(html = '') {
  pendingImport = null; $('#importFile').value = ''; $('#importOut').innerHTML = html;
  $('#importGo').disabled = true; $('#importGo').textContent = 'Import';
}
async function pickImport(file) {
  if (!file) return;
  const seq = ++importSeq;
  resetImport('<p class="sub">Checking the file…</p>');
  try {
    const { rows, first } = await readImport(file);
    if (rows.length > 2000) throw new Error('Import up to 2000 people at a time. Split the file.'); // before sending: a bigger one can't be uploaded at all
    const r = await api('/import', { method: 'POST', body: { rows, dryRun: true, file: file.name } });
    if (seq !== importSeq) return; // another file was picked meanwhile
    pendingImport = { rows, file: file.name };
    $('#importOut').innerHTML = importReport(r, first);
    $('#importGo').disabled = !r.ready; $('#importGo').textContent = `Import ${r.ready} ${r.ready === 1 ? 'person' : 'people'}`;
  } catch (e) { if (seq === importSeq) resetImport(`<p class="err">${esc(e.message)}</p>`); }
}
$('#importBtn').onclick = () => { importSeq++; resetImport(); $('#importDlg').showModal(); };
$('#importDlg').addEventListener('close', () => { importSeq++; pendingImport = null; });
$('#importFile').onchange = e => pickImport(e.target.files[0]);
$('#drop').addEventListener('dragover', e => { e.preventDefault(); $('#drop').classList.add('over'); });
$('#drop').addEventListener('dragleave', () => $('#drop').classList.remove('over'));
$('#drop').addEventListener('drop', e => { e.preventDefault(); $('#drop').classList.remove('over'); pickImport(e.dataTransfer.files[0]); });
$('#importGo').onclick = async () => {
  if (!pendingImport) return;
  $('#importGo').disabled = true; $('#importGo').textContent = 'Importing…';
  try {
    const r = await api('/import', { method: 'POST', body: { ...pendingImport, dryRun: false } });
    $('#importDlg').close();
    toast(`Imported ${r.added} ${r.added === 1 ? 'person' : 'people'}${r.skipped ? `, skipped ${r.skipped}` : ''}`, r.added ? 'ok' : 'warn');
    changed();
  } catch (e) { $('#importGo').disabled = false; $('#importGo').textContent = 'Try again'; toast(e.message, 'bad'); }
};

$('#exportBtn').onclick = e => {
  const qs = regQuery();
  openMenu(e.currentTarget, [
    { label: 'CSV (spreadsheet)', icon: 'file', href: `/api/admin/export?format=csv&${qs}` },
    { label: 'Excel (.xlsx)', icon: 'file', href: `/api/admin/export?format=xlsx&${qs}` },
    { label: 'JSON', icon: 'braces', href: `/api/admin/export?format=json&${qs}` },
    { divider: true },
    { label: 'Print / save as PDF', icon: 'printer', run: printList },
  ]);
};
async function printList() {
  try {
    const rows = await (await fetch('/api/admin/export?format=json&' + regQuery())).json();
    $('#printArea').innerHTML = `<h1>N.O.P.A.W 2.0 · Registrants (${rows.length}) · ${new Date().toLocaleString('en-GB')}</h1><table><thead><tr>${['Name', 'Email', 'Phone', 'Age', 'Heard from', 'Church', 'Transport', 'Code', 'Registered', 'Visited'].map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(d => `<tr>${[d.name, d.email, d.phone, d.ageRange, d.heardFrom, d.church, d.transport ? d.pickup : '', d.code, fmtTime(d.createdAt), d.attending ? fmtTime(d.checkedInAt) || 'no' : 'declined'].map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    print();
  } catch { toast('Couldn’t prepare the print view.', 'bad'); }
}

/* ---------- scan ---------- */
let stream, scanning = false, lastCode = '', lastAt = 0, audio;
const SC = { ok: 0, already: 0, invalid: 0 };
let muted = (() => { try { return localStorage.getItem('amas:mute') === '1'; } catch { return false; } })();
const syncMute = () => { $('#muteBtn').innerHTML = `${icon(muted ? 'volume-off' : 'volume', 'sm')}${muted ? 'Sound off' : 'Sound on'}`; $('#muteBtn').setAttribute('aria-pressed', muted); };
$('#muteBtn').onclick = () => { muted = !muted; try { localStorage.setItem('amas:mute', muted ? '1' : '0'); } catch {} syncMute(); };
syncMute();
function beep(kind) { // a different sound for granted, already used and invalid, so door staff needn't look
  const AC = window.AudioContext || window.webkitAudioContext;
  if (muted || !AC) return;
  audio ??= new AC();
  let t = audio.currentTime;
  for (const [f, d] of { ok: [[880, .1], [1320, .16]], already: [[520, .14], [520, .14]], invalid: [[190, .4]] }[kind]) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = f; g.gain.setValueAtTime(.18, t); g.gain.exponentialRampToValueAtTime(.001, t + d);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + d); t += d + .03;
  }
}
// Only at the END of the text (a typed code, or a pass link .../t/CODE): the site's own domain reads like a code too (AMASFOUNdation.org).
const normCode = raw => { const m = String(raw).trim().toUpperCase().match(/AMAS-?([A-Z2-9]{4})-?([A-Z2-9]{4})\/?(?:[?#].*)?$/); return m && `AMAS-${m[1]}-${m[2]}`; };
async function checkCode(raw) {
  const code = normCode(raw);
  if (!code) return verdict('invalid', 'Not an AMAS pass', 'This isn’t one of our QR codes.', '', String(raw).trim().slice(0, 28));
  const r = await checkInReq(code);
  if (r.status === 'checked-in') verdict('ok', 'Valid · Access granted', r.name, [r.ageRange && `Age ${r.ageRange}`, code].filter(Boolean).join(' · '));
  else if (r.status === 'already') verdict('already', 'Already used', r.name, `First scanned ${fmtTime(r.checkedInAt)}${r.checkedInBy ? ` by ${r.checkedInBy}` : ''}`);
  else if (r.http === 403) verdict('invalid', 'Not allowed', 'Your account can’t scan passes.');
  else if (r.status !== 'signed-out') verdict('invalid', 'Not a valid pass', 'No registration matches this code.', code, code);
}
function verdict(s, title, who = '', meta = '', logText = '') {
  const v = $('#verdict'); v.dataset.s = s;
  if (s === 'idle') { v.innerHTML = `${icon('scan', 'xl')}<h2>Ready to scan</h2><p>Results appear here, large enough to read at arm’s length.</p>`; return; }
  v.innerHTML = `${icon({ ok: 'check-circle', already: 'alert', invalid: 'x-circle' }[s], 'xl')}<h2>${esc(title)}</h2>${who ? `<p class="v-who">${esc(who)}</p>` : ''}${meta ? `<p class="v-meta">${esc(meta)}</p>` : ''}`;
  v.classList.remove('flash'); void v.offsetWidth; v.classList.add('flash');
  v.scrollIntoView({ block: 'nearest' }); // single-column layouts: make sure the result is on screen
  SC[s]++; $('#scOk').textContent = SC.ok; $('#scUsed').textContent = SC.already; $('#scBad').textContent = SC.invalid;
  const li = document.createElement('li');
  li.innerHTML = `<span class="badge ${{ ok: 'ok', already: 'wait', invalid: 'bad' }[s]}">${{ ok: 'Granted', already: 'Used', invalid: 'Invalid' }[s]}</span><b class="grow">${esc(logText || who || title)}</b><span class="sub">${new Date().toLocaleTimeString('en-GB')}</span>`;
  $('#log').prepend(li); while ($('#log').children.length > 30) $('#log').lastChild.remove();
  beep(s); navigator.vibrate?.(s === 'ok' ? 80 : [80, 60, 80]);
  if (s === 'ok') changedQuiet();
}
const changedQuiet = () => { statsAt = 0; };
$('#manual').onsubmit = async e => { e.preventDefault(); await checkCode(e.target.code.value); e.target.reset(); e.target.code.focus(); };
async function startCam() {
  const AC = window.AudioContext || window.webkitAudioContext; if (AC) audio ??= new AC(); // unlock sound inside the tap
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); }
  catch { $('#camMsg').textContent = 'Camera blocked. Allow camera access in the browser, or type the code below.'; return; }
  const v = $('#video'); v.srcObject = stream; v.hidden = false; await v.play();
  $('#vfIdle').hidden = true; $('#vfFrame').hidden = $('#vfLine').hidden = $('#camStop').hidden = false;
  scanning = true;
  const detector = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
  if (!detector && !window.jsQR) await new Promise(ok => document.head.append(Object.assign(document.createElement('script'), { src: '/vendor/jsQR.js', onload: ok })));
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  (async function tick() {
    if (!scanning) return;
    let val = '';
    try {
      if (v.readyState >= 2) {
        if (detector) val = (await detector.detect(v))[0]?.rawValue || '';
        else { cv.width = v.videoWidth; cv.height = v.videoHeight; cx.drawImage(v, 0, 0); val = jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height)?.data || ''; }
      }
    } catch { /* a frame that can't be read is just skipped */ }
    if (val && (val !== lastCode || Date.now() - lastAt > 4000)) { lastCode = val; lastAt = Date.now(); await checkCode(val); await new Promise(r => setTimeout(r, 1500)); }
    setTimeout(tick, 150);
  })();
}
function stopCam() {
  scanning = false; stream?.getTracks().forEach(t => t.stop()); stream = null;
  $('#video').hidden = true; $('#vfFrame').hidden = $('#vfLine').hidden = $('#camStop').hidden = true; $('#vfIdle').hidden = false;
  $('#camMsg').textContent = 'Start the camera to scan guests’ QR passes.';
}
$('#camBtn').onclick = startCam;
$('#camStop').onclick = stopCam;

/* ---------- activity log ---------- */
const A = { q: '', action: '', page: 1, size: 25 };
$('#aAction').innerHTML = '<option value="">All actions</option>' + Object.entries(ACTIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
const detailText = d => Object.entries(d || {}).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))
  .map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${k === 'checkedInAt' ? fmtTime(v) : Array.isArray(v) ? v.join(', ') : v}`).join(' · ');
const auditTone = a => (/failed|invalid|deleted|removed/.test(a) ? 'bad' : /already|undone/.test(a) ? 'wait' : /check-in$|^login$/.test(a) ? 'ok' : 'info');
let auditLoaded = false;
async function loadAudit() {
  const tb = $('#arows');
  if (!auditLoaded) tb.innerHTML = skeletonRows(6); else tb.classList.add('loading');
  let r;
  try { r = await api('/audit?' + new URLSearchParams(Object.entries({ q: A.q, action: A.action, page: A.page, size: A.size }).filter(([, v]) => v !== ''))); }
  catch (e) { tb.classList.remove('loading'); return void toast(e.message, 'bad'); }
  auditLoaded = true; A.page = r.page; tb.classList.remove('loading');
  tb.innerHTML = r.rows.length ? r.rows.map((e, i) => `<tr class="row" style="--i:${Math.min(i, 12)}">
    <td class="c-when"><span class="cell-2"><span>${fmtDate(e.at)}</span><span class="sub">${fmtClock(e.at)}</span></span></td>
    <td class="c-who">${e.by ? `<div class="who">${avatar(e.by, 'xs')}<div class="who-t"><b>${esc(e.by)}</b><span class="sub">${esc(e.byEmail)}</span></div></div>` : `<span class="sub">${esc(e.byEmail || 'Unknown')}</span>`}</td>
    <td class="c-action"><span class="badge ${auditTone(e.action)}">${esc(ACTIONS[e.action] || e.action)}</span></td>
    <td class="c-detail"><span class="cell-2">${e.target ? `<span class="mono-t"><b>${esc(e.target)}</b></span>` : ''}<span class="sub">${esc(detailText(e.detail))}</span></span></td></tr>`).join('')
    : `<tr><td colspan="4">${emptyState('history', 'Nothing logged yet', 'Sign-ins, scans and changes show up here.')}</td></tr>`;
  renderPager($('#apager'), { ...r, size: A.size }, [25, 50, 100], p => { A.page = p; loadAudit(); }, s => { A.size = s; A.page = 1; loadAudit(); });
}
$('#aq').addEventListener('input', debounce(() => { A.q = $('#aq').value.trim(); A.page = 1; loadAudit(); }));
$('#aAction').onchange = e => { A.action = e.target.value; A.page = 1; loadAudit(); };

/* ---------- team ---------- */
let users = [];
$('#roleGrid').innerHTML = Object.entries(ROLES).map(([r, [text, perms]]) => `<div><span><span class="badge ${r === 'super-admin' ? 'info' : 'plain'}">${roleLabel(r)}</span></span><p>${esc(text)}</p><p class="sub">${perms.map(p => PERMS[p][0]).join(' · ')}</p></div>`).join('');
async function loadTeam() {
  try { users = (await api('/users')).users; } catch (e) { return void toast(e.message, 'bad'); }
  $('#users').innerHTML = users.map((u, i) => `<tr class="row" data-id="${u.id}" style="--i:${i}">
    <td class="c-who"><div class="who">${avatar(u.name)}<div class="who-t"><b>${esc(u.name)}${u.id === me.id ? ' <span class="pill">You</span>' : ''}</b><span class="sub">${esc(u.email)}</span></div></div></td>
    <td class="c-role"><span class="badge ${u.role === 'super-admin' ? 'info' : 'plain'}">${roleLabel(u.role)}</span></td>
    <td class="c-access">${u.role === 'super-admin' ? '<span class="sub">Full access</span>' : `${u.perms.slice(0, 3).map(p => `<span class="pill">${esc(PERMS[p][0])}</span>`).join(' ')}${u.perms.length > 3 ? ` <span class="pill">+${u.perms.length - 3}</span>` : ''}`}</td>
    <td class="c-status"><span class="badge ${u.active ? 'ok' : 'off'}">${u.active ? 'Active' : 'Disabled'}</span></td>
    <td class="c-last"><span class="sub">${u.lastLoginAt ? fmtTime(u.lastLoginAt) : 'Never'}</span></td>
    <td class="c-menu"><button class="icon-btn" type="button" data-act="menu" aria-haspopup="menu" aria-label="Actions for ${esc(u.name)}">${icon('more')}</button></td></tr>`).join('');
}
$('#users').addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const u = users.find(x => x.id === b.closest('tr').dataset.id), self = u.id === me.id;
  openMenu(b, [
    { label: 'Edit member', icon: 'edit', run: () => openUser(u) },
    !self && { label: u.active ? 'Disable account' : 'Enable account', icon: u.active ? 'ban' : 'check-circle', run: () => toggleActive(u) },
    !self && { divider: true },
    !self && { label: 'Remove member', icon: 'trash', danger: true, run: () => removeUser(u) },
  ]);
});
async function toggleActive(u) {
  if (u.active && !await confirmBox({ title: `Disable ${u.name}?`, body: 'They are signed out straight away and can’t sign in until you enable the account again.', ok: 'Disable account', danger: true, ic: 'ban' })) return;
  try { await api('/users/' + u.id, { method: 'PATCH', body: { active: !u.active } }); toast(u.active ? 'Account disabled' : 'Account enabled', 'ok'); } catch (e) { toast(e.message, 'bad'); }
  loadTeam();
}
async function removeUser(u) {
  if (!await confirmBox({ title: `Remove ${u.name}?`, body: 'They lose access immediately. Their past activity stays in the log.', ok: 'Remove member', danger: true, ic: 'trash' })) return;
  try { await api('/users/' + u.id, { method: 'DELETE' }); toast('Member removed', 'ok'); } catch (e) { toast(e.message, 'bad'); }
  loadTeam();
}
const uf = $('#userForm'), userDlg = $('#userDlg');
let editing = null;
uf.role.innerHTML = Object.keys(ROLES).map(r => `<option value="${r}">${roleLabel(r)}</option>`).join('');
$('#permList').innerHTML = Object.entries(PERMS).map(([k, [t, s]]) => `<label class="perm"><input type="checkbox" name="perm" value="${k}"><span><b>${t}</b><small>${s}</small></span></label>`).join('');
const setPerms = list => $$('[name=perm]', uf).forEach(c => { c.checked = list.includes(c.value); });
const syncRole = () => { $$('[name=perm]', uf).forEach(c => { c.disabled = uf.role.value === 'super-admin'; }); $('#roleHint').textContent = ROLES[uf.role.value][0]; };
uf.role.onchange = () => { setPerms(ROLES[uf.role.value][1]); syncRole(); };
$('#gen').onclick = () => { uf.password.value = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 54]).join(''); };
function openUser(u) {
  editing = u; uf.reset(); $('#userErr').textContent = '';
  $('#userTitle').textContent = u ? 'Edit team member' : 'Add team member';
  uf.name.value = u?.name ?? ''; uf.email.value = u?.email ?? ''; uf.email.disabled = !!u;
  uf.role.value = u?.role ?? 'scanner'; uf.role.disabled = u?.id === me.id;
  setPerms(u?.perms ?? ROLES.scanner[1]); syncRole();
  uf.password.required = !u; uf.active.checked = u?.active ?? true; $('#activeRow').hidden = !u || u.id === me.id;
  $('#pwHint').textContent = u ? 'Leave empty to keep their password. Setting a new one signs them out everywhere.' : 'Share this with them privately. They can change it after signing in.';
  userDlg.showModal();
}
$('#addUser').onclick = () => openUser(null);
uf.onsubmit = async e => {
  e.preventDefault();
  const body = { name: uf.name.value, role: uf.role.value, perms: $$('[name=perm]:checked', uf).map(c => c.value) };
  if (uf.password.value) body.password = uf.password.value;
  const btn = $('button[type=submit]', uf); btn.disabled = true;
  try {
    if (editing) { body.active = uf.active.checked; await api('/users/' + editing.id, { method: 'PATCH', body }); }
    else await api('/users', { method: 'POST', body: { ...body, email: uf.email.value } });
  } catch (err) { btn.disabled = false; return void ($('#userErr').textContent = err.message); }
  btn.disabled = false; userDlg.close(); toast(editing ? 'Member updated' : 'Member added', 'ok'); loadTeam();
};

/* ---------- own password ---------- */
$('#pwForm').onsubmit = async e => {
  e.preventDefault();
  try { await api('/password', { method: 'POST', body: { current: e.target.current.value, next: e.target.next.value } }); }
  catch (err) { return void ($('#pwErr').textContent = err.message); }
  $('#pwDlg').close(); toast('Password changed', 'ok');
};

/* ---------- boot ---------- */
(async () => {
  try { me = (await (await fetch('/api/admin/me')).json()).user; } catch { /* offline: show the sign-in page */ }
  me ? start() : showLogin();
})();

// Smoke test against a LOCAL server (npm run dev) that uses the Ethereal test inbox. Cleans up after itself: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';

if (process.env.SMTP_HOST) throw new Error('SMTP_HOST is set: the server would send real emails to test addresses, and bounces hurt your sender reputation. Test against a server using the Ethereal inbox.');
const BASE = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
if (!/^http:\/\/(localhost|127\.0\.0\.1)\b/.test(BASE)) throw new Error(`Refusing to test ${BASE}: run this against a local server only.`);
const ADMIN = { email: process.env.SUPERADMIN_EMAIL, password: process.env.SUPERADMIN_PASSWORD };

// two pieces of the dashboard's own code, run here as they are
const appJs = readFileSync(new URL('./public/admin-app.js', import.meta.url), 'utf8');
const normCode = new Function(`return ${appJs.match(/^const normCode = (.*);$/m)[1]}`)();
const parseCsv = new Function(`return ${appJs.match(/^function parseCsv[\s\S]*?^\}$/m)[0]}`)();
assert.deepEqual(parseCsv('name;phone;note\r"Ada ""A"" Obi";\'+2348031234567;"x;y"\r'), [{ name: 'Ada "A" Obi', phone: '+2348031234567', note: 'x;y' }], 'CR line ends, semicolons, quotes, formula guard');

// The door scanner reads the code out of the QR link. The live domain reads like a code too ("AMASFOUNdation"), which once broke it.
for (const [scanned, code] of [
  ['https://www.amasfoundation.org/t/AMAS-K7QX-4MNP', 'AMAS-K7QX-4MNP'],
  ['https://amas-nopaw.vercel.app/t/AMAS-K7QX-4MNP', 'AMAS-K7QX-4MNP'],
  [' amas-k7qx-4mnp ', 'AMAS-K7QX-4MNP'],
  ['https://www.amasfoundation.org/', null],
]) assert.equal(normCode(scanned), code, scanned);

// A real mail domain is needed because the server checks MX records. Ethereal captures everything, so nothing is delivered.
const startedAt = new Date();
const user = `amassmoke${Date.now()}`;
const email = `${user}@gmail.com`;
const dotted = `${user.slice(0, 4)}.${user.slice(4)}@gmail.com`; // the same inbox to Gmail
const tagged = `${user}+family@googlemail.com`; // also the same inbox

const call = (path, body, headers = {}, method = body === undefined ? 'GET' : 'POST') =>
  fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(method !== 'GET' && { 'x-requested-with': 'amas' }), ...headers }, body: body && JSON.stringify(body) })
    .then(async r => ({ http: r.status, cookie: r.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), ...(await r.json().catch(() => ({}))) }));
const as = cookie => ({ cookie }); // act as a signed-in staff member
const person = over => ({ name: 'Ada Test', email, phone: '0803 123 4567', ageRange: '21-35', heardFrom: 'WhatsApp', attending: 'yes', transport: 'no', ...over });
const errorKeys = async over => Object.keys((await call('/api/register', person(over))).errors ?? {});

const mongo = await new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017').connect();
const db = mongo.db('amas').collection('registrations');
try {
  let r = await call('/api/register', { name: 'A', email: 'nope', phone: '12', ageRange: '99', heardFrom: { $ne: 1 } });
  assert.equal(r.http, 400);
  assert.deepEqual(Object.keys(r.errors), ['name', 'email', 'phone', 'ageRange', 'heardFrom', 'attending']);
  assert.equal((await call('/api/register', person({ website: 'spam.example' }))).http, 400, 'honeypot');
  for (const bad of ['someone@example.com', 'someone@no-such-domain.test']) // null MX, no such domain
    assert.deepEqual(await errorKeys({ email: bad }), ['email'], `rejects ${bad}`);
  for (const bad of ['0803 123 456', '447700900123', '+234 123 456 7890'])
    assert.deepEqual(await errorKeys({ phone: bad }), ['phone'], `rejects phone ${bad}`);

  r = await call('/api/register', person());
  assert.equal(r.http, 201);
  assert.equal(r.emailed, true, 'ticket email sent');
  assert.match(r.code, /^AMAS-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const { code } = r;
  const ada = await db.findOne({ code });
  assert.deepEqual([ada.phone, ada.inbox], ['+2348031234567', email], 'phone stored as +234…, inbox recorded');

  r = await call('/api/register', person({ name: '  ada   TEST ', email: dotted, phone: '+234 0803 123 4567' }));
  assert.equal(r.status, 'exists', 'same person, even through a Gmail alias');
  assert.equal(r.code, undefined, 'an existing pass is never shown on screen');

  r = await call('/api/register', person({ name: 'Tolu Test', ageRange: '12 & below', email: tagged, phone: '+44 7700 900123' }));
  assert.equal(r.http, 201, 'family member can share the email');
  assert.notEqual(r.code, code);
  assert.equal((await db.findOne({ code: r.code })).phone, '+447700900123', 'foreign numbers keep their country code');

  r = await call('/api/register', person({ name: 'Kemi Test', attending: 'no', phone: '234 803 123 4567' }));
  assert.equal(r.status, 'declined');
  assert.equal(r.code, undefined);
  assert.equal((await call('/api/register', person({ name: 'Kemi Test' }))).http, 201, 'can change their mind');

  const t = await call(`/api/tickets/${code.toLowerCase()}`);
  assert.equal(t.name, 'Ada Test');
  assert.ok(t.qr.startsWith('data:image/png;base64,'));
  assert.equal(t.email ?? t.phone ?? t.inbox, undefined, 'pass page leaks no contact details');

  assert.equal((await call(`/api/tickets/${code}/checkin`, null)).http, 401, 'the public cannot scan');
  assert.equal((await call(`/api/tickets/${code}/checkin`, null, as('amas_session=forged.value'))).http, 401, 'forged session');
  assert.equal((await call('/api/admin/registrations')).http, 401, 'registrant list needs sign-in');

  if (ADMIN.password) {
    assert.equal((await call('/api/admin/login', { email: ADMIN.email, password: 'wrong-password' })).http, 401);
    r = await call('/api/admin/login', ADMIN);
    assert.equal(r.http, 200);
    const boss = as(r.cookie);
    assert.equal(r.user.role, 'super-admin');

    // team: a scanner can only scan, a viewer can only look
    const mk = (role, n) => call('/api/admin/users', { name: `${role} Test`, email: `amas-${n}-${user}@gmail.com`, role, password: 'a-long-password-1' }, boss);
    assert.equal((await mk('scanner', 'sc')).http, 201);
    assert.equal((await mk('scanner', 'sc')).http, 409, 'duplicate staff email');
    assert.equal((await mk('viewer', 'vw')).http, 201);
    assert.equal((await call('/api/admin/users', { name: 'X Test', email: `x-${user}@gmail.com`, role: 'admin', password: 'short' }, boss)).http, 400, 'short password');
    const scanner = as((await call('/api/admin/login', { email: `amas-sc-${user}@gmail.com`, password: 'a-long-password-1' })).cookie);
    const viewer = as((await call('/api/admin/login', { email: `amas-vw-${user}@gmail.com`, password: 'a-long-password-1' })).cookie);
    assert.equal((await call('/api/admin/users', undefined, scanner)).http, 403, 'only super-admins manage the team');
    assert.equal((await call('/api/admin/registrations', undefined, scanner)).http, 403, 'scanners cannot browse registrants');
    assert.equal((await call(`/api/tickets/${code}/checkin`, null, viewer)).http, 403, 'viewers cannot scan');
    assert.equal((await call('/api/admin/export?format=csv', undefined, viewer)).http, 403, 'viewers cannot export');
    assert.equal((await call('/api/admin/registrations', undefined, viewer)).http, 200);
    assert.equal((await call(`/api/tickets/${code}/checkin`, null, { cookie: scanner.cookie })).http, 200 , 'scanner can scan');
    r = await call(`/api/tickets/${code}/checkin`, null, as(boss.cookie));
    assert.equal(r.status, 'already', 'a pass works once');
    assert.ok(r.checkedInAt);
    assert.equal((await call('/api/tickets/AMAS-ZZZZ-ZZZZ/checkin', null, boss)).http, 404);
    assert.equal((await call('/api/admin/me', undefined, { cookie: '' })).user, null);

    // lists, filters, pagination, exports
    r = await call(`/api/admin/registrations?q=${user.slice(0, 12)}&size=10&sort=name&dir=asc`, undefined, boss);
    assert.ok(r.total >= 3 && r.rows.length === Math.min(10, r.total) && r.pages >= 1);
    r = await call(`/api/admin/registrations?q=${user}&status=checked`, undefined, boss);
    assert.deepEqual(r.rows.map(d => d.code), [code], 'filter by visited');
    assert.equal((await call(`/api/admin/registrations?q=${user}&size=10&page=99`, undefined, boss)).page, 1, 'page is clamped');
    r = await call('/api/admin/stats', undefined, boss);
    assert.ok(r.checkedIn >= 1 && r.passes >= r.checkedIn && Array.isArray(r.perDay));
    const get = f => fetch(`${BASE}/api/admin/export?format=${f}&q=${user}`, { headers: boss });
    assert.match(await (await get('csv')).text(), /Ada Test/);
    assert.equal((await (await get('json')).json())[0].name.length > 0, true);
    assert.equal((await (await get('xlsx')).arrayBuffer()).byteLength > 500, true);
    assert.equal((await call('/api/admin/audit', undefined, viewer)).http, 403, 'activity log needs audit access');
    r = await call(`/api/admin/audit?q=${code}`, undefined, boss);
    assert.ok(r.rows.some(e => e.action === 'check-in') && r.rows.some(e => e.action === 'scan-already-used'), 'scans are logged');
    assert.equal((await call(`/api/admin/registrations/${code}`, null, scanner, 'DELETE')).http, 403, 'scanners cannot delete');
    await call('/api/admin/registrations/' + code + '/undo-checkin', null, boss);
    assert.equal((await call(`/api/tickets/${code}/checkin`, null, scanner)).status, 'checked-in', 'undo makes the pass usable again');
    const tolu = await db.findOne({ name: 'Tolu Test', inbox: email });
    assert.equal((await call(`/api/admin/registrations/${tolu.code}`, null, boss, 'DELETE')).http, 200);
    assert.equal(await db.findOne({ code: tolu.code }), null, 'registration deleted');
    assert.equal((await call('/api/admin/audit?action=registration-deleted', undefined, boss)).rows[0].detail.name, 'Tolu Test', 'deletion is logged with who it was');
    await call('/api/register', person({ name: 'Tolu Test', ageRange: '12 & below', email: tagged, phone: '+44 7700 900123' })); // keep the 10-pass count the cap test below relies on

    // import: everything is re-checked, people already there are skipped, a preview writes nothing
    const rows = [
      { 'Full Name': `Import ${user}`, 'Phone Number': '08031234567', Age: '21–35', extra: 'ignored' }, // spreadsheet headings, no email
      { name: 'Ada Test', email }, // already registered
      { name: `Import ${user}`, email: 'nope' },
    ];
    r = await call('/api/admin/import', { rows, dryRun: true }, boss);
    assert.deepEqual([r.ready, r.skipped, r.added], [1, 2, 0]);
    assert.equal(await db.findOne({ name: `Import ${user}` }), null, 'a preview writes nothing');
    assert.equal((await call('/api/admin/import', { rows }, scanner)).http, 403, 'scanners cannot import');
    assert.equal((await call('/api/admin/import', { rows, file: 'list.csv' }, boss)).added, 1);
    const imp = await db.findOne({ name: `Import ${user}` });
    assert.deepEqual([imp.phone, imp.ageRange, imp.attending, imp.checkedInAt], ['+2348031234567', '21-35', true, null]);
    assert.equal((await call(`/api/tickets/${imp.code}/checkin`, null, scanner)).status, 'checked-in', 'an imported person can be checked in');
    assert.equal((await call('/api/admin/import', { rows }, boss)).added, 0, 'importing the same file again adds nobody');
    const many = Array.from({ length: 400 }, (_, i) => ({ name: `Import ${user} ${i}`, phone: `0803${String(i).padStart(7, '0')}` }));
    assert.equal((await call('/api/admin/import', { rows: many, dryRun: true }, boss)).ready, 400, 'bigger than the 20kb limit on other routes');

    // a downloaded CSV restores a deleted person: same pass, still checked in
    const kept = await db.findOne({ code: imp.code });
    const backup = parseCsv(await (await fetch(`${BASE}/api/admin/export?format=csv&q=${encodeURIComponent(`Import ${user}`)}`, { headers: boss })).text());
    await call(`/api/admin/registrations/${imp.code}`, null, boss, 'DELETE');
    assert.equal((await call('/api/admin/import', { rows: backup }, boss)).added, 1);
    const back = await db.findOne({ name: `Import ${user}` });
    assert.deepEqual([back.code, back.phone, back.checkedInAt?.getTime()], [kept.code, kept.phone, kept.checkedInAt.getTime()]);
  } else console.log('(SUPERADMIN_EMAIL/PASSWORD not in env, skipped staff tests)');

  assert.deepEqual(await errorKeys({ name: 'Ride Test', transport: undefined }), ['transport'], 'attendees must answer the transport question');
  assert.deepEqual(await errorKeys({ name: 'Ride Test', transport: 'yes' }), ['pickup'], 'riders must give a pickup area');
  assert.equal((await call('/api/register', person({ name: 'Ride Test', transport: 'yes', pickup: '  Ikorodu   Garage ' }))).http, 201);
  const ride = await db.findOne({ inbox: email, nameKey: 'ride test' });
  assert.deepEqual([ride.transport, ride.pickup], [true, 'Ikorodu Garage'], 'pickup stored, tidied');

  // Ada, Tolu, Kemi, Ride + 6 guests = 10 passes on one inbox, whichever alias was typed
  for (let i = 0; i < 6; i++) await call('/api/register', person({ name: `Guest ${i} Test`, attending: 'no', email: i % 2 ? dotted : email }));
  assert.equal((await call('/api/register', person({ name: 'One Too Many', email: tagged }))).http, 429, 'Gmail aliases share the per-email cap');

  console.log('✅ all checks passed');
} finally {
  await db.deleteMany({ inbox: email });
  await db.deleteMany({ name: `Import ${user}` });
  await mongo.db('amas').collection('audit').deleteMany({ at: { $gte: startedAt } }); // local DB only: the test refuses non-local servers
  await mongo.db('amas').collection('users').deleteMany({ email: { $in: [`amas-sc-${user}@gmail.com`, `amas-vw-${user}@gmail.com`] } });
  await mongo.close();
}

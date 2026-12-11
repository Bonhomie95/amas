// Staff accounts, roles, check-in and the admin dashboard API. Mounted by server.js.
import express from 'express';
import { ObjectId } from 'mongodb';
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';

const scryptAsync = promisify(scrypt);
const hashPw = async pw => { const s = randomBytes(16); return `${s.toString('hex')}$${(await scryptAsync(pw, s, 64)).toString('hex')}`; };
const checkPw = async (pw, stored) => {
  const [s, h] = stored.split('$');
  return timingSafeEqual(await scryptAsync(pw, Buffer.from(s, 'hex'), 64), Buffer.from(h, 'hex'));
};

// delete = remove registrations · audit = read the activity log
// scan = check passes in (also unlocks the dashboard's camera scanner) · view = see registrants and charts · export = download data · manage = import people, undo check-ins, resend passes.
// Team management is for super-admins only, whatever their permissions say.
export const PERMS = ['scan', 'view', 'export', 'manage', 'delete', 'audit'];
export const ROLES = { 'super-admin': PERMS, admin: ['scan', 'view', 'export', 'manage'], scanner: ['scan'], viewer: ['view'] };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SESSION_HOURS = 12;
const MAX_FAILS = 5, LOCK_MIN = 15;

export async function mountAdmin(app, { mongo, regs, env, secure, sendTicket, AGE_RANGES, SOURCES, line, normPhone, PHONE_OK, inboxOf, newCode }) {
  const users = mongo.db('amas').collection('users');
  await users.createIndex({ email: 1 }, { unique: true });
  const audit = mongo.db('amas').collection('audit');
  await audit.createIndex({ at: -1 });
  // Who did what. Never blocks the action it records. `u` is the acting user, or null for a failed sign-in.
  const record = (u, action, target = '', detail = {}) =>
    audit.insertOne({ at: new Date(), by: u?.name ?? null, byEmail: u?.email ?? detail.email ?? null, action, target, detail }).catch(e => console.error('audit failed', e.message));

  const DUMMY = await hashPw('not-a-real-password'); // unknown emails cost the same time as wrong passwords
  const SECRET = env.SESSION_SECRET || (env.VERCEL ? '' : randomBytes(32).toString('hex')); // on Vercel a random secret would differ per instance
  if (!SECRET) console.warn('⚠️  SESSION_SECRET is not set, so staff login is disabled. Add it in Vercel → Settings → Environment Variables.');

  // ---------- first super-admin ----------
  if (!(await users.findOne({ role: 'super-admin' }))) {
    let email = (env.SUPERADMIN_EMAIL || '').trim().toLowerCase(), pw = env.SUPERADMIN_PASSWORD || '';
    if (!email && !pw && !env.VERCEL) { // local dev convenience: make one and print it once
      email = 'admin@amas.local'; pw = randomBytes(9).toString('base64url');
      console.log(`🔑 No super-admin existed, so one was created. Sign in at /admin with ${email} / ${pw}`);
    }
    if (EMAIL.test(email) && pw.length >= 10) {
      await users.insertOne({ name: 'Super admin', email, role: 'super-admin', perms: PERMS, active: true, tv: 0, fails: 0, pw: await hashPw(pw), createdAt: new Date() })
        .catch(e => { if (e.code !== 11000) throw e; console.warn(`⚠️  ${email} already exists but is not a super-admin; change its role in the database.`); });
    } else console.warn('⚠️  There is no super-admin. Set SUPERADMIN_EMAIL and SUPERADMIN_PASSWORD (10+ characters) and redeploy.');
  }

  // ---------- sessions: a signed cookie, re-checked against the user record on every request ----------
  const sign = s => createHmac('sha256', SECRET).update(s).digest('base64url');
  const cookieOpts = `; HttpOnly; SameSite=Lax; Path=/${secure ? '; Secure' : ''}`;
  const setSession = (res, u) => {
    const body = Buffer.from(JSON.stringify({ u: String(u._id), v: u.tv, e: Date.now() + SESSION_HOURS * 3600e3 })).toString('base64url');
    res.append('set-cookie', `amas_session=${body}.${sign(body)}${cookieOpts}; Max-Age=${SESSION_HOURS * 3600}`);
  };
  const cookie = req => req.get('cookie')?.split(/;\s*/).map(c => c.split(/=(.*)/s)).find(([k]) => k === 'amas_session')?.[1];
  async function sessionUser(req) {
    const [body = '', sig = ''] = (SECRET && cookie(req))?.split('.') ?? [];
    const good = Buffer.from(SECRET ? sign(body) : ''), got = Buffer.from(sig);
    if (!body || good.length !== got.length || !timingSafeEqual(good, got)) return null;
    let p; try { p = JSON.parse(Buffer.from(body, 'base64url')); } catch { return null; }
    if (!(p.e > Date.now()) || !ObjectId.isValid(p.u)) return null;
    return users.findOne({ _id: new ObjectId(p.u), active: true, tv: p.v }, { projection: { pw: 0 } });
  }
  const can = (u, perm) => u.role === 'super-admin' || u.perms.includes(perm);
  const pub = u => ({ id: String(u._id), name: u.name, email: u.email, role: u.role, perms: u.role === 'super-admin' ? PERMS : u.perms, active: u.active, lastLoginAt: u.lastLoginAt ?? null, createdAt: u.createdAt });

  // need('scan') etc.; need('team') = super-admin only. State-changing calls must carry a custom header, which other sites can't send.
  const need = perm => async (req, res, next) => {
    if (req.method !== 'GET' && req.get('x-requested-with') !== 'amas') return res.status(400).json({ error: 'Bad request.' });
    const u = await sessionUser(req);
    if (!u) return res.status(401).json({ error: 'Please sign in.' });
    if (perm && (perm === 'team' ? u.role !== 'super-admin' : !can(u, perm))) return res.status(403).json({ error: 'You don’t have access to this.' });
    req.user = u; next();
  };

  // ---------- sign in / out ----------
  app.get('/api/admin/me', async (req, res) => { const u = await sessionUser(req); res.json({ user: u && pub(u) }); });

  app.post('/api/admin/login', async (req, res) => {
    if (req.get('x-requested-with') !== 'amas') return res.status(400).json({ error: 'Bad request.' });
    if (!SECRET) return res.status(503).json({ error: 'Staff login isn’t set up yet (SESSION_SECRET is missing).' });
    const email = String(req.body?.email ?? '').trim().toLowerCase(), pw = String(req.body?.password ?? '').slice(0, 200);
    const u = await users.findOne({ email, active: true });
    if (u?.lockUntil > new Date()) return res.status(429).json({ error: `Too many wrong passwords. Try again in ${Math.ceil((u.lockUntil - Date.now()) / 60000)} minute(s).` });
    const ok = await checkPw(pw, u?.pw ?? DUMMY).catch(() => false);
    if (!u || !ok) {
      if (u) { // lock after MAX_FAILS wrong passwords in a row
        const { value } = await users.findOneAndUpdate({ _id: u._id }, { $inc: { fails: 1 } }, { returnDocument: 'after', includeResultMetadata: true });
        if (value.fails >= MAX_FAILS) await users.updateOne({ _id: u._id }, { $set: { fails: 0, lockUntil: new Date(Date.now() + LOCK_MIN * 60000) } });
      }
      await record(null, 'login-failed', email, { email });
      return res.status(401).json({ error: 'Wrong email or password.' });
    }
    await users.updateOne({ _id: u._id }, { $set: { fails: 0, lastLoginAt: new Date() }, $unset: { lockUntil: 1 } });
    setSession(res, u);
    await record(u, 'login');
    res.json({ user: pub(u) });
  });

  app.post('/api/admin/logout', (req, res) => { res.append('set-cookie', `amas_session=${cookieOpts}; Max-Age=0`); res.json({ ok: true }); });

  app.post('/api/admin/password', need(), async (req, res) => {
    const { current = '', next = '' } = req.body ?? {};
    const u = await users.findOne({ _id: req.user._id });
    if (!(await checkPw(String(current), u.pw).catch(() => false))) return res.status(400).json({ error: 'Your current password is wrong.' });
    if (String(next).length < 10) return res.status(400).json({ error: 'Use at least 10 characters.' });
    const tv = u.tv + 1; // signs out every other device
    await users.updateOne({ _id: u._id }, { $set: { pw: await hashPw(String(next)), tv } });
    setSession(res, { ...u, tv });
    await record(req.user, 'password-changed');
    res.json({ ok: true });
  });

  // ---------- check-in (one scan per pass) ----------
  const PUBLIC_FIELDS = { projection: { _id: 0, name: 1, code: 1, ageRange: 1, checkedInAt: 1 } };
  app.post('/api/tickets/:code/checkin', need('scan'), async (req, res) => {
    const code = req.params.code.toUpperCase();
    const t = await regs.findOneAndUpdate( // atomic: of two simultaneous scans only one matches checkedInAt: null
      { code, attending: true, checkedInAt: null },
      { $set: { checkedInAt: new Date(), checkedInBy: req.user.name } },
      { ...PUBLIC_FIELDS, returnDocument: 'after' },
    );
    if (t) { await record(req.user, 'check-in', code, { name: t.name }); return res.json({ status: 'checked-in', ...t }); }
    const prev = await regs.findOne({ code, attending: true }, { projection: { ...PUBLIC_FIELDS.projection, checkedInBy: 1 } });
    if (!prev) { await record(req.user, 'scan-invalid', code); return res.status(404).json({ status: 'invalid', error: 'No pass with this code.' }); }
    await record(req.user, 'scan-already-used', code, { name: prev.name });
    res.status(409).json({ status: 'already', ...prev });
  });

  app.post('/api/admin/registrations/:code/undo-checkin', need('manage'), async (req, res) => {
    const r = await regs.updateOne({ code: req.params.code.toUpperCase() }, { $set: { checkedInAt: null }, $unset: { checkedInBy: 1 } });
    if (r.matchedCount) await record(req.user, 'check-in-undone', req.params.code.toUpperCase());
    res.status(r.matchedCount ? 200 : 404).json({ ok: !!r.matchedCount });
  });

  app.delete('/api/admin/registrations/:code', need('delete'), async (req, res) => {
    const d = await regs.findOneAndDelete({ code: req.params.code.toUpperCase() });
    if (!d) return res.status(404).json({ error: 'Not found.' });
    const { name, email, phone, ageRange, attending, checkedInAt } = d; // kept in the log so a mistaken delete can be re-entered
    await record(req.user, 'registration-deleted', d.code, { name, email, phone, ageRange, attending, checkedInAt });
    res.json({ ok: true });
  });

  app.post('/api/admin/registrations/:code/resend', need('manage'), async (req, res) => {
    const d = await regs.findOne({ code: req.params.code.toUpperCase(), attending: true });
    if (!d) return res.status(404).json({ error: 'No pass with this code.' });
    if (!d.email) return res.status(400).json({ error: 'This person has no email address.' });
    await record(req.user, 'pass-resent', d.code, { email: d.email });
    res.json(await sendTicket(d));
  });

  // ---------- registrants: list, filters, export ----------
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function filterOf(q) {
    const f = {}, and = [];
    if (q.attending === 'yes') f.attending = true; else if (q.attending === 'no') f.attending = false;
    if (q.status === 'checked') { f.attending = true; f.checkedInAt = { $ne: null }; }
    if (q.status === 'pending') { f.attending = true; f.checkedInAt = null; }
    if (q.transport === 'yes') f.transport = true; else if (q.transport === 'no') f.transport = false;
    if (AGE_RANGES.includes(q.age)) f.ageRange = q.age;
    if (SOURCES.includes(q.source)) f.heardFrom = q.source;
    const day = (v, end) => /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T${end ? '23:59:59.999' : '00:00:00'}+01:00`) : null; // Lagos is UTC+1
    const from = day(q.from), to = day(q.to, true);
    if (from || to) f.createdAt = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
    const term = String(q.q ?? '').trim().slice(0, 80);
    if (term) { const re = new RegExp(esc(term), 'i'); and.push({ $or: ['name', 'email', 'phone', 'code', 'church', 'pickup'].map(k => ({ [k]: re })) }); }
    if (and.length) f.$and = and;
    return f;
  }
  const SORTS = ['name', 'email', 'ageRange', 'heardFrom', 'church', 'attending', 'createdAt', 'checkedInAt', 'code'];
  const sortOf = q => ({ [SORTS.includes(q.sort) ? q.sort : 'createdAt']: q.dir === 'asc' ? 1 : -1, _id: 1 });
  const ROW = { projection: { _id: 0, nameKey: 0, inbox: 0, emailError: 0, updatedAt: 0 } };

  app.get('/api/admin/registrations', need('view'), async (req, res) => {
    const f = filterOf(req.query), size = [10, 25, 50, 100].includes(+req.query.size) ? +req.query.size : 25;
    const total = await regs.countDocuments(f), pages = Math.max(1, Math.ceil(total / size));
    const page = Math.min(Math.max(1, +req.query.page || 1), pages);
    const rows = await regs.find(f, ROW).sort(sortOf(req.query)).skip((page - 1) * size).limit(size).toArray();
    res.json({ rows, total, page, pages, size });
  });

  const COLS = ['name', 'email', 'phone', 'ageRange', 'heardFrom', 'heardFromOther', 'attending', 'transport', 'pickup', 'church', 'assistance', 'prayer', 'updates', 'code', 'createdAt', 'emailedAt', 'checkedInAt', 'checkedInBy'];
  const cell = v => (v instanceof Date ? v.toISOString() : v === true ? 'yes' : v === false ? 'no' : v ?? '');
  const csvCell = v => { // quote, and neutralise =cmd| style formulas that spreadsheets would run
    let s = String(cell(v));
    if (/^[=@\t\r+-]/.test(s) && !/^\+\d+$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const xml = s => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const letter = i => String.fromCharCode(65 + i); // COLS has fewer than 26 entries
  function xlsx(rows) {
    const sheetRow = (cells, r, s = '') => `<row r="${r}">${cells.map((v, i) => `<c r="${letter(i)}${r}" t="inlineStr"${s}><is><t xml:space="preserve">${xml(cell(v))}</t></is></c>`).join('')}</row>`;
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${COLS.length}" width="22" customWidth="1"/></cols><sheetData>${sheetRow(COLS, 1, ' s="1"')}${rows.map((d, i) => sheetRow(COLS.map(k => d[k]), i + 2)).join('')}</sheetData></worksheet>`;
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    return zip([
      ['[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
      ['_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${head}<workbook ${ns} xmlns:r="${rel}"><sheets><sheet name="Registrations" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `${head}<styleSheet ${ns}><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
      ['xl/worksheets/sheet1.xml', sheet],
    ]);
  }
  function zip(files) { // a minimal .zip writer: an .xlsx is just a zip of XML files
    const out = [], dir = []; let off = 0;
    for (const [name, text] of files) {
      const n = Buffer.from(name), raw = Buffer.from(text), c = deflateRawSync(raw), crc = crc32(raw);
      const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(0x21, 12);
      h.writeUInt32LE(crc, 14); h.writeUInt32LE(c.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
      const e = Buffer.alloc(46); e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(20, 4); e.writeUInt16LE(20, 6); e.writeUInt16LE(0x800, 8); e.writeUInt16LE(8, 10); e.writeUInt16LE(0x21, 14);
      e.writeUInt32LE(crc, 16); e.writeUInt32LE(c.length, 20); e.writeUInt32LE(raw.length, 24); e.writeUInt16LE(n.length, 28); e.writeUInt32LE(off, 42);
      out.push(h, n, c); dir.push(e, n); off += 30 + n.length + c.length;
    }
    const cd = Buffer.concat(dir), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    return Buffer.concat([...out, cd, end]);
  }

  app.get('/api/admin/export', need('export'), async (req, res) => {
    const rows = await regs.find(filterOf(req.query), ROW).sort(sortOf(req.query)).toArray();
    const fmt = ['csv', 'json', 'xlsx'].includes(req.query.format) ? req.query.format : 'csv';
    await record(req.user, 'export', fmt, { rows: rows.length });
    const name = `amas-registrations-${new Date().toISOString().slice(0, 10)}.${fmt}`;
    res.set('content-disposition', `attachment; filename="${name}"`).set('cache-control', 'no-store');
    if (fmt === 'json') return res.type('json').send(JSON.stringify(rows.map(d => Object.fromEntries(COLS.map(k => [k, d[k] ?? null]))), null, 2));
    if (fmt === 'xlsx') return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(xlsx(rows));
    res.type('text/csv; charset=utf-8').send('﻿' + [COLS.join(','), ...rows.map(d => COLS.map(k => csvCell(d[k])).join(','))].join('\r\n'));
  });

  // ---------- import: rows the dashboard read from a CSV or JSON file. Everything is checked again here ----------
  const IMPORT_MAX = 2000;
  // header spellings we accept, lower-cased with everything but letters removed; our own export's columns are all here
  const FIELDS = Object.fromEntries(Object.entries({
    name: 'name fullname', first: 'firstname', last: 'lastname surname', email: 'email emailaddress',
    phone: 'phone phonenumber mobile whatsapp whatsappnumber', ageRange: 'agerange age', heardFrom: 'heardfrom source howdidyouhear',
    heardFromOther: 'heardfromother', attending: 'attending', transport: 'transport needtransport', pickup: 'pickup area busstop',
    church: 'church', assistance: 'assistance', prayer: 'prayer prayerrequest', updates: 'updates', code: 'code passcode',
    createdAt: 'createdat registeredat timestamp', emailedAt: 'emailedat', checkedInAt: 'checkedinat', checkedInBy: 'checkedinby',
  }).flatMap(([field, names]) => names.split(' ').map(n => [n, field])));
  const str = v => (['string', 'number', 'boolean'].includes(typeof v) ? String(v).trim() : '');
  const yes = v => /^(yes|y|true|1)$/i.test(v);
  const when = v => (/^\d{4}-\d\d-\d\d/.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v) : null); // ISO only (our exports): in "11/12/2026" either number could be the month

  function readRow(raw) { // → { doc } or { name, reason }
    const f = {};
    for (const [k, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      const field = FIELDS[k.toLowerCase().replace(/[^a-z]/g, '')];
      if (field && !f[field]) f[field] = str(v);
    }
    const g = k => f[k] ?? '';
    const name = line(g('name') || `${g('first')} ${g('last')}`, 80);
    const email = line(g('email'), 254).toLowerCase(), phone = normPhone(line(g('phone'), 24));
    const reason = name.length < 2 ? 'No name'
      : !email && !phone ? 'No email or phone number'
      : email && !EMAIL.test(email) ? `Email looks wrong: ${email}`
      : phone && !PHONE_OK.test(phone) ? `Phone number looks wrong: ${g('phone')}`
      : '';
    if (reason) return { name: name || '(no name)', reason };
    const age = g('ageRange').replace(/[–—]/g, '-'), heard = line(g('heardFrom'), 80);
    const source = SOURCES.find(s => s.toLowerCase() === heard.toLowerCase());
    // only a clear "no" declines: a wrongly declined person would be turned away at the door
    const attending = !/^(no|n|false|0|declined)$/i.test(g('attending')), transport = attending && yes(g('transport'));
    const checkedInAt = attending ? when(g('checkedInAt')) : null, emailedAt = when(g('emailedAt'));
    const code = g('code').toUpperCase();
    return { doc: {
      name, nameKey: name.toLowerCase(), email, ...(email && { inbox: inboxOf(email) }), phone,
      ageRange: AGE_RANGES.includes(age) ? age : '',
      heardFrom: source ?? (heard ? 'Other' : ''), heardFromOther: source === 'Other' ? line(g('heardFromOther'), 80) : !source ? heard : '',
      attending, transport, pickup: transport ? line(g('pickup'), 120) : '',
      church: line(g('church'), 100), assistance: g('assistance').slice(0, 300), prayer: g('prayer').slice(0, 1000), updates: yes(g('updates')),
      ...(/^AMAS-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code) && { code }), // keeps an already-emailed QR working
      createdAt: when(g('createdAt')) ?? new Date(), updatedAt: new Date(), checkedInAt,
      ...(checkedInAt && { checkedInBy: line(g('checkedInBy'), 80) || 'Imported' }), ...(emailedAt && { emailedAt }),
    } };
  }
  // the same person = same name with the same inbox or phone; or the same pass code. Last, what the database's
  // unique index refuses anyway: same name and same email, including no email at all.
  const keysOf = d => [d.email && `i:${d.nameKey}|${d.inbox ?? inboxOf(d.email)}`, d.phone && `p:${d.nameKey}|${d.phone}`, d.code && `c:${d.code}`, `e:${d.nameKey}|${d.email ?? ''}`].filter(Boolean);

  app.post('/api/admin/import', need('manage'), express.json({ limit: '3mb' }), async (req, res) => {
    const { rows, dryRun, file } = req.body ?? {};
    if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'There are no people in that file.' });
    if (rows.length > IMPORT_MAX) return res.status(400).json({ error: `Import up to ${IMPORT_MAX} people at a time. Split the file.` });
    const read = rows.map(readRow), docs = read.flatMap(r => (r.doc ? [r.doc] : []));
    const there = await regs.find({ $or: [{ nameKey: { $in: docs.map(d => d.nameKey) } }, { code: { $in: docs.flatMap(d => d.code ?? []) } }] }, { projection: { _id: 0, code: 1, nameKey: 1, email: 1, inbox: 1, phone: 1 } }).toArray();
    const saved = new Set(there.flatMap(keysOf)), seen = new Set(), ready = [], problems = [];
    read.forEach(({ doc, name, reason }, i) => {
      if (doc) {
        const keys = keysOf(doc), hit = keys.find(k => saved.has(k) || seen.has(k));
        name = doc.name;
        reason = !hit ? '' : hit.startsWith('c:') ? 'Pass code already in use' : saved.has(hit) ? 'Already registered' : 'Appears twice in this file';
        if (hit?.startsWith('e:') && !doc.email) reason += ' (same name, and no email to tell them apart)';
        if (!reason) { keys.forEach(k => seen.add(k)); ready.push({ i, doc }); }
      }
      if (reason) problems.push({ i, name, reason });
    });

    let added = 0;
    if (!dryRun && ready.length) {
      const importedAt = new Date();
      try { added = (await regs.insertMany(ready.map(({ doc }) => ({ ...doc, code: doc.code ?? newCode(), importedAt })), { ordered: false })).insertedCount; }
      catch (e) { // someone registered the same person a moment ago
        if (!e.writeErrors) throw e;
        added = e.result.insertedCount;
        for (const w of [].concat(e.writeErrors)) problems.push({ i: ready[w.index].i, name: ready[w.index].doc.name, reason: 'Already registered' });
      }
      await record(req.user, 'import', line(file, 80), { added, skipped: problems.length });
    }
    problems.sort((a, b) => a.i - b.i);
    res.json({ total: rows.length, ready: ready.length, added, skipped: problems.length, problems: problems.slice(0, 100), sample: ready.slice(0, 5).map(({ doc: { name, email, phone } }) => ({ name, email, phone })) });
  });

  // ---------- numbers for the charts ----------
  app.get('/api/admin/stats', need('view'), async (req, res) => {
    const tz = 'Africa/Lagos';
    const by = (key, n = 12) => [{ $match: { attending: true } }, { $group: { _id: key, n: { $sum: 1 }, in: { $sum: { $cond: [{ $ne: ['$checkedInAt', null] }, 1, 0] } } } }, { $sort: { n: -1 } }, { $limit: n }];
    const [r] = await regs.aggregate([{ $facet: {
      totals: [{ $group: { _id: null, all: { $sum: 1 }, passes: { $sum: { $cond: ['$attending', 1, 0] } }, in: { $sum: { $cond: [{ $ne: ['$checkedInAt', null] }, 1, 0] } }, riders: { $sum: { $cond: [{ $and: ['$attending', '$transport'] }, 1, 0] } } } }],
      perDay: [{ $match: { attending: true } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: tz } }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }],
      perHour: [{ $match: { checkedInAt: { $ne: null } } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d %H:00', date: '$checkedInAt', timezone: tz } }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }],
      age: by('$ageRange'), source: by('$heardFrom'),
    } }]).toArray();
    const t = r.totals[0] ?? { all: 0, passes: 0, in: 0, riders: 0 };
    const list = a => a.filter(x => x._id).map(x => ({ k: x._id, n: x.n, in: x.in })); // imported people may have no age or source
    res.json({ registrations: t.all, passes: t.passes, declined: t.all - t.passes, checkedIn: t.in, riders: t.riders, perDay: list(r.perDay), perHour: list(r.perHour), age: list(r.age), source: list(r.source) });
  });

  // ---------- activity log ----------
  app.get('/api/admin/audit', need('audit'), async (req, res) => {
    const f = {}, term = String(req.query.q ?? '').trim().slice(0, 80), size = [25, 50, 100].includes(+req.query.size) ? +req.query.size : 25;
    if (/^[a-z-]{2,30}$/.test(req.query.action ?? '')) f.action = req.query.action;
    if (term) { const re = new RegExp(esc(term), 'i'); f.$or = ['by', 'byEmail', 'target', 'detail.name'].map(k => ({ [k]: re })); }
    const total = await audit.countDocuments(f), pages = Math.max(1, Math.ceil(total / size)), page = Math.min(Math.max(1, +req.query.page || 1), pages);
    const rows = await audit.find(f, { projection: { _id: 0 } }).sort({ at: -1 }).skip((page - 1) * size).limit(size).toArray();
    res.json({ rows, total, page, pages });
  });

  // ---------- team (super-admin only) ----------
  const permsOf = (role, perms) => (role === 'super-admin' ? PERMS : Array.isArray(perms) ? PERMS.filter(p => perms.includes(p)) : ROLES[role]);
  const goodPw = pw => typeof pw === 'string' && pw.length >= 10 && pw.length <= 200;

  app.get('/api/admin/users', need('team'), async (req, res) =>
    res.json({ users: (await users.find({}, { projection: { pw: 0 } }).sort({ createdAt: 1 }).toArray()).map(pub) }));

  app.post('/api/admin/users', need('team'), async (req, res) => {
    const b = req.body ?? {}, name = String(b.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80), email = String(b.email ?? '').trim().toLowerCase().slice(0, 254);
    if (name.length < 2) return res.status(400).json({ error: 'Please enter their name.' });
    if (!EMAIL.test(email)) return res.status(400).json({ error: 'Please enter a valid email.' });
    if (!ROLES[b.role]) return res.status(400).json({ error: 'Pick a role.' });
    if (!goodPw(b.password)) return res.status(400).json({ error: 'The password needs at least 10 characters.' });
    const u = { name, email, role: b.role, perms: permsOf(b.role, b.perms), active: true, tv: 0, fails: 0, pw: await hashPw(b.password), createdAt: new Date(), createdBy: req.user.email };
    try { await users.insertOne(u); } catch (e) { if (e.code === 11000) return res.status(409).json({ error: 'Someone with that email already exists.' }); throw e; }
    await record(req.user, 'user-created', email, { role: u.role, perms: u.perms });
    res.status(201).json({ user: pub(u) });
  });

  app.patch('/api/admin/users/:id', need('team'), async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) return res.status(404).json({ error: 'Not found.' });
    const _id = new ObjectId(req.params.id), b = req.body ?? {}, self = _id.equals(req.user._id);
    const cur = await users.findOne({ _id });
    if (!cur) return res.status(404).json({ error: 'Not found.' });
    const set = {}, bump = {};
    if (typeof b.name === 'string' && b.name.trim().length >= 2) set.name = b.name.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (b.role !== undefined || b.perms !== undefined) {
      const role = b.role ?? cur.role;
      if (!ROLES[role]) return res.status(400).json({ error: 'Pick a role.' });
      if (self && role !== cur.role) return res.status(400).json({ error: 'You can’t change your own role.' });
      set.role = role; set.perms = permsOf(role, b.perms ?? (b.role ? undefined : cur.perms));
    }
    if (b.active !== undefined) {
      if (self && !b.active) return res.status(400).json({ error: 'You can’t deactivate yourself.' });
      set.active = !!b.active;
    }
    if (b.password) {
      if (!goodPw(b.password)) return res.status(400).json({ error: 'The password needs at least 10 characters.' });
      set.pw = await hashPw(b.password); set.fails = 0; bump.tv = 1;
    }
    if (set.role || set.active === false) bump.tv = 1; // sign them out so the new access applies at once
    await users.updateOne({ _id }, { $set: set, $unset: { lockUntil: 1 }, ...(bump.tv && { $inc: bump }) });
    await record(req.user, 'user-updated', cur.email, { changed: Object.keys(set).filter(k => k !== 'pw').concat(set.pw ? 'password' : []), role: set.role, perms: set.perms, active: set.active });
    res.json({ user: pub(await users.findOne({ _id })) });
  });

  app.delete('/api/admin/users/:id', need('team'), async (req, res) => {
    if (!ObjectId.isValid(req.params.id) || String(req.params.id) === String(req.user._id)) return res.status(400).json({ error: 'You can’t remove yourself.' });
    const gone = await users.findOneAndDelete({ _id: new ObjectId(req.params.id) });
    const r = { deletedCount: gone ? 1 : 0 };
    if (gone) await record(req.user, 'user-removed', gone.email, { role: gone.role });
    res.status(r.deletedCount ? 200 : 404).json({ ok: !!r.deletedCount });
  });
}

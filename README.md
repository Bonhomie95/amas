# N.O.P.A.W 2.0 registration · AMAS Foundation

Free registration for **A Night of Praise & Worship 2.0**: Friday, December 11, 2026, 7:00 PM, Regal Hall, Daystar Christian Centre, Oregun, Lagos.
People register, get a QR pass by email, and door staff scan it at the entrance.

## Run it

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # smoke test, with the server running (cleans up after itself)
```

You need Node 22 or newer and MongoDB on `127.0.0.1:27017`. Settings live in `.env` (copy `.env.example`).

With no SMTP settings, every email goes to a free [Ethereal](https://ethereal.email) test inbox and is never really delivered.
The terminal prints a preview link for each email, and the pass page shows an "Open the email that was sent" link.

| URL | What it is |
| --- | --- |
| `/` | Registration page |
| `/t/<code>` | A person's pass. The QR code points here. Signed-in staff who open it check the guest in. |
| `/admin` | Staff sign-in and dashboard |
| `/nopaw.ics` | Calendar invite |

## Staff, roles and the dashboard

Staff sign in at **/admin** with an email and password. The first **super-admin** comes from `SUPERADMIN_EMAIL` / `SUPERADMIN_PASSWORD` (created once, at startup, if none exists; locally one is made for you and printed once in the terminal). Everyone else is added by a super-admin on the **Team** page.

| Role | Can do |
| --- | --- |
| `super-admin` | Everything, including creating, editing, disabling and removing team members |
| `admin` | Scan, view registrants and charts, download data, undo check-ins, resend passes (not delete or read the activity log, unless granted) |
| `scanner` | Scan passes only |
| `viewer` | View registrants and charts only |

The checkboxes in the Team form can fine-tune any role except super-admin: `scan` (also unlocks the in-dashboard camera scanner), `view`, `export`, `manage` (undo check-ins, resend passes), `delete` (delete registrations), `audit` (read the activity log). Passwords are hashed (scrypt), five wrong passwords lock an account for 15 minutes, sessions last 12 hours, and changing a role or password signs that person out everywhere.

The dashboard has a sidebar (behind the menu button on phones and tablets) with **Overview** (totals, registrations per day, check-ins per hour, visited vs registered, age and source), **Registrants** (search, filters, sorting, pagination, a row menu for details / check in / undo / resend / delete, download as CSV / Excel / JSON, Print / PDF, and **Import** from CSV or JSON), **Scan passes**, **Activity log** and **Team**. People only see the pages their role allows, and door staff land straight on Scan. Light and dark themes are switched from the top bar.

**Import** (needs `manage`) takes a CSV or JSON file, shows what will be added and what will be skipped, then saves it. Each person needs a name and an email or phone number; headings like `name`, `full name`, `email`, `phone`, `age range` are understood, and this dashboard's own CSV/JSON exports can be imported back (pass codes and check-ins are kept). Up to 2000 people at a time. Nobody is emailed.

The **Activity log** page is an audit log (collection `amas.audit`): sign-ins and failed sign-ins, every scan (granted, already used, invalid), undone check-ins, resent passes, deleted registrations (with the person's details kept in the entry), downloads and team changes, each with who and when.

## At the door

1. Staff sign in once on their phone at `/admin` (12-hour session).
2. Either use **Scan → Start camera** in the dashboard, or scan the attendee's QR with the phone's camera app. The pass opens full screen:
   - green **Valid · Access granted**
   - amber **Already used**, with the time and who first scanned it
   - red **Not a valid pass**
3. A pass works **once**: the check-in is atomic, so two simultaneous scans can't both get in. Anyone who isn't signed in as staff just sees the pass; nothing is checked in.
4. If the attendee's phone is dead, type the code printed under their QR into the **Scan passes** page. A mistaken check-in can be undone from **Registrants** (needs `manage`).

## Live on Vercel

Production: **https://amas-nopaw.vercel.app**. The Vercel project `amas-nopaw` deploys `main` from `Bonhomie95/amas` on every push.

- The pages in `public/` are served from Vercel's CDN, and `vercel.json` maps `/` and `/t/<code>` to them. Only `/api/*` runs the Express function, in Frankfurt (`fra1`).
- Settings live in Vercel → Project → Settings → Environment Variables. After changing any of them, redeploy, because a running deployment keeps its old values.

| Variable | Value |
| --- | --- |
| `MONGODB_URI` | Atlas connection string. Allow `0.0.0.0/0` under Network Access, since Vercel has no fixed IP addresses. |
| `SMTP_HOST`, `SMTP_PORT` | The AWS SES Mail Manager ingress endpoint, `587` (already set) |
| `SMTP_USER`, `SMTP_PASS` | The ingress point ID (`inp-…`) and its password |
| `MAIL_FROM`, `MAIL_FROM_NAME` | `alerts@envelock.org`, `AMAS Foundation` (already set). AWS must be allowed to send from that address. |
| `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD` | Creates the first super-admin on the next start (only if none exists). Remove the password afterwards if you like. |
| `SESSION_SECRET` | A long random string that signs login cookies (`openssl rand -hex 32`). Without it staff login is switched off; registration still works. |
| `BASE_URL` | Optional. It defaults to the production domain, so only set it if you add a custom domain. |

In production the server refuses to start without `MONGODB_URI`, and it never falls back to the test inbox, so a missing email setting shows up as an error rather than lost emails.

## How registration behaves

- Every person gets their own pass. Family members can share one email address (up to 10 passes per email).
- Gmail addresses that differ only by dots or a `+tag` (and googlemail.com) count as one inbox, both for spotting the same person and for the 10-pass limit.
- Emails must use a domain that can receive mail (checked with a DNS lookup), so typos like `gmail.con` are caught before a pass bounces.
- Phone numbers are stored in one format: Nigerian numbers as `+234…` whichever way they were typed; numbers from other countries need their `+country code`.
- If someone registers again with the same name and email, the pass is re-sent to that inbox rather than shown on screen. That way nobody can pull up another person's pass just by typing their email.
- Attendees are asked whether they need free transport from anywhere in Lagos. Riders give their area or nearest bus stop, and their pass email confirms the booking.
- "No, I can't make it" answers are saved without a pass. If that person registers again with "Yes", they get one.
- Bots are filtered with a hidden honeypot field. If the form gets abused, add a CAPTCHA (Cloudflare Turnstile is free).

## The data

Everything is in `amas.registrations`, one document per person:
`name, email, phone, ageRange, heardFrom, heardFromOther, attending, transport, pickup, church, assistance, prayer, updates, inbox, nameKey, code, createdAt, emailedAt, emailError, checkedInAt, checkedInBy`.

- Browse or export it with MongoDB Compass (Export → CSV), or from the command line:

  ```bash
  mongoexport --uri "mongodb://127.0.0.1:27017/amas" --collection registrations --type csv --out registrations.csv --fields name,email,phone,ageRange,heardFrom,heardFromOther,attending,transport,pickup,church,assistance,prayer,updates,code,createdAt,checkedInAt
  ```

- To get the riders list for planning buses, filter on `{ "transport": true }` and look at the `pickup` and `phone` columns.
- To find people whose email failed, filter on `{ "emailError": { "$exists": true } }`.

## Changing event details

The event details appear in four places: `EVENT` in `server.js` (the email), `public/index.html`, `public/ticket.html` and `public/nopaw.ics`.
The contact numbers are in `EVENT.contacts` (email) and in the contact block of `public/index.html` and `public/ticket.html`.
The age ranges and "how did you hear" options are defined in both `server.js` and `public/index.html`, so keep the two lists in sync.

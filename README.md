# SpareTrack v2

Spare part management PWA (vanilla HTML/JS + Firebase Auth/Firestore + Cloudflare Pages).
v2 keeps each company's data under `tenants/{id}/`, lets company admins manage their own
users, and enforces roles and company isolation in `firestore.rules`.
MNSB is the first company. New companies can sign up for a **free trial** (3 users, 10 parts)
from the login page; the owner upgrades them in `platform.html`.

## Repo layout

```
public/                  ← Cloudflare Pages output dir (everything here is public)
  index.html             the app
  firebase-config.js     Firebase project settings — the ONLY place to set them
  platform.html          owner console: create / suspend companies (optional)
  sw.js, manifest.json, _headers, icon-*.png
firestore.rules          security rules — paste into Firebase Console → Firestore → Rules
migrate.mjs              copy MNSB data from the old project into this one
MIGRATION.md             step-by-step setup + cutover guide (start here)
seed.mjs                 demo data for local emulators
tests/rules.test.mjs     52 security-rules tests
tools/e2e.mjs            browser walkthrough on emulators (28 checks + screenshots)
tools/test-migrate.mjs   migration rehearsal old project → new project (18 checks)
tools/e2e-trial.mjs      free-trial sign-up + plan limits walkthrough (17 checks)
tools/e2e-scale.mjs      cache/delta sync, atomic stock, alerts, batched import (25 checks)
tools/e2e-life.mjs       Part Lifespan + Budget (20 checks)
tools/e2e-pm.mjs         PM Schedule + VELOXA import (19 checks)
tools/e2e-dedicated.mjs  company on its own Firebase project: set-up, company code, suspend (23 checks)
tools/e2e-departments.mjs departments in one company: separate data, admin sees all (17 checks)
tools/e2e-tools.mjs      tools register: take out / return, codes, QR labels, scan (23 checks)
tools/gen-dept-rules.py  writes the per-department rules into firestore.rules (edit its template)
tools/e2e-modules.mjs    Stock Valuation, PDF, Suppliers, Audit Trail
tools/e2e-v1-users.mjs   old app (../sparetrack): disable / enable a user (10 checks)
tools/e2e-label.mjs      Scan Part Label: fake camera + real OCR, QR scanner unchanged (17 checks)
tools/make-label-fixtures.py  makes tests/fixtures/label-*.mjpeg (fake camera videos)
tools/build-index.py     one-off: generated public/index.html from sharulapps/sparetrack.
                         Edit public/index.html directly from now on.
screenshots/             output of the walkthroughs
```

## Data layout

```
platformAdmins/{uid}              owner of the platform (set in Firebase console only)
tenantDirectory/{tid}             { name, status, firebaseConfig }  companies on their own Firebase project
                                  (shared project only; readable one code at a time without sign-in)
setup/dedicated                   { open, owner }  only in a company's own project (see "Dedicated database")
userTenants/{uid}                 { tenantId }  login lookup, create-only
tenants/{tid}                     { name, status, plan, maxUsers, maxParts, userCount, settings:{ ntfyTopic } }
  members/{uid}                   { name, email, role, status }
  parts/{id}                      { …, qty, stockAlert: null|'near'|'low', updatedAt }
  transactions/{id}               { partId, type, qty, date, createdAt, updatedAt }
  approvals/{id}                  { …, status, createdAt, updatedAt }
  deletions/{col}~{docId}         { col, docId, deletedAt }  tells other devices a doc was deleted
  tools/{id}                      { name, code, cat, loc, notes, status in|out, holder, outAt, dueAt, outNote }
  toolLog/{id}                    { toolId, toolName, action out|in, person, condition, note, byUid, byName, at }
  depts/{did}/…                   another department's parts, transactions, approvals, suppliers,
                                  stocktakes, auditLog, deletions (same layout as above)
```
Members are company-wide (`members/{uid}.dept`, missing = `main`); `tenants/{tid}.depts` = `{ did: { name, ntfyTopic } }`.

Roles: `admin, manager, engineer, technician, finance, purchasing, production`
(rights match `PERMISSIONS` in index.html; rules enforce them).

## Plans and limits

| Plan | Users | Parts | How it is created |
|---|---|---|---|
| `trial` | 3 | 10 | Self sign-up on the login page ("Start a free trial"), or platform.html |
| `pro` / others | `maxUsers` | unlimited (`maxParts: 0`) | platform.html (or **Upgrade** on a trial) |

Limits are enforced in `firestore.rules`, so they hold even if someone edits the app in the browser:
- **Users:** a new member must be written in the same batch as `userCount + 1`, and `userCount` may not
  exceed `maxUsers`. Disabled users still count (deleting a member needs the platform owner).
- **Parts:** when `maxParts > 0`, part ids must be `slot-1 … slot-<maxParts>`, so more cannot exist.
  `window._fs.addDoc` picks a free slot automatically; deleting a part frees its slot.
- **Sign-up:** one free trial per account, fixed limits, the caller becomes its admin.

## Look (enterprise UI)

The last block of `public/index.html` ("ENTERPRISE UI THEME") only restyles and reads data: navy
#0B1F3A, royal blue #2563EB, page #F4F7FC, success #10B981, warning #F59E0B, font Inter (Google Fonts;
system font when offline). Desktop (≥1024 px): navy sidebar with company and user card, top bar
(online status, date, alerts bell, Add Part), page headings, KPI cards (click = status filter) and a
table-style part list. Phone/tablet: same pages with cards. App logic is unchanged.

## Scaling (Spark: 50k reads / 20k writes per day)

Firestore bills one read per document returned, so the app avoids re-reading data it already has.

| Concern | What the app does |
|---|---|
| Loading all parts on every open | Parts, transactions and approvals are cached in IndexedDB (`sparetrack-cache`). On open the app shows the cache and listens only for docs with `updatedAt` newer than the last server time it saw. A reopen with no changes costs **0 document reads**. A full re-read runs as a safety net: parts/approvals every 7 days, transactions every 30 days. |
| Transaction history grows forever | Only the last 90 days are loaded. Reports load older ones on demand (date filter → only what's needed; **Load full history** button in Reports). Each is read once, then cached. |
| Other devices must see deletes | Deletes go in a batch with `deletions/{col}~{id}`; devices listen for new deletion records. |
| QR `ST:<partId>` | The part id is the document id: looked up in the cached list (no read); if missing, one `getDoc` by id. Stocktake scan accepts `ST:` labels too. |
| Stock movement rewriting the whole part | IN/OUT/RETURN/approval = one atomic batch: create `transactions/{auto}` + `update(part, {qty: increment(±n)})`. Two people booking at the same moment are both counted; rules refuse stock below 0 and approving a request twice. Edits, images and imports write only the changed fields. |
| Big Excel import | Matches against the cached parts (no reads), writes only changed fields, batches of 400 (Firestore max 500), max 5,000 rows per file, asks before > 1,000 writes. |
| Repeated low-stock ntfy | Each part stores `stockAlert`. ntfy is sent only when a part gets worse (OK → Near Finish → Low Stock), once, in the same batch as the stock change; it resets when stock is back above min. No alert on app open. Admins can still send a summary from the Alert tab. |

Rules enforce the bookkeeping: writes to parts/transactions/approvals must set
`updatedAt == request.time`, and deletes must come with their `deletions` record.

**Roles and custom claims:** roles live in `tenants/{tid}/members/{uid}.role`. Only a company
admin/manager can write member docs, nobody can change their own role (see rules + tests), so a
user can't promote themselves from the browser. Custom claims would save the rules' `get()` on
each request but need a server (Cloud Functions = Blaze plan, or a Worker with a service-account
key) and a token refresh before a role change or disable takes effect. Not worth it on Spark.


1. Follow **MIGRATION.md** section 1 to create the Firebase project and fill in `public/firebase-config.js`.
2. Cloudflare Pages: build command empty, output directory `public`.
3. When `index.html` or other cached files change, bump `CACHE` in `public/sw.js`.
4. When `firestore.rules` change: **push (deploy) the app first, then publish the rules**, so
   no device is running an app version the new rules refuse.

## Run locally (emulators — never touches a live project)

Needs Node 18+ and Java 11+.

```bash
npm install
npx playwright install chromium   # once, for e2e / test:migrate
npm test                 # security-rules tests
npm run test:migrate     # migration rehearsal
npm run e2e              # full browser walkthrough + screenshots
npm run e2e:trial        # free-trial sign-up and limits
npm run e2e:scale        # cache/delta sync, stock, alerts, import
npm run e2e:label        # scan part label (camera OCR)

npm run emulators        # terminal 1
npm run seed             # terminal 2: demo companies + users (password demo1234)
npm run serve            # http://localhost:5000  (owner console: /platform.html)
```

Demo logins after `npm run seed`: `admin@mnsb.test`, `manager@mnsb.test`, `tech@mnsb.test`,
`admin@contoh.test`, `engineer@contoh.test`, owner `owner@sparetrack.test` — all `demo1234`.

## Scan Part Label

Camera button inside the inventory search box. The camera reads the code printed on a label
("E 20", "EHQ-12", "MAINTEHQ00012") and opens that part with IN / OUT (or Request OUT) / RTN,
the same choices as the QR scanner. It is separate from the QR scanner (own modal and camera).
- OCR: Tesseract.js 5.1.1 + English data from jsDelivr, downloaded the first time it's used
  (~5–10 MB, then cached by the browser). Runs on the phone; no server, no cost.
- Only the area inside the box is read, letters/digits only, in two passes (sparse text, then
  single block). O/I/L/S/B/Z misread inside the number are corrected.
- Up to 3 pictures. A part opens straight away only when two pictures agree on it, or one
  picture reads its whole part code. Otherwise the parts read are offered to pick from, with
  what was read shown ("Label read as …"), so a misread never opens the wrong part silently.
- Reads shorter than 3 letters+digits (e.g. "M1" from a location) are ignored. The box is one
  line high so other text on the label stays out.
- Works best on printed labels; handwriting is unreliable — QR labels remain the most reliable.

## Part Lifespan

OUT / RETURN / Request OUT ask for the **Machine / Location used** (optional, free text with
suggestions; "Line 1" and "line 1" count as one). Transactions store it as `machine`.
**Reports → Part Lifespan** groups OUTs per part + machine (or per part) and shows days between
OUTs (average / min / max), **estimated use per year** (qty after the first OUT ÷ days from first to last OUT × 365), last OUT and **Next change** (last OUT + average; red when overdue, yellow within 14 days), and
"Failed early" (the last part lasted under half the usual time). RETURNs cancel the latest earlier
OUT; OUTs on the same day count once; stocktake adjustments are ignored. Needs 2+ OUTs. Opening it
loads the full transaction history once (it is cached after that). Export Excel included.
Test: `npm run e2e:life`.
- **MTTF** (mean time to failure) per part + machine = average calendar days between replacements (also shown in calendar hours), with the number of failure intervals. Sort by MTTF shortest / longest; Excel export has MTTF (days), MTTF (hours) and Failure intervals.

## Stock Valuation

KPI card **Stock Value** on Inventory (stock × Unit Cost, with ↑/↓ % vs 30 days ago, worked out from the
IN/OUT since then) and **Reports → Stock Valuation**: total value, **dead stock** (in stock, no OUT for
6 / 12 / 24 months), **above max** value, breakdown by category / location / supplier, most valuable
stock, parts without a Unit Cost flagged, Excel export.

## PDF Reports

**Reports → PDF Reports**: Inventory list, Reorder list (low stock + near finish, suggested order qty up to
Max Stock, supplier, cost, signature lines), Stock valuation, PM schedule, Spare part budget. Company name
on the reports is set in the dialog (remembered per device). jsPDF 2.5.1 + autoTable 3.8.2 from cdnjs,
loaded only when a report is made.

## Tools register

**Tools** in the menu: who took which tool and when it came back. Tools are not stock (no quantity,
no value) and do not appear in Inventory, reports or valuation.
- Admin / manager / engineer add tools (one by one or from the Excel template), edit and delete them.
- Anyone in the department taps **Take out** (taken by, expected return, purpose) and **Return**
  (returned by, condition: Good / Damaged / Needs calibration / Incomplete, note).
- A tool that is out cannot be taken again until it is returned (the rules refuse it).
- Filters: Available, Out, Overdue (past the expected return). History per tool and for all tools;
  the log cannot be edited or deleted. Export Excel: current status + history.
- **Codes and QR:** leave the code blank and the tool gets the next `TL-0001`, `TL-0002`…; **Assign codes**
  gives one to every tool without a code. Each tool page shows its QR (`STT:<toolId>`, part QRs are `ST:`);
  **Print QR labels** prints a sheet of 52 mm labels (all tools, or the filtered list), sorted by code.
  Scanning a tool QR (Tools → Scan QR, or the main Scan QR) opens **Take out**, or **Return** if it is out.
- Per department, like the rest of the data.

## Departments (one company, separate data)

For a company where each department keeps its own stock. **Departments** in the menu (company admin;
plans without a part limit) → rename the first department (its data is the company's existing data,
nothing moves) and **Add** others. In **User Management** pick each user's department.
- A user sees and changes only their department: parts, transactions, requests, suppliers, stocktakes,
  audit trail, PM / lifespan / budget / valuation (all built from that data). The rules enforce it.
- Managers add and edit users of their own department only, and see only them in the list.
- Only the company admin opens every department: **Departments → Open**, or tap the department name in the header.
  The choice is remembered on that device. The admin moves users with the department picker in the user list.
- Each department has its own low-stock alert topic (Settings → notifications, while that department is open).
- A department cannot be deleted from the app yet; rename it or move its users.
- Rules: the department rules are written by `python3 tools/gen-dept-rules.py` (edit the template in it).
  Test: `npm run e2e:departments`.

## Dedicated database (company on its own Firebase project)

For a customer who wants its data in a separate database. The app and the platform stay the same
site; only the Firebase project changes. Data layout inside that project is the same (`tenants/{id}/…`).

**Set up (once per customer, ~15 min)**
1. Firebase console → new project (customer's or yours; Spark is fine). Add a **Web app**, copy its config.
2. Authentication → Sign-in method → **Email/Password** on. Settings → **Authorized domains** → add `sparetrak.pages.dev` (and any custom domain).
3. Firestore → create database → Rules → paste this repo's `firestore.rules` → Publish.
4. Firestore → Start collection `setup` → document ID `dedicated` → field `open` (boolean) `true`.
5. Platform Console → **+ New Company** → Database: **Dedicated** → paste the config (fills API key, auth domain,
   project ID, storage bucket, sender ID, app ID) → your owner password for that project → first admin → Create.
   The platform signs you in there (creating your owner login the first time), claims the project
   (`setup/dedicated` → `open:false`, you become `platformAdmins` there), creates the company and its admin,
   then registers it in the shared project (`tenants/{id}` with `db:'dedicated'`, and `tenantDirectory/{id}`).
6. Give users the **login link** (`https://<site>/?company=<id>`, shown in the **Database** window) or the
   company code: login page → "Enter company code". The device remembers it; "Change" goes back.

**Afterwards**
- The list shows "Own database · project-id". **Database** edits the config (checks the company exists in the new project first).
- **Suspend / Activate** updates the directory (the app checks it at every start, locking users out) and the
  company in its own project (so its rules block it too). It may ask for your owner password for that project.
- **Delete** (after suspend) only removes it from the platform; its data stays in its own project.
- Self sign-up (free trial) is refused in a dedicated project. Rule changes must be published there as well.
- `firebaseConfig` values are not secret (same as `firebase-config.js`); access is controlled by each project's rules.

## Deleting a company (platform owner)

Platform Console: **Suspend** the company first, then **Delete** appears. Type the company ID to confirm.
1. The company is marked `deleting` (its users can no longer sign in; the rules then let the platform owner read and delete its data — only in this state).
2. A JSON backup of all its data (parts, transactions, requests, suppliers, audit trail, members) downloads.
3. Every document, the users' company links (`userTenants`) and the company itself are deleted. Permanent — Spark plan has no backups.
If it stops midway the row shows **Continue delete**. Login accounts stay in Firebase Authentication; delete them in the Firebase console if needed (the app says "not linked to any company").
Needs the latest firestore.rules published. Test: `npm run e2e:delete-company`.

## Team Stocktake

Stocktake → **Team stocktake (each person picks categories)**. Admin / manager / engineer / production / finance / purchasing starts it and ticks the categories to include.
- Everyone who signs in (technicians too, via a banner on Inventory) opens it and taps **Take** on the categories they will count. A taken category is locked for others (first come); **Release** gives it back, and a lead can **Free up** anyone's category. Counts already saved are kept.
- Each count is saved to the cloud at once (`stocktakes/{id}/counts/{partId}`, claims in `stocktakes/{id}/claims/{category}`), so several people count at the same time and nothing is lost if the app closes. The category table shows who is counting what and progress, live.
- Admin / manager / engineer **Finalize**: each counted part is adjusted by its counted difference on today's stock (IN / OUT after the count are kept), with a transaction "Stocktake adjustment (… counted by …)" and an Excel report. Finished team stocktakes are listed with their report.
- **Blind count**: the person counting does not see the system qty; the variance shows once the actual qty is typed.
- **Priority by value**: parts are listed highest stock value first (qty × unit cost) with an A / B / C tag (A = parts making 80% of the store value, B next 15%, C the rest); categories with the most value are listed first with their A count. Sort by location or name is also available. The single-person stocktake lists parts by value too.
- The single-person stocktake still works and keeps its progress on the device until finalized.

Rules: `stocktakes` (read members; create by store roles; update by leads), `claims` (create in own name only, first come; delete by self or a lead), `counts` (own name, only while open). **Re-publish firestore.rules.** Test: `npm run e2e:team-stocktake`.

## Suppliers

Menu → **Suppliers**. One record per supplier: contact person, phone, email, lead time, payment terms, address, notes.
- Parts link to a supplier by the **Supplier** name on the part (case and punctuation ignored). Each supplier shows its parts, stock value and the parts to reorder.
- **Add N from parts** creates records for supplier names already used on parts.
- Call / WhatsApp / Email buttons; Malaysian numbers starting with 0 become 60… for WhatsApp.
- Renaming a supplier offers to change the name on its parts. Deleting a supplier keeps the name on parts.
- The part form suggests supplier names. Export Excel lists every supplier with its figures.
- **Excel template** → fill in → **Import Excel**. The template lists current suppliers plus the names on parts (sheet *Suppliers*), a *Parts by supplier* reference sheet and *Instructions*. Import matches by name: filled cells update, empty cells keep the current value, new names are added, nothing is deleted. Phone is a text column; a Malaysian number that lost its leading 0 gets it back.
- Admin, manager, engineer and purchasing can add / edit / delete; everyone else can view.

Data: `tenants/{tid}/suppliers/{id}` (rules: read members; write admin/manager/engineer/purchasing; name required). **Re-publish firestore.rules after this change.**

## Audit Trail

Menu → **Audit Trail** (admin and manager). Every change is recorded with date/time, user, role, action, item and old → new values:
parts added / edited / deleted, stock IN / OUT / return / stocktake, OUT requests approved / rejected, users added / role changed / disabled / enabled, suppliers, settings.
- Filter by type and period (7 days to 12 months), search, Export Excel. **View history** in Edit Part opens the trail for that part.
- Stock moves are logged by their transaction (no duplicate "Part edited" line); a stock change typed in Edit Part is logged as an edit.
- **Last updated** — each part stores `lastBy` / `lastAt`; Edit Part shows "Last updated <date> by <name>".
- How: the block wraps `window._fs` writes, so existing functions are unchanged. An entry is written after the change succeeds; if it cannot be saved the change itself still goes through.
- Recording starts from the day this version is deployed.

Data: `tenants/{tid}/auditLog/{id}`. Rules: any member creates entries only in their own name with server time (`ts == request.time`); nobody can edit or delete; admin/manager read. **Re-publish firestore.rules after this change.**

## Import Transaction History

Reports → Import / Restore → **Import Transaction History (.xlsx)** (admin, manager). Loads past IN / OUT / RETURN records, e.g. from an old logbook.
- Columns: Date, Part Code (or Part Name), Type (IN / OUT / RETURN), Qty, User, Machine, Note. Sheet named "Transactions" (else the first sheet). Dates as Excel dates, YYYY-MM-DD or DD/MM/YYYY.
- **Stock is not changed** — these are history records; Import Excel Inventory sets the current stock.
- Rows already in SpareTrack are skipped (same part, date, type, qty, machine, note — counted, so real repeats still import), unknown parts and bad rows are listed and skipped.
- The audit trail gets one summary line, not one per row.

## Demo data

`demo/ABC_SpareTrack_Demo_Data.xlsx` — fictional company ABC Sdn Bhd: 100 spare parts with unit cost, min/max, location, supplier and lead time; 15 suppliers with contacts; ~18 months of IN / OUT / RETURN with machines and notes. Some parts end low / near / over max, some are dead stock, and machine parts have regular replacements so Lifespan, PM Schedule, Valuation and Budget all have content.
Load it as admin: Reports → Import Excel Inventory, then Suppliers → Import Excel, then Reports → Import Transaction History (same file each time). Use a company on a paid plan (trial = 10 parts).
Regenerate (dates end today): `npm run demo-data`. Test: `npm run e2e:demo`.

## Spare Part Budget

**Reports → Spare Part Budget**: the next 12 months, per part = estimated use per year × Unit Cost.
- Use per year: rate from the OUT history (first to last OUT, returns subtracted) for parts used over
  3+ months; otherwise the quantity used in the last 12 months. Parts not used for a year are left out.
- Contingency 0–20% (default +10%) rounds the plan quantity up. **To buy** = plan − stock on hand.
- Tiles: yearly budget, per month, to buy, parts. Breakdown by category / supplier / location.
  Parts without a Unit Cost are flagged (counted as RM 0). Export Excel with a total row.

## PM Schedule (and VELOXA Gantt)

**PM** in the menu (also in Reports): preventive replacement dates from Part Lifespan.
- PM date = last OUT on that machine + **85%** of the part's usual life there (70–100%, set per device).
- Only part + machine pairs with **3+ OUTs** and a steady life (spread of the gaps ≤ 35% of the average)
  are scheduled; parts that fail at random are listed as "not predictable".
- **Per part + machine / Per part (any machine)** (remembered per device): the second counts every OUT of the part,
  with or without a machine, for history recorded before "Machine / Location used" was filled in. An empty schedule
  says how many OUTs exist, how many have a machine, and offers the per-part view when it would show something.
- **Show: next 7 / 14 / 30 / 60 / 90 / 180 days** (default 7, remembered per device; overdue always shown; the exports use the same period). Grouped Overdue / Next 7 days / 8–14 days / 15–30 days / After 30 days. Stock check: red
  "order now" when stock is below what is due within 30 days.
- **Done → record OUT** opens the OUT form with the part, machine and "PM replacement" filled in; the next
  date follows from that OUT.
- **Export for VELOXA (Gantt)**: an .xlsx for VELOXA's *Import Excel* (project → Import Excel). Each row has a
  `SpareTrack Ref` (part + machine + last change), so importing again updates those tasks instead of adding
  duplicates (needs the VELOXA import change of 2026-11-25). **Export Excel**: plain schedule.
Test: `npm run e2e:pm` (also runs VELOXA's own import code on the exported file when `../veloxa-pm` exists).

## Help: video tutorials

**Help** (end of the menu, and "How to use SpareTrack" on the sign-in screen) lists 15 short phone-size
videos: getting started, search, IN/OUT/RTN, request & approval, scan QR, scan label, add/edit parts,
stocktake, reports & Excel, alerts, users, check duplicates, part lifespan, PM schedule, budget. Files: `public/tutorials/*.mp4` (+ `.jpg`
posters, `tutorials.json`), about 5 MB in total; the service worker leaves them alone (they stream).

They are recorded automatically on the emulators with a demo company (**ABC Sdn Bhd**, `@abc.test`),
never real data. After UI changes, re-record:

```bash
npm run tutorials                                   # this app -> public/tutorials
TUT_APP=../sparetrack/public TUT_OUT=../sparetrack/public/tutorials npm run tutorials:v1   # old app
TUT_ONLY=03-stock-in-out npm run tutorials          # one video
```
`tools/record-tutorials.mjs` holds the steps and captions of every video. The old app hard-codes its
live Firebase config, so for it the Firebase SDK is swapped for shims that use a demo project on the
emulators (`tools/v1-emulator/`).

## Notes

- `window._fs.collection/doc` prefix `tenants/{TID}/` automatically, so app code writes
  `collection(db,'parts')` and can only reach the signed-in user's company.
- ntfy alerts send title/priority/tags in the URL query: `fetch(..., {mode:'no-cors'})` drops
  custom headers.
- Not done yet: deleting a login needs the Admin SDK (the app disables
  instead); stocktake history is stored per device, not in Firestore.

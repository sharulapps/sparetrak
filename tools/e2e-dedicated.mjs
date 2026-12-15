// Dedicated database: the platform owner sets up a company on its own Firebase project
// (here a second emulator project, demo-dedi), its users log in with the company code,
// their data goes only to that project, and suspending it locks them out.
// Run: npm run e2e:dedicated
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import admin from 'firebase-admin';

mkdirSync('screenshots', { recursive: true });
execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5171', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const BASE = 'http://localhost:5171';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

const shared = admin.initializeApp({ projectId: 'demo-sparetrack' }).firestore();
const dedi = admin.initializeApp({ projectId: 'demo-dedi' }, 'dedi').firestore();
// What the platform owner does in the new project's Firebase console: open it for set-up
await dedi.doc('setup/dedicated').set({ open: true });

const CONFIG = `const firebaseConfig = {
  apiKey: "demo-key",
  authDomain: "demo-dedi.firebaseapp.com",
  projectId: "demo-dedi",
  storageBucket: "demo-dedi.appspot.com",
  messagingSenderId: "123",
  appId: "1:123:web:dedi"
};`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function page(w = 1366) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 880 }, serviceWorkers: 'block' });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => r.abort());
  await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
    r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());
  p.on('pageerror', e => { if (!/emailjs/.test(e.message)) console.log('  [pageerror]', e.message); });
  return p;
}
try {
  // ── Platform: new company on its own database ──
  const pl = await page();
  await pl.goto(BASE + '/platform.html');
  await pl.waitForSelector('#l-email', { state: 'visible' });
  await pl.fill('#l-email', 'owner@sparetrack.test'); await pl.fill('#l-pass', 'demo1234'); await pl.click('#l-btn');
  await pl.waitForSelector('#rows .tname', { timeout: 15000 });
  await pl.click('text=+ New Company');
  await pl.fill('#c-name', 'Dedi Manufacturing Sdn Bhd');
  check('Company ID suggested from the name', await pl.inputValue('#c-id') === 'dedi-manufacturing');
  await pl.fill('#c-id', 'dedi');
  await pl.selectOption('#c-db', 'dedicated');
  check('Dedicated shows the set-up steps and config fields', await pl.isVisible('#c-ded') && await pl.isVisible('#c-cfg-appId'));
  await pl.fill('#c-paste', CONFIG);
  check('Pasting the Firebase config fills every field', await pl.inputValue('#c-cfg-projectId') === 'demo-dedi' && await pl.inputValue('#c-cfg-appId') === '1:123:web:dedi' && await pl.inputValue('#c-cfg-messagingSenderId') === '123');
  // The Auth emulator keeps one account list for every project, so the owner's login "in demo-dedi"
  // is the same account: use the same password. (Real Firebase projects each have their own.)
  await pl.fill('#c-opass', 'demo1234');
  await pl.fill('#c-aname', 'Dedi Admin'); await pl.fill('#c-aemail', 'admin@dedi.test'); await pl.fill('#c-apass', 'dedi1234');
  await pl.screenshot({ path: 'screenshots/40-platform-dedicated-form.png', fullPage: true });
  await pl.click('#c-btn');
  await pl.waitForSelector('#m-db.open', { timeout: 20000 }).catch(async () => console.log('  create error:', await pl.textContent('#c-err')));

  const dt = (await dedi.doc('tenants/dedi').get()).data();
  const members = (await dedi.collection('tenants/dedi/members').get()).docs.map(d => d.data());
  check('Company created in ITS OWN project (pro plan, admin member)', dt && dt.plan === 'pro' && dt.status === 'active' && members.length === 1 && members[0].email === 'admin@dedi.test' && members[0].role === 'admin');
  const setup = (await dedi.doc('setup/dedicated').get()).data();
  check('Owner claimed the project once (setup closed, owner is platform admin there)', setup.open === false && (await dedi.doc('platformAdmins/' + setup.owner).get()).exists);
  const dir = (await shared.doc('tenantDirectory/dedi').get()).data();
  check('Shared project: directory entry with the config, no company data', dir && dir.status === 'active' && dir.firebaseConfig.projectId === 'demo-dedi' && dir.firebaseConfig.appId === '1:123:web:dedi'
    && (await shared.doc('tenants/dedi').get()).data().db === 'dedicated' && (await shared.collection('tenants/dedi/members').get()).size === 0);
  check('Database window gives the login link and code', /:5171\/\?company=dedi$/.test(await pl.inputValue('#db-link')) && await pl.textContent('#db-code') === 'dedi');
  await pl.screenshot({ path: 'screenshots/41-platform-dedicated-database.png' });
  await pl.click('#m-db .x');
  await pl.waitForFunction(() => /Own database · demo-dedi/.test(document.getElementById('rows').textContent) && /Dedi/.test(document.getElementById('rows').textContent), null, { timeout: 15000 });
  check('List shows it as "Own database" with its user count', /Dedi Manufacturing[\s\S]*Own database · demo-dedi/.test(await pl.textContent('#rows'))
    && await pl.evaluate(() => tenants.find(t => t.id === 'dedi').activeUsers) === 1);

  // ── App: shared login does not know the dedicated admin ──
  const a0 = await page(420);
  await a0.goto(BASE + '/index.html');
  await a0.waitForSelector('#login-email', { state: 'visible' });
  await a0.fill('#login-email', 'admin@dedi.test'); await a0.fill('#login-pass', 'dedi1234'); await a0.click('#login-btn');
  await a0.waitForFunction(() => getComputedStyle(document.getElementById('login-error')).display !== 'none', null, { timeout: 10000 });
  check('Without the company code the dedicated admin cannot sign in (other project)', await a0.evaluate(() => document.getElementById('main-app').style.display !== 'flex'));
  // wrong code
  await a0.click('text=Enter company code');
  await a0.fill('#co-code', 'nope'); await a0.click('#co-btn');
  await a0.waitForFunction(() => /not found/.test(document.getElementById('co-err').textContent), null, { timeout: 10000 });
  check('Unknown company code: "not found"', true);
  // right code, typed
  await a0.fill('#co-code', 'Dedi'); await a0.click('#co-btn');
  await a0.waitForFunction(() => getComputedStyle(document.getElementById('co-banner')).display === 'flex', null, { timeout: 15000 });
  check('Company code: login shows the company, hides free trial', /Dedi Manufacturing/.test(await a0.textContent('#co-banner')) && !(await a0.isVisible('#trial-cta')) && !(await a0.isVisible('#co-cta')));
  await a0.screenshot({ path: 'screenshots/42-login-company-code.png' });
  await a0.fill('#login-email', 'admin@dedi.test'); await a0.fill('#login-pass', 'dedi1234'); await a0.click('#login-btn');
  await a0.waitForFunction(() => document.getElementById('main-app').style.display === 'flex', null, { timeout: 20000 });
  check('Signs in to the company on its own project', await a0.evaluate(() => TID === 'dedi' && window._fs.db.app.options.projectId === 'demo-dedi'));
  await a0.evaluate(() => window._fs.addDoc(window._fs.collection(window._fs.db, 'parts'), { name: 'DEDI BEARING 6204', code: 'D-001', category: 'BEARING', qty: 4, min: 1, max: 8, unit: 'pcs', location: 'A1' }));
  await a0.waitForTimeout(1200);
  const dp = (await dedi.collection('tenants/dedi/parts').get()).docs.map(d => d.data().code);
  check('Data is written to the dedicated project only', dp.includes('D-001') && (await shared.collection('tenants/dedi/parts').get()).size === 0, JSON.stringify(dp));

  // ── Link with ?company= on a fresh device ──
  const a1 = await page(420);
  if (process.env.DEBUG) a1.on('console', m => console.log('  [a1]', m.text()));
  await a1.goto(BASE + '/?company=dedi');
  await a1.waitForFunction(() => getComputedStyle(document.getElementById('co-banner')).display === 'flex', null, { timeout: 15000 });
  check('Login link /?company=dedi sets the company on a new device (and cleans the URL)', /Dedi Manufacturing/.test(await a1.textContent('#co-banner')) && !/company=/.test(a1.url()));

  // ── Suspend from the platform: users are locked out ──
  const row = 'tr:has-text("Dedi Manufacturing")';
  await pl.click(row + ' >> text=Suspend');
  await pl.waitForSelector(row + ' >> button:has-text("Activate")', { timeout: 15000 });
  check('Suspend updates the directory AND the company in its own project', (await shared.doc('tenantDirectory/dedi').get()).data().status === 'suspended' && (await dedi.doc('tenants/dedi').get()).data().status === 'suspended');
  await a0.reload();
  await a0.waitForFunction(() => /suspended/i.test(document.getElementById('login-error').textContent), null, { timeout: 20000 });
  check('Signed-in user is locked out at the next start ("suspended")', await a0.evaluate(() => document.getElementById('main-app').style.display !== 'flex'));
  await a0.screenshot({ path: 'screenshots/43-login-dedicated-suspended.png' });
  await pl.click(row + ' >> text=Activate');
  await pl.waitForSelector(row + ' >> text=Suspend', { timeout: 15000 });
  await a1.fill('#login-email', 'admin@dedi.test'); await a1.fill('#login-pass', 'dedi1234'); await a1.click('#login-btn');
  await a1.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.some(p => p.code === 'D-001'), null, { timeout: 20000 });
  check('Activated again: user signs in and sees the company\'s parts', true);

  // ── Database settings: wrong project is refused, users keep working ──
  await pl.click(row + ' >> button:has-text("Database")');
  await pl.waitForSelector('#m-db.open');
  check('Database window shows the saved config', await pl.inputValue('#db-cfg-projectId') === 'demo-dedi' && await pl.inputValue('#db-cfg-apiKey') === 'demo-key');
  await pl.fill('#db-cfg-projectId', 'demo-empty');
  await pl.click('#db-btn');
  // A project the owner has not signed in to yet: asks for the owner password
  await pl.waitForSelector('#m-opass.open', { timeout: 10000 });
  check('Another project asks for the owner password', /demo-empty/.test(await pl.textContent('#op-msg')));
  await pl.fill('#op-pass', 'demo1234'); await pl.press('#op-pass', 'Enter');
  await pl.waitForFunction(() => document.getElementById('db-err').textContent.length > 0, null, { timeout: 20000 });
  check('Pointing it at a project without the company is refused', (await shared.doc('tenantDirectory/dedi').get()).data().firebaseConfig.projectId === 'demo-dedi'
    && /demo-empty/.test(await pl.textContent('#db-err')), await pl.textContent('#db-err'));
  await pl.click('#m-db .x');

  // ── Change: back to the shared SpareTrack on this device ──
  await a1.evaluate(() => doLogout && doLogout()).catch(() => {});
  await a1.waitForSelector('#co-banner button', { state: 'visible', timeout: 20000 });
  await a1.click('#co-banner button');
  await a1.waitForSelector('#login-email', { state: 'visible', timeout: 20000 });
  await a1.waitForTimeout(800);
  check('"Change" returns the device to the shared SpareTrack', !(await a1.isVisible('#co-banner')) && await a1.isVisible('#trial-cta') && await a1.evaluate(() => localStorage.getItem('st_dedicated') === null));
  await a1.fill('#login-email', 'manager@mnsb.test'); await a1.fill('#login-pass', 'demo1234'); await a1.click('#login-btn');
  await a1.waitForFunction(() => document.getElementById('main-app').style.display === 'flex', null, { timeout: 20000 });
  check('Shared companies work as before', await a1.evaluate(() => TID === 'mnsb' && window._fs.db.app.options.projectId === 'demo-sparetrack'));

  // ── Remove: data stays in the company's project ──
  await pl.click(row + ' >> text=Suspend');
  await pl.waitForSelector(row + ' >> button:has-text("Delete")', { timeout: 15000 });
  pl.removeAllListeners('dialog'); pl.on('dialog', d => d.type() === 'prompt' ? d.accept('dedi') : d.accept());
  await pl.click(row + ' >> button:has-text("Delete")');
  await pl.waitForFunction(() => !/Dedi Manufacturing/.test(document.getElementById('rows').textContent), null, { timeout: 15000 });
  check('Delete removes it from the platform only; its own project keeps the data',
    !(await shared.doc('tenantDirectory/dedi').get()).exists && !(await shared.doc('tenants/dedi').get()).exists && (await dedi.collection('tenants/dedi/parts').get()).size === 1);
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) { server.kill(); }
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

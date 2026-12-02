// "Error: The client has already been terminated" (seen on an iPhone after signing out and in):
// a page whose Firestore client was closed must reload instead of failing every save.
// Run: npm run e2e:terminated
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import admin from 'firebase-admin';

execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5171', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const BASE = 'http://localhost:5171';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const outs = async () => (await db.collection('tenants/mnsb/transactions').where('note', '==', 'Fuse blow').get()).size;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => r.abort());
await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
  r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
const p = await ctx.newPage();
p.on('dialog', d => d.accept());
const inApp = () => p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.length > 0, null, { timeout: 20000 });
async function login() {
  await p.waitForSelector('#login-email', { state: 'visible', timeout: 20000 });
  await p.fill('#login-email', 'manager@mnsb.test'); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
  await inApp(); await p.waitForTimeout(800);
}
async function out() {
  const id = await p.evaluate(() => parts.find(x => x.code === 'MAINTE00311').id);
  await p.evaluate(i => openTxn(i, 'out'), id);
  await p.fill('#t-qty', '1'); await p.fill('#t-note', 'Fuse blow'); await p.fill('#t-machine', 'P10');
  await p.evaluate(() => saveTxn());
}
try {
  await p.goto(BASE + '/index.html'); await login();
  // 1. Sign out, then sign in again on the same phone: saving still works
  await p.evaluate(() => doLogout());
  await login();
  await out(); await p.waitForTimeout(1500);
  check('Sign out → sign in → OUT saves', await outs() === 1);

  // 2. A page whose Firestore client is closed (reload skipped, e.g. restored by the phone):
  //    the save error triggers one reload, and after it the app works again.
  await p.evaluate(async () => { const f = window._fs; await f.terminate(f.db); });
  const nav = p.waitForNavigation({ timeout: 15000 });
  await out();
  const msg = await p.textContent('#toast');
  check('Shows a clear message instead of the raw error', /Reloading SpareTrack/.test(msg), msg.trim());
  await nav;
  await p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.length > 0, null, { timeout: 20000 });
  check('Page reloaded and the user is still signed in', true);
  await p.waitForTimeout(800);
  await out(); await p.waitForTimeout(1500);
  check('OUT saves after the reload', await outs() === 2);

  // 3. Login button on a terminated page reloads instead of signing in to a dead client
  check('doLogin on a closed client reloads (guard present)', await p.evaluate(() => /_fsTerminated/.test(doLogin.toString())));
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

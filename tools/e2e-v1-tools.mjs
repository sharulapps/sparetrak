// Old single-company app (sharulapps/sparetrack at ../sparetrack): tools register.
// Run: npm run e2e:v1-tools
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import admin from 'firebase-admin';
import XLSX from 'xlsx';

const APP = process.env.TUT_APP || '../sparetrack/public';
const SDK = 'https://www.gstatic.com/firebasejs/10.7.1/';
const SHIMS = {
  'firebase-app.js': `export * from '${SDK}real/firebase-app.js';
import {initializeApp as _i} from '${SDK}real/firebase-app.js';
export function initializeApp(o,n){ return _i({...o,apiKey:'demo-key',projectId:'demo-v1',authDomain:'localhost',appId:'demo'},n); }`,
  'firebase-firestore.js': `export * from '${SDK}real/firebase-firestore.js';
import {initializeFirestore as _i,getFirestore as _g,connectFirestoreEmulator as _c} from '${SDK}real/firebase-firestore.js';
const done=new WeakSet(); const c=d=>{ if(!done.has(d)){ done.add(d); try{_c(d,'127.0.0.1',8080);}catch(e){} } return d; };
export function initializeFirestore(app){ return c(_i(app,{})); }
export function getFirestore(app){ return c(_g(app)); }`,
  'firebase-auth.js': `export * from '${SDK}real/firebase-auth.js';
import {getAuth as _g,connectAuthEmulator as _c} from '${SDK}real/firebase-auth.js';
const done=new WeakSet();
export function getAuth(app){ const a=_g(app); if(!done.has(a)){ done.add(a); try{_c(a,'http://127.0.0.1:9099',{disableWarnings:true});}catch(e){} } return a; }`,
};
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

const fb = admin.initializeApp({ projectId: 'demo-v1' });
await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-v1/accounts', { method: 'DELETE' });
await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-v1/databases/(default)/documents', { method: 'DELETE' });
const db = fb.firestore();
const uid = {};
for (const [name, email, role] of [['Admin', 'admin@abc.test', 'admin'], ['Riezhan', 'tech@abc.test', 'technician'], ['Aiman', 'eng@abc.test', 'engineer']]) {
  uid[role] = (await fb.auth().createUser({ email, password: 'demo1234' })).uid;
  await db.doc('users/' + uid[role]).set({ name, email, role });
}
await db.doc('parts/p1').set({ name: 'BEARING 6205', code: 'MAINTEHQ00012', qty: 5, min: 1, unit: 'pcs' });

const server = spawn('npx', ['-y', 'serve', '-l', '5143', APP], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function page() {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, serviceWorkers: 'block' });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => {
    const m = r.request().url().match(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(real\/)?(firebase-[a-z]+\.js)$/);
    if (m) return r.fulfill({ contentType: 'text/javascript', body: !m[1] && SHIMS[m[2]] ? SHIMS[m[2]] : readFileSync('node_modules/firebase/' + m[2], 'utf8') });
    if (/qrcodejs\/1\.0\.0\/qrcode\.min\.js$/.test(r.request().url())) return r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/qrcodejs/qrcode.min.js') });
    if (/jsqr@1\.4\.0\/dist\/jsQR\.min\.js$/.test(r.request().url())) return r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/jsqr/dist/jsQR.js') });
    if (/xlsx\/0\.18\.5\/xlsx\.full\.min\.js$/.test(r.request().url())) return r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/xlsx/dist/xlsx.full.min.js') });
    return r.abort();
  });
  const p = await ctx.newPage();
  p.on('dialog', d => { if (process.env.DBG) console.log('  [dialog]', d.message().slice(0, 300)); d.accept(); });
  if (process.env.DBG) p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('  [console]', m.text().slice(0, 200)); });
  p.on('pageerror', e => { if (!/emailjs/i.test(e.message)) console.log('  [pageerror]', e.message); });
  return p;
}
async function login(p, email) {
  await p.goto('http://localhost:5143/index.html');
  await p.waitForSelector('#login-email', { state: 'visible' });
  await p.fill('#login-email', email); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
}
const inApp = p => p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex', null, { timeout: 20000 });
// Null-safe: the page may be reloading while this is checked
const loginError = p => p.waitForFunction(() => { const e = document.getElementById('login-error'), s = document.getElementById('login-screen'); return !!e && !!s && /disabled/i.test(e.textContent) && s.style.display !== 'none'; }, null, { timeout: 20000 });

try {
  const a = await page(); await login(a, 'admin@abc.test'); await inApp(a); await a.waitForTimeout(2500);
  check('Tools menu in v1', await a.isVisible('#nav-tool'));
  await a.click('#nav-tool'); await a.waitForSelector('#m-tool.open'); await a.waitForSelector('text=No tools yet');
  await a.click('#m-tool button:has-text("+ Add tool")');
  check('Blank code suggests TL-0001', (await a.getAttribute('#tf-code', 'placeholder')) === 'Leave blank for TL-0001');
  await a.fill('#tf-name', 'Torque wrench 3/8'); await a.fill('#tf-cat', 'Hand tool'); await a.click('#tf-save');
  await a.waitForFunction(() => tools.length === 1, null, { timeout: 8000 });
  await a.click('#m-tool button:has-text("+ Add tool")'); await a.fill('#tf-name', 'Digital caliper'); await a.fill('#tf-code', 'DC-01'); await a.click('#tf-save');
  await a.waitForFunction(() => tools.length === 2, null, { timeout: 8000 });
  const tw = (await db.collection('tools').where('name', '==', 'Torque wrench 3/8').get()).docs[0];
  check('Saved at root tools/ with code TL-0001, no qty / value', tw.data().code === 'TL-0001' && tw.data().status === 'in' && !('qty' in tw.data()) && !('cost' in tw.data()));
  check('Tools are not parts', (await db.collection('parts').get()).size === 1);

  // technician opens Take out; meanwhile the engineer takes it first (transaction refuses the second)
  const t = await page(); await login(t, 'tech@abc.test'); await inApp(t); await t.waitForTimeout(1500);
  await t.evaluate(() => openTools()); await t.waitForFunction(() => tools.length === 2, null, { timeout: 8000 });
  check('Technician: no Add tool', !(await t.isVisible('#m-tool button:has-text("+ Add tool")')));
  await t.evaluate(id => toolOutForm(id), tw.id);
  check('"Taken by" defaults to the signed-in user', (await t.inputValue('#tl-person')) === 'Riezhan');
  const e = await page(); await login(e, 'eng@abc.test'); await inApp(e); await e.waitForTimeout(1500);
  await e.evaluate(() => openTools()); await e.waitForFunction(() => tools.length === 2, null, { timeout: 8000 });
  await e.evaluate(id => toolOutForm(id), tw.id); await e.fill('#tl-note', 'Press 3'); await e.click('#tl-save'); await e.waitForTimeout(1200);
  check('Engineer takes it out', (await tw.ref.get()).data().holder === 'Aiman');
  await t.click('#tl-save'); await t.waitForTimeout(1500);
  check('Second take-out refused: still with Aiman, one log entry', (await tw.ref.get()).data().holder === 'Aiman' && (await db.collection('toolLog').get()).size === 1);
  await a.waitForFunction(() => /With Aiman/.test(document.getElementById('tl-body').textContent), null, { timeout: 8000 });
  check('Admin sees who has it', /Out \(1\)/.test(await a.textContent('#tl-body')));
  await a.screenshot({ path: 'screenshots/v1-tools.png' });

  // scan the tool QR from the main scanner -> Return
  await a.evaluate(() => toolClose());
  await a.evaluate(id => handleScan('STT:' + id), tw.id);
  await a.waitForSelector('#tl-cond', { timeout: 8000 });
  check('Scanning the tool QR opens Return', /Return: Torque wrench/.test(await a.textContent('#tl-title')));
  await a.selectOption('#tl-cond', 'Damaged'); await a.click('#tl-save'); await a.waitForTimeout(1200);
  const log = (await db.collection('toolLog').get()).docs.map(x => x.data()).sort((x, y) => x.at - y.at);
  check('Return logged with condition; tool available', (await tw.ref.get()).data().status === 'in' && log.length === 2 && log[1].condition === 'Damaged' && log[1].takenBy === 'Aiman' && log[1].byName === 'Admin');
  await a.evaluate(id => toolDetail(id), tw.id); await a.waitForSelector('#tl-hist table'); await a.waitForSelector('#tl-qr canvas', { state: 'attached' });
  check('Tool page: QR + history', (await a.locator('#tl-hist tbody tr').count()) === 2);
  const [pop] = await Promise.all([a.context().waitForEvent('page'), a.evaluate(() => { toolPrintLabels(false); })]);
  await pop.waitForLoadState(); check('Print QR labels', (await pop.locator('.lb img').count()) === 2); await pop.close();
  const pq = await a.evaluate(async () => { toolClose(); await handleScan('ST:p1'); return document.getElementById('scan-part-name').textContent; });
  check('Part QR still opens the part', /BEARING/.test(pq), pq);
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) { server.kill(); }
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

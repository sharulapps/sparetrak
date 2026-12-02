// Stocktake keeps its progress until it is finalized: closing the app, reloading and signing
// out do not lose the parts already counted. Stock moved after a part was counted is kept.
// Run: npm run e2e:stocktake
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import admin from 'firebase-admin';

execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5181', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const BASE = 'http://localhost:5181';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const pdocs = (await db.collection('tenants/mnsb/parts').get()).docs;
const P = code => pdocs.find(d => d.data().code === code);
const qty = async code => (await P(code).ref.get()).data().qty;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', acceptDownloads: true });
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
const openStk = () => p.evaluate(() => tab('stk', document.querySelector('.nav-btn[onclick*="stk"]')));
async function count(code, n) {
  await p.evaluate(c => openVerify(parts.find(x => x.code === c).id), code);
  await p.fill('#sv-actual', String(n)); await p.evaluate(() => submitVerify());
}
const progress = () => p.textContent('#stk-progress-text');

try {
  await p.goto(BASE + '/index.html'); await login();
  // fuse: system 12, counted 10 (−2) · 100ET: system 3, counted 3 (match)
  for (const [c, cost] of Object.entries({ MAINTE00311: 10, MAINTE00020: 50, MAINTW00015: 1000 })) await P(c).ref.update({ cost, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  await p.waitForFunction(() => parts.find(x => x.code === 'MAINTW00015').cost === 1000, null, { timeout: 10000 });
  await openStk(); await p.evaluate(() => startStocktake());
  check('Single-person stocktake lists the most valuable parts first', await p.evaluate(() => stkSession.items.slice(0, 3).map(i => i.partCode).join() === 'MAINTW00015,MAINTE00020,MAINTE00311'));
  await count('MAINTE00311', 10); await count('MAINTE00020', 3);
  check('Two parts counted', /^2\/5 verified/.test((await progress()).trim()), (await progress()).trim());

  // Close the app (reload) and open Stocktake again
  await p.reload(); await inApp(); await p.waitForTimeout(800);
  await openStk(); await p.waitForTimeout(500);
  check('After closing the app: stocktake continues with 2/5 counted', /^2\/5 verified/.test((await progress()).trim()) && await p.evaluate(() => stkSession.items.find(i => i.partCode === 'MAINTE00311').actualQty === 10));

  // Sign out and back in
  await p.evaluate(() => doLogout()); await login();
  await openStk(); await p.waitForTimeout(500);
  check('After sign-out and sign-in: still 2/5 counted', /^2\/5 verified/.test((await progress()).trim()));

  // Someone takes 1 fuse OUT after it was counted (12 → 11 in the system)
  await P('MAINTE00311').ref.update({ qty: 11, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  await p.waitForFunction(() => parts.find(x => x.code === 'MAINTE00311').qty === 11, null, { timeout: 10000 });
  await count('MAINTP00030', 6);
  await p.evaluate(() => { tab('inv', document.querySelector('.nav-btn[onclick*="inv"]')); });
  await openStk(); await p.waitForTimeout(400);
  check('Switching tabs keeps the session (3/5)', /^3\/5 verified/.test((await progress()).trim()));

  const dl = p.waitForEvent('download', { timeout: 15000 }).catch(() => null);
  await p.evaluate(() => finalizeStocktake());
  await dl; await p.waitForTimeout(1500);
  check('Finalize: fuse = 11 now − 2 counted difference = 9 (the later OUT is kept)', await qty('MAINTE00311') === 9, String(await qty('MAINTE00311')));
  check('Matched parts unchanged', await qty('MAINTE00020') === 3 && await qty('MAINTP00030') === 6);
  check('Saved draft removed after finalize', await p.evaluate(() => !Object.keys(localStorage).some(k => /sp_stk_draft/.test(k))), await p.evaluate(() => JSON.stringify(Object.keys(localStorage))));
  await p.reload(); await inApp(); await openStk(); await p.waitForTimeout(500);
  check('Next visit starts clean (no resume)', await p.evaluate(() => !stkSession && document.getElementById('stk-active').style.display !== 'block'));

  // Starting while one is unfinished asks to continue
  await p.evaluate(() => startStocktake()); await count('MAINTE00311', 9);
  await p.reload(); await inApp(); await p.waitForTimeout(500);
  await p.evaluate(() => tab('stk', document.querySelector('.nav-btn[onclick*="stk"]')));
  check('Resume banner / auto-resume on the Stocktake tab', /^1\/5 verified/.test((await progress()).trim()));
  await p.evaluate(() => cancelStocktake());
  check('Cancel removes the saved draft', await p.evaluate(() => !Object.keys(localStorage).some(k => /sp_stk_draft/.test(k))));
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

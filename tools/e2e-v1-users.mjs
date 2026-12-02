// Old single-company app (sharulapps/sparetrack, checked out at ../sparetrack): an admin disables
// a user who left — the user is signed out at once and cannot sign in until enabled again.
// The old app hard-codes its live Firebase config, so its SDK files are swapped for shims that
// use a demo project on the emulators (same as tools/record-tutorials.mjs).
// Run: npm run e2e:v1-users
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
for (const [name, email, role] of [['Admin', 'admin@abc.test', 'admin'], ['Riezhan', 'tech@abc.test', 'technician']]) {
  uid[role] = (await fb.auth().createUser({ email, password: 'demo1234' })).uid;
  await db.doc('users/' + uid[role]).set({ name, email, role });
}
await db.doc('parts/p1').set({ name: 'BEARING 6205', code: 'MAINTEHQ00012', qty: 5, min: 1, unit: 'pcs' });

const server = spawn('npx', ['-y', 'serve', '-l', '5141', APP], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function page() {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, serviceWorkers: 'block' });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => {
    const m = r.request().url().match(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(real\/)?(firebase-[a-z]+\.js)$/);
    if (m) return r.fulfill({ contentType: 'text/javascript', body: !m[1] && SHIMS[m[2]] ? SHIMS[m[2]] : readFileSync('node_modules/firebase/' + m[2], 'utf8') });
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
  await p.goto('http://localhost:5141/index.html');
  await p.waitForSelector('#login-email', { state: 'visible' });
  await p.fill('#login-email', email); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
}
const inApp = p => p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex', null, { timeout: 20000 });
// Null-safe: the page may be reloading while this is checked
const loginError = p => p.waitForFunction(() => { const e = document.getElementById('login-error'), s = document.getElementById('login-screen'); return !!e && !!s && /disabled/i.test(e.textContent) && s.style.display !== 'none'; }, null, { timeout: 20000 });

try {
  const tech = await page();
  await login(tech, 'tech@abc.test'); await inApp(tech);
  check('Technician signs in', true);

  const adm = await page();
  await login(adm, 'admin@abc.test'); await inApp(adm);
  await adm.evaluate(() => [...document.querySelectorAll('.nav-btn')].find(b => /users/i.test(b.textContent)).click());
  await adm.waitForFunction(() => /Riezhan/.test(document.getElementById('users-section-list')?.textContent || ''), null, { timeout: 15000 });
  check('Users page has one title (no duplicate heading)', await adm.evaluate(() => [...document.querySelectorAll('#users *')].filter(e => e.children.length === 0 && e.textContent.trim() === 'User Management').length === 1));
  check('Admin sees Disable for others, not for themselves', await adm.evaluate(() => { const t = document.getElementById('users-section-list').innerHTML; return (t.match(/>Disable</g) || []).length === 1; }));
  await adm.evaluate(id => toggleUserStatus(id), uid.technician);
  await adm.waitForFunction(() => /Disabled — cannot sign in/.test(document.getElementById('users-section-list').textContent), null, { timeout: 10000 });
  check('User marked Disabled in the list', true);
  check('Status saved on the user', (await db.doc('users/' + uid.technician).get()).data().status === 'disabled');

  await loginError(tech);
  check('Signed-in technician is signed out at once, with a message', true, (await tech.textContent('#login-error')).trim());
  await login(tech, 'tech@abc.test');
  await loginError(tech);
  check('Disabled user cannot sign in again', await tech.evaluate(() => document.getElementById('main-app').style.display !== 'flex'));

  await adm.evaluate(id => toggleUserStatus(id), uid.technician);
  await adm.waitForTimeout(800);
  check('Enable again', (await db.doc('users/' + uid.technician).get()).data().status === 'active');
  await login(tech, 'tech@abc.test'); await inApp(tech);
  check('Enabled user signs in again', true);
  const role = (await db.doc('users/' + uid.technician).get()).data();
  check('Role and name kept', role.role === 'technician' && role.name === 'Riezhan');

  // Suppliers module on the old app (root collection suppliers/)
  await adm.evaluate(() => openSuppliers());
  await adm.waitForSelector('#m-sup.open #sup-q');
  await adm.evaluate(() => supForm());
  await adm.fill('#sf-name', 'DPSTAR Thermo Electric Sdn Bhd'); await adm.fill('#sf-phone', '0123456789');
  await adm.click('#m-sup >> text=Save supplier');
  await adm.waitForSelector('#m-sup a[href="https://wa.me/60123456789"]', { timeout: 15000 });
  check('Old app: supplier saved to suppliers/ with WhatsApp link', (await db.collection('suppliers').get()).docs.some(d => d.data().name === 'DPSTAR Thermo Electric Sdn Bhd'));
  await adm.waitForTimeout(800);
  const v1log = (await db.collection('auditLog').get()).docs.map(d => d.data());
  check('Old app: audit trail records disable / enable and the new supplier', v1log.some(l => l.action === 'User disabled' && l.target === 'Riezhan' && l.user === 'Admin') && v1log.some(l => l.action === 'User enabled') && v1log.some(l => l.action === 'Supplier added'), JSON.stringify(v1log.map(l => l.action)));
  await adm.evaluate(() => { closeM('m-sup'); openAudit(); });
  await adm.waitForSelector('#m-aud.open table', { timeout: 15000 });
  check('Old app: Audit Trail page lists the changes', /User disabled/.test(await adm.textContent('#aud-body')));
  // Transaction history import on the old app (root transactions/, stock unchanged)
  await adm.evaluate(() => document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')));
  const hw = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(hw, XLSX.utils.aoa_to_sheet([['Date', 'Part Code', 'Part Name', 'Type', 'Qty', 'User', 'Machine', 'Note'], ['2026-01-05', 'MAINTEHQ00012', '', 'OUT', 1, 'Ali', 'PRESS 01', 'Worn'], ['05/03/2026', 'mainteHQ00012', '', 'IN', 4, 'Store', '', 'PO-1'], ['2026-04-01', 'NOPE', '', 'OUT', 1, '', '', '']]), 'Transactions');
  await adm.setInputFiles('#imp-txn', { name: 'hist.xlsx', mimeType: 'application/octet-stream', buffer: XLSX.write(hw, { type: 'buffer', bookType: 'xlsx' }) });
  await adm.waitForTimeout(2500);
  const ht = (await db.collection('transactions').get()).docs.map(d => d.data()).filter(t => t.imported);
  check('Old app: history import adds the matched rows (DD/MM date too), stock unchanged', ht.length === 2 && ht.some(t => t.type === 'in' && t.date === '2026-03-05' && t.qty === 4) && (await db.doc('parts/p1').get()).data().qty === 5, JSON.stringify(ht.map(t => t.date + ' ' + t.type)));
  // Stocktake progress survives closing the app (old app)
  await adm.evaluate(() => { document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')); tab('stk', document.querySelector('.nav-btn[onclick*="stk"]')); startStocktake(); openVerify(parts[0].id); });
  await adm.fill('#sv-actual', '4'); await adm.evaluate(() => submitVerify());
  await adm.reload(); await inApp(adm); await adm.waitForFunction(() => parts.length > 0, null, { timeout: 15000 });
  await adm.evaluate(() => tab('stk', document.querySelector('.nav-btn[onclick*="stk"]'))); await adm.waitForTimeout(600);
  check('Old app: unfinished stocktake continues after closing the app', await adm.evaluate(() => !!stkSession && stkSession.items[0].actualQty === 4 && /^1\/1 verified/.test(document.getElementById('stk-progress-text').textContent.trim())));
  // Team stocktake on the old app (root stocktakes/)
  await adm.evaluate(() => { if (stkSession) { stkSession = null; } document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')); openTeamStk(); });
  await adm.waitForSelector('#m-tstk select.ts-pic', { timeout: 15000 });
  await adm.evaluate(() => { document.querySelectorAll('#m-tstk select.ts-pic').forEach(s => s.value = currentUser.uid); return tsCreate(); });
  await adm.waitForFunction(() => !!tsOpen, null, { timeout: 10000 });
  await adm.evaluate(() => tsStartCount(parts[0].id)); await adm.fill('#ts-actual', '2'); await adm.evaluate(() => tsSaveCount(parts[0].id));
  await adm.waitForTimeout(800); await adm.evaluate(() => tsFinalize()); await adm.waitForTimeout(2000);
  check('Old app: team stocktake counts and finalizes (5 → 2)', (await db.doc('parts/p1').get()).data().qty === 2 && (await db.collection('stocktakes').get()).docs[0].data().status === 'finalized');
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

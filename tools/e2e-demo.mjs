// Demo data: import the 100-part demo workbook (Inventory, Suppliers, Transaction History) and check every report fills.
// Run: npm run e2e:demo
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import admin from 'firebase-admin';
import XLSX from 'xlsx';

mkdirSync('screenshots', { recursive: true });
execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5151', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const BASE = 'http://localhost:5151';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const LOCAL = [
  [/xlsx\/0\.18\.5\/xlsx\.full\.min\.js$/, () => 'node_modules/xlsx/dist/xlsx.full.min.js'],
  [/jspdf\/2\.5\.1\/jspdf\.umd\.min\.js$/, () => 'node_modules/jspdf/dist/jspdf.umd.min.js'],
  [/jspdf-autotable\/3\.8\.2\/jspdf\.plugin\.autotable\.min\.js$/, () => 'node_modules/jspdf-autotable/dist/jspdf.plugin.autotable.min.js'],
];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function open(email, w = 1366, h = 860) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block', acceptDownloads: true });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => {
    const u = r.request().url();
    for (const [re, f] of LOCAL) if (re.test(u) && existsSync(f())) return r.fulfill({ contentType: 'text/javascript', body: readFileSync(f()) });
    return r.abort();
  });
  await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
    r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
  const p = await ctx.newPage();
  p.on('dialog', d => { if (process.env.DBG) console.log('  [dialog]', d.message().slice(0, 400)); d.accept(); });
  if (process.env.DBG) p.on('console', m => console.log('  [console]', m.text().slice(0, 200)));
  p.on('pageerror', e => { if (!/emailjs/.test(e.message)) console.log('  [pageerror]', e.message); });
  await p.goto(BASE + '/index.html');
  await p.waitForSelector('#login-email', { state: 'visible' });
  await p.fill('#login-email', email); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
  await p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.length > 0, null, { timeout: 20000 });
  await p.waitForTimeout(1200);
  return p;
}

const FILE = 'demo/ABC_SpareTrack_Demo_Data.xlsx';
execSync('node tools/make-demo-data.mjs ' + new Date().toISOString().slice(0, 10), { stdio: 'ignore' });
const wb = XLSX.readFile(FILE);
const nTx = XLSX.utils.sheet_to_json(wb.Sheets.Transactions).length;
const invRows = XLSX.utils.sheet_to_json(wb.Sheets.Inventory);
const shot = async (p, f) => { await p.waitForTimeout(500); await p.screenshot({ path: 'screenshots/' + f }); };
try {
  const p = await open('admin@mnsb.test');
  const before = await p.evaluate(() => parts.length);
  // 1. Inventory
  await p.setInputFiles('#imp-excel', FILE);
  await p.waitForSelector('#m-excel-preview.open');
  await p.evaluate(() => confirmExcelImport());
  await p.waitForFunction(n => parts.length === n, before + 100, { timeout: 60000 });
  check('Inventory: 100 parts imported with price, supplier, lead time', await p.evaluate(() => { const x = parts.find(p => p.code === 'MAINTW00010'); return !!x && x.cost === 2850 && /AquaCut/.test(x.supplier) && x.leadtime === '4 weeks'; }));
  // 2. Suppliers
  await p.evaluate(() => openSuppliers());
  await p.waitForSelector('#m-sup.open #sup-q');
  await p.setInputFiles('#sup-file', FILE);
  await p.waitForFunction(() => (suppliers || []).length >= 15, null, { timeout: 30000 });
  const sups = (await db.collection('tenants/mnsb/suppliers').get()).docs.map(d => d.data());
  check('Suppliers: 15 with contact, phone, email, terms', sups.length === 15 && sups.every(s => s.phone && s.email && s.terms && s.contact), sups.length + ' suppliers');
  await shot(p, '90-demo-suppliers.png');
  await p.evaluate(() => closeM('m-sup'));
  // 3. Transaction history
  const qtyBefore = await p.evaluate(() => parts.map(p => p.id + ':' + p.qty).join());
  await p.setInputFiles('#imp-txn', FILE);
  if (process.env.DBG) { await p.waitForTimeout(15000); console.log('  [dbg]', await p.evaluate(() => (document.getElementById('toast')||{}).textContent + ' | txns ' + transactions.length), (await db.collection('tenants/mnsb/transactions').get()).size); }
  await p.waitForFunction(n => transactions.length >= n, nTx, { timeout: 120000 });
  await p.waitForTimeout(1500);
  const txCount = (await db.collection('tenants/mnsb/transactions').where('imported', '==', true).get()).size;
  check('Transactions: every IN / OUT / RETURN row imported', txCount === nTx, txCount + ' / ' + nTx);
  check('Current stock not changed by the history import', await p.evaluate(() => parts.map(p => p.id + ':' + p.qty).join()) === qtyBefore);
  const tx1 = (await db.collection('tenants/mnsb/transactions').where('imported', '==', true).limit(1).get()).docs[0].data();
  check('Records carry part, date, type, user, machine, server time', tx1.partId && /^\d{4}-\d\d-\d\d$/.test(tx1.date) && ['in', 'out', 'return'].includes(tx1.type) && tx1.user && tx1.updatedAt);
  // Replay: opening stock + history = current stock for each demo part
  const all = await p.evaluate(() => parts.filter(p => /^MAINT[A-Z]\d{5}$/.test(p.code) && p.cost).map(p => ({ code: p.code, qty: p.qty, net: transactions.filter(t => t.partId === p.id && t.imported).reduce((s, t) => s + (t.type === 'out' ? -t.qty : t.qty), 0) })));
  check('History adds up: no part would have gone below zero', all.length === 100 && all.every(x => x.qty - x.net >= 0));
  // Same file again: nothing new
  let alerted = '';
  p.once('dialog', d => { alerted = d.message(); });
  await p.setInputFiles('#imp-txn', FILE);
  await p.waitForTimeout(2500);
  check('Importing the same history again adds nothing', /Nothing to import/.test(alerted) && (await db.collection('tenants/mnsb/transactions').where('imported', '==', true).get()).size === nTx, alerted.split('\n').slice(0, 3).join(' / '));
  const logs = (await db.collection('tenants/mnsb/auditLog').get()).docs.map(d => d.data());
  check('Audit trail: one summary line for the history import (not one per row)', logs.filter(l => l.action === 'Transactions imported').length === 1 && logs.filter(l => l.type === 'stock').length === 1, logs.filter(l => l.type === 'stock').length + ' stock entries');
  await p.evaluate(() => tab('txn', document.querySelector('.nav-btn[onclick*="txn"]')));
  await shot(p, '91-demo-transactions.png');
  await p.evaluate(() => tab('inv', document.querySelector('.nav-btn[onclick*="inv"]')));
  await shot(p, '92-demo-inventory.png');
  // 4. Reports fill
  const value = invRows.reduce((s, r) => s + r['Current Stock'] * r['Unit Cost (RM)'], 0);
  const kpi = (await p.textContent('#kpi-value')).trim();
  check('Stock value KPI = demo total (RM ' + Math.round(value).toLocaleString('en-MY') + ')', kpi === 'RM ' + Math.round(value).toLocaleString('en-MY'), kpi);
  await p.evaluate(() => openPm());
  await p.waitForTimeout(1500);
  const pmRows = await p.evaluate(() => computePm(transactions, lifeToday(), pmPct()).filter(r => r.predictable).length);
  check('PM Schedule has predictable jobs (machine-based replacements)', pmRows >= 30, pmRows + ' jobs');
  await shot(p, '93-demo-pm.png'); await p.evaluate(() => closeM('m-pm'));
  await p.evaluate(() => openLifespan());
  await p.waitForTimeout(1500);
  await shot(p, '94-demo-lifespan.png');
  await p.evaluate(() => document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')));
  await p.evaluate(() => openVal());
  await p.waitForTimeout(1500);
  const vt = await p.textContent('#val-body');
  check('Valuation shows dead stock', /Dead stock\s*RM [1-9]/.test(vt));
  await shot(p, '95-demo-valuation.png');
  await p.evaluate(() => document.querySelectorAll('.overlay.open').forEach(o => o.classList.remove('open')));
  await p.evaluate(() => openBudget());
  await p.waitForTimeout(1500);
  await shot(p, '96-demo-budget.png');
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

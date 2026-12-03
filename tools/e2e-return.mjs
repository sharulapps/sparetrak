// RETURN adds to stock, and the Excel report shows it as +qty with the running balance going up.
// (Bug: the "Transaction History & Running Balance" sheet treated RETURN as OUT: −1, balance 2 → 1.)
// Run: npm run e2e:return
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import admin from 'firebase-admin';
import XLSX from 'xlsx';

execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5201', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const part = (await db.collection('tenants/mnsb/parts').get()).docs.find(d => d.data().code === 'MAINTW00015');   // stock 1
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, serviceWorkers: 'block', acceptDownloads: true });
await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => /xlsx\/0\.18\.5\/xlsx\.full\.min\.js$/.test(r.request().url())
  ? r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/xlsx/dist/xlsx.full.min.js') }) : r.abort());
await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
  r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
const p = await ctx.newPage();
p.on('dialog', d => d.accept());
try {
  await p.goto('http://localhost:5201/index.html');
  await p.waitForSelector('#login-email', { state: 'visible' });
  await p.fill('#login-email', 'manager@mnsb.test'); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
  await p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.length > 0, null, { timeout: 20000 });
  await p.waitForTimeout(800);
  const move = async (type, qty) => {
    await p.evaluate(([id, t]) => openTxn(id, t), [part.id, type]);
    await p.fill('#t-qty', String(qty)); await p.evaluate(() => saveTxn()); await p.waitForTimeout(900);
  };
  await move('in', 1);       // 1 → 2
  await move('return', 1);   // 2 → 3
  await move('out', 1);      // 3 → 2
  const qty = (await part.ref.get()).data().qty;
  check('RETURN adds to stock (1 +1 IN +1 RETURN −1 OUT = 2)', qty === 2, String(qty));
  const t = (await db.collection('tenants/mnsb/transactions').where('type', '==', 'return').get()).docs[0].data();
  check('RETURN saved as type return with the default note', t.qty === 1 && /returned by technician/i.test(t.note));
  check('Transaction list shows +1 RTN', /\+1 RTN/.test(await p.evaluate(() => { tab('txn', document.querySelector('.nav-btn[onclick*="txn"]')); return document.getElementById('txn-list').textContent; })));

  const dl = p.waitForEvent('download', { timeout: 15000 });
  await p.evaluate(() => exportExcel());
  const f = '.e2e-report.xlsx'; await (await dl).saveAs(f);
  const wb = XLSX.read(readFileSync(f)); execSync('rm -f ' + f);
  const hist = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[1]], { header: 1 }).filter(r => r[2] === 'MAINTW00015');
  const rows = hist.map(r => r[4] + ' ' + r[5] + ' → ' + r[6]).join(' | ');
  check('Excel history: IN +1 → 2, RETURN +1 → 3, OUT −1 → 2', /IN 1 → 2/.test(rows) && /RETURN 1 → 3/.test(rows) && /OUT -1 → 2/.test(rows), rows);
  const bal = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[2]], { header: 1 }).find(r => r[1] === 'MAINTW00015');
  check('Excel balance per part: opening 1, IN 2 (incl. return), OUT 1, current 2', bal && bal[5] === 1 && bal[6] === 2 && bal[7] === 1 && bal[8] === 2, JSON.stringify(bal && bal.slice(5, 9)));
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

// Platform owner deletes a company that stopped subscribing: suspend first, type the company ID,
// a JSON backup downloads, then all its data and user links are gone. Other companies untouched.
// Run: npm run e2e:delete-company
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import admin from 'firebase-admin';

mkdirSync('screenshots', { recursive: true });
execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5161', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const BASE = 'http://localhost:5161';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const count = async path => (await db.collection(path).get()).size;

// Some extra data in Contoh so every collection has something
await db.doc('tenants/contoh/suppliers/s1').set({ name: 'GATES MALAYSIA' });
await db.doc('tenants/contoh/auditLog/a1').set({ action: 'Part added', at: Date.now() });
await db.doc('tenants/contoh/stocktakes/st1').set({ status: 'open', cats: ['CNC'] });
await db.doc('tenants/contoh/stocktakes/st1/counts/x').set({ actualQty: 1 });
await db.doc('tenants/contoh/transactions/t1').set({ partId: 'x', type: 'out', qty: 1, date: '2026-11-01', createdAt: Date.now() });
const contohUsers = (await db.collection('tenants/contoh/members').get()).docs.map(d => d.id);
const mnsbBefore = await count('tenants/mnsb/parts');

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function page() {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, serviceWorkers: 'block', acceptDownloads: true });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => r.abort());
  await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
    r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
  return ctx.newPage();
}
try {
  const p = await page();
  let answer = 'wrong-id';
  p.on('dialog', d => d.type() === 'prompt' ? d.accept(answer) : d.accept());
  await p.goto(BASE + '/platform.html');
  await p.waitForSelector('#l-email', { state: 'visible' });
  await p.fill('#l-email', 'owner@sparetrack.test'); await p.fill('#l-pass', 'demo1234'); await p.click('#l-btn');
  await p.waitForSelector('#rows .tname', { timeout: 15000 });
  const row = 'tr:has-text("Contoh Precision")';
  check('Active company has no Delete button (suspend first)', !(await p.$(row + ' >> button:has-text("Delete")')));
  await p.click(row + ' >> text=Suspend');
  await p.waitForSelector(row + ' >> button:has-text("Delete")', { timeout: 10000 });
  await p.screenshot({ path: 'screenshots/18-platform-delete-button.png' });
  await p.click(row + ' >> button:has-text("Delete")');
  await p.waitForTimeout(1500);
  check('Wrong company ID: nothing deleted', (await db.doc('tenants/contoh').get()).data().status === 'suspended' && await count('tenants/contoh/parts') === 3);
  answer = 'contoh';
  const dl = p.waitForEvent('download', { timeout: 20000 });
  await p.click(row + ' >> button:has-text("Delete")');
  const f = await dl; const file = '.e2e-backup.json'; await f.saveAs(file);
  const bk = JSON.parse(readFileSync(file, 'utf8')); execSync('rm -f ' + file);
  check('Backup JSON downloaded with parts, transactions, suppliers, audit, members', /SpareTrack_backup_contoh_/.test(f.suggestedFilename()) && bk.parts.length === 3 && bk.transactions.length === 1 && bk.suppliers.length === 1 && bk.auditLog.length === 1 && bk.members.length === contohUsers.length && bk.tenant.name === 'Contoh Precision Sdn Bhd');
  await p.waitForFunction(() => !document.getElementById('rows').textContent.includes('Contoh'), null, { timeout: 20000 });
  check('Company gone from the list', true);
  check('All its data deleted', !(await db.doc('tenants/contoh').get()).exists && await count('tenants/contoh/parts') === 0 && await count('tenants/contoh/transactions') === 0 && await count('tenants/contoh/members') === 0 && await count('tenants/contoh/suppliers') === 0 && await count('tenants/contoh/stocktakes') === 0 && await count('tenants/contoh/stocktakes/st1/counts') === 0);
  const links = await Promise.all(contohUsers.map(u => db.doc('userTenants/' + u).get()));
  check("Its users' company links removed", links.every(x => !x.exists));
  check('Other companies untouched', (await db.doc('tenants/mnsb').get()).exists && await count('tenants/mnsb/parts') === mnsbBefore);
  await p.screenshot({ path: 'screenshots/19-platform-after-delete.png' });
  // A user of the deleted company cannot get in
  const u = await page();
  await u.goto(BASE + '/index.html');
  await u.waitForSelector('#login-email', { state: 'visible' });
  await u.fill('#login-email', 'admin@contoh.test'); await u.fill('#login-pass', 'demo1234'); await u.click('#login-btn');
  await u.waitForTimeout(4000);
  check('User of the deleted company cannot open the app', await u.evaluate(() => document.getElementById('main-app').style.display !== 'flex'), (await u.textContent('#login-error').catch(() => '')).trim());
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

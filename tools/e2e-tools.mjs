// Tools register: add tools, take out / return, who has what, history, double take-out refused.
// Run: npm run e2e:tools
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import admin from 'firebase-admin';

mkdirSync('screenshots', { recursive: true });
execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5182', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function login(email, w = 1366) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 880 }, serviceWorkers: 'block' });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => r.abort());
  await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
    r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());
  p.on('pageerror', e => { if (!/emailjs/.test(e.message)) console.log('  [pageerror]', e.message); });
  await p.goto('http://localhost:5182/index.html');
  await p.waitForSelector('#login-email', { state: 'visible' });
  await p.fill('#login-email', email); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
  await p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.length > 0, null, { timeout: 20000 });
  await p.waitForTimeout(800);
  return p;
}
try {
  const a = await login('admin@mnsb.test');
  check('Tools menu', await a.isVisible('#nav-tool'));
  await a.click('#nav-tool'); await a.waitForSelector('#m-tool.open');
  await a.waitForSelector('text=No tools yet');
  for (const [n, c] of [['Torque wrench 3/8 (20-100 Nm)', 'TW-01'], ['Digital caliper 150mm', 'DC-01']]) {
    await a.click('#m-tool button:has-text("+ Add tool")');
    await a.fill('#tf-name', n); await a.fill('#tf-code', c); await a.fill('#tf-cat', 'Hand tool'); await a.fill('#tf-loc', 'Cabinet A');
    await a.click('#tf-save'); await a.waitForFunction(x => tools.some(t => t.code === x), c, { timeout: 8000 });
  }
  await a.click('#m-tool button:has-text("+ Add tool")'); await a.fill('#tf-name', 'Copy'); await a.fill('#tf-code', 'tw-01'); await a.click('#tf-save');
  await a.waitForTimeout(500);
  check('Admin adds tools; duplicate code refused', (await db.collection('tenants/mnsb/tools').get()).size === 2);
  await a.evaluate(() => toolList());
  const tw = (await db.collection('tenants/mnsb/tools').where('code', '==', 'TW-01').get()).docs[0];
  check('Tool doc has no quantity or value', tw.data().status === 'in' && !('qty' in tw.data()) && !('cost' in tw.data()));
  check('No tools added to stock', await a.evaluate(() => parts.every(p => p.code !== 'TW-01')));

  // technician takes the torque wrench out
  const t = await login('tech@mnsb.test', 420);
  await t.evaluate(() => openTools()); await t.waitForFunction(() => tools.length === 2, null, { timeout: 8000 });
  check('Technician sees tools but cannot add', !(await t.isVisible('#m-tool button:has-text("+ Add tool")')));
  await t.evaluate(id => toolOutForm(id), tw.id);
  check('"Taken by" defaults to the signed-in user', (await t.inputValue('#tl-person')) === 'Hafiz (Technician)');
  const due = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
  await t.fill('#tl-due', due); await t.fill('#tl-note', 'PM on Press 3');
  await t.click('#tl-save'); await t.waitForTimeout(1000);
  let d = (await tw.ref.get()).data();
  check('Take out: tool is with Hafiz, due date and purpose saved', d.status === 'out' && d.holder === 'Hafiz (Technician)' && d.dueAt > Date.now() && d.outNote === 'PM on Press 3');
  await t.screenshot({ path: 'screenshots/48-tools-phone.png' });

  // admin sees who has it; a second take-out is refused
  await a.waitForFunction(() => tools.some(x => x.status === 'out'), null, { timeout: 8000 });
  check('Admin list shows "With Hafiz" and the Out filter', /With Hafiz \(Technician\)/.test(await a.textContent('#tl-body')) && /Out \(1\)/.test(await a.textContent('#tl-body')));
  await a.screenshot({ path: 'screenshots/49-tools.png' });
  const dbl = await a.evaluate(async id => { const F = window._fs; try { await F.updateDoc(F.doc(F.db, 'tools', id), { status: 'out', holder: 'Aiman' }); return 'ok'; } catch (e) { return e.code; } }, tw.id);
  check('A tool that is out cannot be taken again', dbl === 'permission-denied', dbl);

  // overdue
  await tw.ref.update({ dueAt: Date.now() - 864e5 });
  await a.waitForFunction(() => tools.some(toolLate), null, { timeout: 8000 });
  check('Overdue shown when the return date has passed', /Overdue \(1\)/.test(await a.textContent('#tl-body')));

  // manager records the return as damaged
  const m = await login('manager@mnsb.test', 420);
  await m.evaluate(() => openTools()); await m.waitForFunction(() => tools.length === 2, null, { timeout: 8000 });
  await m.evaluate(id => toolReturnForm(id), tw.id);
  check('"Returned by" defaults to the holder', (await m.inputValue('#tl-person')) === 'Hafiz (Technician)');
  await m.selectOption('#tl-cond', 'Damaged'); await m.fill('#tl-note', 'Ratchet slipping');
  await m.click('#tl-save'); await m.waitForTimeout(1000);
  d = (await tw.ref.get()).data();
  const log = (await db.collection('tenants/mnsb/toolLog').get()).docs.map(x => x.data()).sort((x, y) => x.at - y.at);
  check('Return: tool available again, log has out + in with condition and recorder', d.status === 'in' && d.holder === '' && log.length === 2 && log[0].action === 'out' && log[0].byName === 'Hafiz (Technician)' && log[1].action === 'in' && log[1].condition === 'Damaged' && log[1].byName === 'Aiman (Manager)' && log[1].takenBy === 'Hafiz (Technician)');
  await m.evaluate(id => toolDetail(id), tw.id); await m.waitForSelector('#tl-hist table');
  check('Tool history shows both movements', (await m.locator('#tl-hist tbody tr').count()) === 2 && /Damaged/.test(await m.textContent('#tl-hist')));
  await m.screenshot({ path: 'screenshots/50-tool-history.png' });
  await a.evaluate(() => toolHistory()); await a.waitForSelector('#tl-hist table');
  check('All-tools history', (await a.locator('#tl-hist tbody tr').count()) === 2);
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) { server.kill(); }
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

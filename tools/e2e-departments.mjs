// Departments in one company (shared database): the company admin adds a department and
// its manager; each department sees only its own parts, transactions and users; only the
// company admin can open every department.
// Run: npm run e2e:departments
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import admin from 'firebase-admin';

mkdirSync('screenshots', { recursive: true });
execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5181', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const BASE = 'http://localhost:5181';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const mainParts = (await db.collection('tenants/mnsb/parts').get()).docs;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function login(email, w = 1366) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 880 }, serviceWorkers: 'block' });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => r.abort());
  await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
    r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());
  p.on('pageerror', e => { if (!/emailjs/.test(e.message)) console.log('  [pageerror]', e.message); });
  await p.goto(BASE + '/index.html');
  await p.waitForSelector('#login-email', { state: 'visible' });
  await p.fill('#login-email', email); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
  await p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.length > 0 || (document.getElementById('main-app').style.display === 'flex' && typeof DEPT !== 'undefined' && DEPT !== 'main'), null, { timeout: 20000 });
  await p.waitForTimeout(800);
  return p;
}
const ready = p => p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && sync.tid === TID, null, { timeout: 20000 });
try {
  // ── Company admin: set up departments ──
  const a = await login('admin@mnsb.test');
  check('Departments menu for the company admin', await a.waitForSelector('#nav-dept', { state: 'visible', timeout: 8000 }).then(() => true, () => false));
  await a.click('#nav-dept');
  await a.waitForSelector('#m-dept.open');
  await a.fill('#dp-list .dp-row input', 'Maintenance'); await a.press('#dp-list .dp-row input', 'Enter'); await a.locator('#dp-list .dp-row input').blur();
  await a.waitForTimeout(800);
  await a.fill('#dp-new', 'Production Store'); await a.click('#m-dept .dp-add .act');
  await a.waitForFunction(() => deptList().length === 2, null, { timeout: 10000 });
  const t = (await db.doc('tenants/mnsb').get()).data();
  const storeId = Object.keys(t.depts).find(k => k !== 'main');
  check('Main renamed and a department added on the company doc (with its own alert topic)', t.depts.main.name === 'Maintenance' && t.depts[storeId].name === 'Production Store' && /^st-/.test(t.depts[storeId].ntfyTopic), JSON.stringify(t.depts));
  check('Header shows company · department', /· Maintenance/.test(await a.textContent('#tenant-name')));
  await a.screenshot({ path: 'screenshots/45-departments.png' });
  await a.click('#m-dept .close');

  // admin adds the store's manager
  await a.evaluate(() => { document.getElementById('m-users').classList.add('open'); return loadUsers(); });
  await a.waitForSelector('#nu-dept-wrap', { state: 'visible' });
  await a.fill('#nu-name', 'Store Manager'); await a.fill('#nu-email', 'store@mnsb.test'); await a.fill('#nu-pass', 'demo1234');
  await a.selectOption('#nu-dept', storeId); await a.selectOption('#nu-role', 'manager');
  await a.evaluate(() => createUser());
  await a.waitForFunction(() => allUsers.some(u => u.email === 'store@mnsb.test'), null, { timeout: 15000 });
  const sm = (await db.collection('tenants/mnsb/members').where('email', '==', 'store@mnsb.test').get()).docs[0].data();
  check('Admin adds a user to a department', sm.dept === storeId && sm.role === 'manager');
  check('Admin\'s user list shows every department with a department picker', /Production Store/.test(await a.textContent('#user-list')) && await a.locator('#user-list select[title="Department"]').count() >= 3);
  await a.screenshot({ path: 'screenshots/46-users-departments.png' });
  await a.evaluate(() => closeM('m-users'));

  // admin opens the store department and adds a part there
  await a.evaluate(id => deptOpen(id), storeId);
  await a.waitForTimeout(1500); await ready(a);
  check('Admin opens Production Store (empty, header says so)', await a.evaluate(() => DEPT) === storeId && /Production Store/.test(await a.textContent('#tenant-name')) && await a.evaluate(() => parts.length) === 0);
  await a.evaluate(() => window._fs.addDoc(window._fs.collection(window._fs.db, 'parts'), { name: 'NITRILE GLOVE L', code: 'PS-001', cat: 'PPE', loc: 'S1', qty: 20, min: 5, max: 50, unit: 'box' }));
  await a.waitForTimeout(1000);
  const sp = (await db.collection(`tenants/mnsb/depts/${storeId}/parts`).get()).docs;
  check('Part saved under the department, not in Maintenance', sp.length === 1 && sp[0].data().code === 'PS-001' && (await db.collection('tenants/mnsb/parts').get()).size === mainParts.length);

  // ── Store manager: only Production Store ──
  const s = await login('store@mnsb.test', 420);
  await ready(s); await s.waitForFunction(() => parts.length === 1, null, { timeout: 15000 });
  check('Store manager lands in Production Store and sees only its parts', await s.evaluate(() => DEPT) === storeId && await s.evaluate(() => parts.map(p => p.code).join()) === 'PS-001');
  await s.waitForTimeout(3200);
  check('No Departments menu for a manager', !(await s.isVisible('#nav-dept')));
  // stock OUT in the department
  await s.evaluate(id => openTxn(id, 'out'), sp[0].id);
  await s.fill('#t-qty', '3'); await s.evaluate(() => saveTxn()); await s.waitForTimeout(1200);
  const tx = (await db.collection(`tenants/mnsb/depts/${storeId}/transactions`).get()).docs.map(d => d.data());
  check('OUT is recorded in the department and its stock goes 20 → 17', tx.length === 1 && tx[0].qty === 3 && (await sp[0].ref.get()).data().qty === 17);
  const denied = await s.evaluate(async id => { const F = window._fs; try { await F.getDoc(F.rootDoc(F.db, 'tenants', 'mnsb', 'parts', id)); return false; } catch (e) { return e.code; } }, mainParts[0].id);
  check('Reading Maintenance data directly is refused by the rules', denied === 'permission-denied', String(denied));
  await s.evaluate(() => { document.getElementById('m-users').classList.add('open'); return loadUsers(); });
  await s.waitForTimeout(800);
  const su = await s.evaluate(() => allUsers.map(u => u.email));
  check('Store manager\'s user list: only Production Store users; department fixed', su.join() === 'store@mnsb.test' && await s.evaluate(() => document.getElementById('nu-dept').disabled), su.join());
  await s.screenshot({ path: 'screenshots/47-store-manager.png' });

  // ── Maintenance manager: never sees the store ──
  const m = await login('manager@mnsb.test', 420);
  await ready(m);
  check('Maintenance manager sees Maintenance parts only', await m.evaluate(() => DEPT) === 'main' && await m.evaluate(() => parts.length) === mainParts.length && !(await m.evaluate(() => parts.some(p => p.code === 'PS-001'))));
  await m.evaluate(() => { document.getElementById('m-users').classList.add('open'); return loadUsers(); });
  await m.waitForTimeout(800);
  check('Maintenance manager\'s user list hides Production Store users', !(await m.evaluate(() => allUsers.some(u => u.email === 'store@mnsb.test'))));
  const denied2 = await m.evaluate(async ([sid, id]) => { const F = window._fs; try { await F.getDoc(F.rootDoc(F.db, 'tenants', 'mnsb', 'depts', sid, 'parts', id)); return false; } catch (e) { return e.code; } }, [storeId, sp[0].id]);
  check('Reading Production Store directly is refused by the rules', denied2 === 'permission-denied', String(denied2));

  // ── Delete in a department leaves its deletion record there ──
  await a.evaluate(id => window._fs.deleteDoc(window._fs.doc(window._fs.db, 'parts', id)), sp[0].id);
  await a.waitForTimeout(800);
  check('Delete in a department: part gone, deletion record in the department', !(await sp[0].ref.get()).exists && (await db.doc(`tenants/mnsb/depts/${storeId}/deletions/parts~${sp[0].id}`).get()).exists);

  // ── Admin back to Maintenance ──
  await a.evaluate(() => deptOpen('main'));
  await a.waitForTimeout(1500); await ready(a);
  await a.waitForFunction(n => parts.length === n, mainParts.length, { timeout: 15000 });
  check('Admin switches back to Maintenance', await a.evaluate(() => DEPT) === 'main');
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) { server.kill(); }
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

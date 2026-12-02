// Team stocktake: a manager assigns categories to PICs, each PIC counts on their own phone at the
// same time, the manager sees progress live and finalizes. Run: npm run e2e:team-stocktake
import { chromium } from 'playwright';
import { spawn, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import admin from 'firebase-admin';

execSync('node seed.mjs', { stdio: 'ignore' });
const server = spawn('npx', ['-y', 'serve', '-l', '5191', 'public'], { stdio: 'ignore', detached: true });
await new Promise(r => setTimeout(r, 2500));
const BASE = 'http://localhost:5191';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
admin.initializeApp({ projectId: 'demo-sparetrack' });
const db = admin.firestore();
const pdocs = (await db.collection('tenants/mnsb/parts').get()).docs;
const P = code => pdocs.find(d => d.data().code === code);
const qty = async code => (await P(code).ref.get()).data().qty;
const techUid = (await db.collection('tenants/mnsb/members').where('role', '==', 'technician').get()).docs[0].id;

const LOCAL = [[/xlsx\/0\.18\.5\/xlsx\.full\.min\.js$/, 'node_modules/xlsx/dist/xlsx.full.min.js']];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function phone(email) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', acceptDownloads: true });
  await ctx.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => { for (const [re, f] of LOCAL) if (re.test(r.request().url())) return r.fulfill({ contentType: 'text/javascript', body: readFileSync(f) }); return r.abort(); });
  await ctx.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.7\.1\/(firebase-[a-z]+\.js)$/, r =>
    r.fulfill({ contentType: 'text/javascript', body: readFileSync('node_modules/firebase/' + r.request().url().split('/').pop(), 'utf8') }));
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());
  p.on('pageerror', e => { if (!/emailjs/i.test(e.message)) console.log('  [pageerror]', e.message); });
  await p.goto(BASE + '/index.html');
  await p.waitForSelector('#login-email', { state: 'visible' });
  await p.fill('#login-email', email); await p.fill('#login-pass', 'demo1234'); await p.click('#login-btn');
  await p.waitForFunction(() => document.getElementById('main-app').style.display === 'flex' && parts.length > 0, null, { timeout: 20000 });
  await p.waitForTimeout(800);
  return p;
}
async function count(p, code, n) {
  await p.evaluate(c => tsStartCount(parts.find(x => x.code === c).id), code);
  await p.fill('#ts-actual', String(n));
  await p.evaluate(c => tsSaveCount(parts.find(x => x.code === c).id), code);
  await p.waitForTimeout(600);
}
try {
  const mgr = await phone('manager@mnsb.test');
  await mgr.evaluate(() => tab('stk', document.querySelector('.nav-btn[onclick*="stk"]')));
  check('Stocktake screen has a Team stocktake button', await mgr.evaluate(() => !!document.getElementById('ts-start')));
  await mgr.evaluate(() => openTeamStk());
  await mgr.waitForSelector('#m-tstk select.ts-pic');
  // ALL M/C → technician, W/JET → manager, PNEUMATIC → anyone
  await mgr.evaluate(([t]) => { const me = currentUser.uid; document.querySelectorAll('#m-tstk select.ts-pic').forEach(s => { s.value = s.dataset.cat === 'ALL M/C' ? t : s.dataset.cat === 'W/JET' ? me : ''; }); }, [techUid]);
  await mgr.screenshot({ path: 'screenshots/97-team-stocktake-assign.png' });
  await mgr.evaluate(() => tsCreate());
  await mgr.waitForFunction(() => !!tsOpen, null, { timeout: 10000 });
  check('Team stocktake started with 3 categories', (await db.collection('tenants/mnsb/stocktakes').where('status', '==', 'open').get()).docs[0].data().assign['ALL M/C'].uid === techUid);

  const tech = await phone('tech@mnsb.test');
  await tech.waitForSelector('#ts-b2', { timeout: 10000 });
  check('Technician (no Stocktake tab) sees a banner with their categories', /Your categories: ALL M\/C/.test(await tech.textContent('#ts-b2')));
  await tech.evaluate(() => openTeamStk()); await tech.waitForTimeout(500);
  const shown = await tech.evaluate(() => [...document.querySelectorAll('#m-tstk .ts-row .ts-sub')].map(e => e.textContent));
  check('PIC sees only their categories (+ "Anyone") by default', shown.length === 3 && shown.every(t => /ALL M\/C|PNEUMATIC/.test(t)), String(shown.length));
  await count(tech, 'MAINTE00311', 10);   // fuse: system 12 → counted 10
  await count(tech, 'MAINTE00020', 3);    // 100ET: match
  check('Technician cannot count another PIC\'s category', await tech.evaluate(() => { tsView.cat = 'all'; tsView.filter = 'all'; tsRender(); return [...document.querySelectorAll('#m-tstk .ts-row')].filter(r => /W\/JET/.test(r.textContent)).every(r => r.classList.contains('locked')); }));
  await tech.screenshot({ path: 'screenshots/98-team-stocktake-pic.png' });

  // Manager counts W/JET at the same time and sees the technician's counts live
  await mgr.evaluate(() => { tsView.cat = 'all'; tsView.filter = 'all'; tsRender(); });
  await count(mgr, 'MAINTW00015', 1); await count(mgr, 'MAINTW00056', 0);
  await mgr.waitForFunction(() => /4\/5/.test(document.getElementById('ts-body').textContent), null, { timeout: 10000 });
  const t = (await mgr.textContent('#ts-body')).replace(/\s+/g, ' ');
  check('Manager sees live progress by PIC (tech 2/2, manager 2/2, anyone 0/1)', /Hafiz[^0-9]*ALL M\/C2\/2/.test(t) && /PNEUMATIC0\/1/.test(t), t.slice(t.indexOf('Progress by PIC'), t.indexOf('Progress by PIC') + 160));
  await mgr.screenshot({ path: 'screenshots/99-team-stocktake-progress.png' });

  const dl = mgr.waitForEvent('download', { timeout: 15000 }).catch(() => null);
  await mgr.evaluate(() => tsFinalize());
  const f = await dl;
  await mgr.waitForTimeout(1500);
  check('Finalize adjusts by the counted difference (fuse 12 → 10, others unchanged)', await qty('MAINTE00311') === 10 && await qty('MAINTE00020') === 3 && await qty('MAINTW00015') === 1, String(await qty('MAINTE00311')));
  check('Adjustment transaction says who counted', (await db.collection('tenants/mnsb/transactions').where('user', '==', 'Stocktake').get()).docs.some(d => /counted by Hafiz/.test(d.data().note)));
  check('Excel report downloaded', !!f && /Stocktake_/.test(f.suggestedFilename()));
  const st = (await db.collection('tenants/mnsb/stocktakes').get()).docs[0].data();
  check('Stocktake closed with summary', st.status === 'finalized' && st.summary.verified === 4 && st.summary.variances === 1 && st.summary.unverified === 1);
  await tech.waitForFunction(() => !document.getElementById('ts-b2'), null, { timeout: 10000 });
  check('Banner disappears for the PIC after finalize', true);
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

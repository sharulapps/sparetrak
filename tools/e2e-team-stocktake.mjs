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
// Unit costs: stock value W15 1000, 100ET 150, fuse 120, EPU-8 24, actuator 0 → A: W15, 100ET · B: fuse · C: rest
for (const [c, cost] of Object.entries({ MAINTE00311: 10, MAINTE00020: 50, MAINTP00030: 4, MAINTW00015: 1000, MAINTW00056: 500 })) await P(c).ref.update({ cost, updatedAt: admin.firestore.FieldValue.serverTimestamp() });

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
const blind = {};
async function count(p, code, n) {
  await p.evaluate(c => tsStartCount(parts.find(x => x.code === c).id), code);
  if (code === 'MAINTE00311') {
    blind.form = await p.textContent('#m-tstk .ts-count');
    await p.fill('#ts-actual', String(n)); blind.var = (await p.textContent('#ts-var')).trim();
  }
  await p.fill('#ts-actual', String(n));
  await p.evaluate(c => tsSaveCount(parts.find(x => x.code === c).id), code);
  await p.waitForTimeout(600);
}
try {
  const mgr = await phone('manager@mnsb.test');
  await mgr.evaluate(() => tab('stk', document.querySelector('.nav-btn[onclick*="stk"]')));
  check('Stocktake screen has a Team stocktake button', await mgr.evaluate(() => !!document.getElementById('ts-start')));
  await mgr.evaluate(() => startStocktake());
  check('…still visible while a single-person stocktake is running', await mgr.evaluate(() => document.getElementById('stk-active').style.display === 'block' && document.getElementById('ts-start').offsetParent !== null));
  await mgr.evaluate(() => cancelStocktake());
  await mgr.evaluate(() => openTeamStk());
  await mgr.waitForSelector('#m-tstk .ts-inc');
  check('Start screen: categories to include, no PIC to assign', await mgr.evaluate(() => document.querySelectorAll('#m-tstk .ts-inc').length === 3 && !document.querySelector('#m-tstk select.ts-pic')));
  await mgr.screenshot({ path: 'screenshots/97-team-stocktake-start.png' });
  await mgr.evaluate(() => tsCreate());
  await mgr.waitForFunction(() => !!tsOpen, null, { timeout: 10000 });
  check('Team stocktake started with all 3 categories', (await db.collection('tenants/mnsb/stocktakes').where('status', '==', 'open').get()).docs[0].data().cats.length === 3);

  // The technician signs in and picks ALL M/C himself
  const tech = await phone('tech@mnsb.test');
  await tech.waitForSelector('#ts-b2', { timeout: 10000 });
  check('Technician sees a banner asking to choose a category', /Choose a category to count/.test(await tech.textContent('#ts-b2')));
  await tech.evaluate(() => openTeamStk()); await tech.waitForTimeout(500);
  check('Before taking a category the PIC is asked to take one', /Tap Take on a category/.test(await tech.textContent('#ts-body')));
  await tech.evaluate(() => tsClaim('ALL M/C')); await tech.waitForTimeout(600);
  const shown = await tech.evaluate(() => [...document.querySelectorAll('#m-tstk .ts-row .ts-sub')].map(e => e.textContent));
  check('After Take: "My categories" lists only ALL M/C', shown.length === 2 && shown.every(t => /ALL M\/C/.test(t)), String(shown.length));
  const order = await tech.evaluate(() => [...document.querySelectorAll('#m-tstk .ts-row')].map(r => r.querySelector('.ts-abc').textContent + ' ' + r.querySelector('.ts-sub').textContent.split(' · ')[0]));
  check('Highest value first, with A/B/C priority (100ET A before fuse B)', order.join() === 'A MAINTE00020,B MAINTE00311', order.join());
  check('Category list: most valuable category first (W/JET), with its A count', await tech.evaluate(() => { const rows = [...document.querySelectorAll('#m-tstk table')[0].querySelectorAll('tr')].slice(1).map(r => r.cells[0].textContent.trim()); return rows[0] === 'W/JET 1 A'; }));
  await count(tech, 'MAINTE00311', 10);   // fuse: system 12 → counted 10
  await count(tech, 'MAINTE00020', 3);    // 100ET: match
  check('Blind count: system qty (12) not shown before entering the count', !/\b12\b/.test(blind.form) && !/system/i.test(blind.form), blind.form.replace(/\s+/g, ' ').slice(0, 120));
  check('Variance shows as soon as the actual qty is typed (10 → −2)', blind.var === 'Variance -2', blind.var);
  check('List rows do not show system qty for parts not counted', await tech.evaluate(() => { tsView.filter = 'pending'; tsView.cat = 'all'; tsRender(); const t = document.getElementById('ts-body').textContent; tsView.cat = 'mine'; tsRender(); return !/system \d/.test(t); }));
  await tech.screenshot({ path: 'screenshots/98-team-stocktake-pic.png' });

  // The manager picks W/JET; ALL M/C is shown as taken by the technician and cannot be taken again
  await mgr.waitForFunction(() => /Hafiz/.test(document.getElementById('ts-body').textContent), null, { timeout: 10000 });
  await mgr.evaluate(() => tsClaim('ALL M/C')); await mgr.waitForTimeout(500);
  check('A category someone took cannot be taken again', (await db.collection('tenants/mnsb/stocktakes').get()).docs[0].ref.collection('claims').get().then(s => s.docs.length === 1 && s.docs[0].data().name.startsWith('Hafiz')));
  await mgr.evaluate(() => tsClaim('W/JET')); await mgr.waitForTimeout(500);
  await count(mgr, 'MAINTW00015', 1); await count(mgr, 'MAINTW00056', 0);
  check('Technician cannot count W/JET (taken by the manager)', await tech.evaluate(() => { tsView.cat = 'all'; tsView.filter = 'all'; tsRender(); return [...document.querySelectorAll('#m-tstk .ts-row')].filter(r => /W\/JET/.test(r.textContent)).every(r => r.classList.contains('locked')); }));
  await mgr.waitForFunction(() => /4\/5/.test(document.getElementById('ts-body').textContent), null, { timeout: 10000 });
  const t = (await mgr.textContent('#ts-body')).replace(/\s+/g, ' ');
  check('Live table: ALL M/C 2/2 Hafiz, W/JET 2/2 You, PNEUMATIC available', /ALL M\/C( \d A)?2\/2 ✓Hafiz/.test(t) && /W\/JET( \d A)?2\/2 ✓You/.test(t) && /PNEUMATIC0\/1Available/.test(t), t.slice(0, 260));
  await mgr.screenshot({ path: 'screenshots/99-team-stocktake-progress.png' });
  // Typing is not lost when someone else's count refreshes the screen
  await tech.evaluate(() => { tsView.cat = 'all'; tsView.filter = 'all'; tsRender(); tsStartCount(parts.find(x => x.code === 'MAINTE00020').id); });
  await tech.fill('#ts-actual', '7');
  await mgr.evaluate(() => tsStartCount(parts.find(x => x.code === 'MAINTW00015').id)); await mgr.fill('#ts-actual', '1'); await mgr.evaluate(() => tsSaveCount(parts.find(x => x.code === 'MAINTW00015').id));
  await tech.waitForTimeout(1200);
  check("What a PIC is typing survives another person's save", await tech.inputValue('#ts-actual') === '7');
  await tech.evaluate(() => { tsEdit = null; tsRender(); });
  // A lead removes PNEUMATIC from the stocktake
  await mgr.evaluate(() => { tsEditCats = true; tsRender(); });
  await mgr.waitForSelector('#ts-editcats');
  await mgr.evaluate(() => { document.querySelector('#m-tstk .ts-inc[data-cat="PNEUMATIC"]').checked = false; return tsSaveCats(); });
  await mgr.waitForTimeout(800);
  check('Lead can remove a category from the running stocktake', (await db.collection('tenants/mnsb/stocktakes').get()).docs[0].data().cats.join() === 'ALL M/C,W/JET' && /4\/4/.test(await mgr.textContent('#ts-body')));
  await tech.waitForFunction(() => !tsCats(tsOpen).includes('PNEUMATIC'), null, { timeout: 10000 });
  check('PICs see the category removed', true);
  // Release frees the category
  await tech.evaluate(() => tsRelease('ALL M/C')); await tech.waitForTimeout(600);
  check('Release frees the category (counts are kept)', await tech.evaluate(() => !tsClaimOf('ALL M/C') && !!tsCounts[parts.find(x => x.code === 'MAINTE00311').id]));

  const dl = mgr.waitForEvent('download', { timeout: 15000 }).catch(() => null);
  await mgr.evaluate(() => tsFinalize());
  const f = await dl;
  await mgr.waitForTimeout(1500);
  check('Finalize adjusts by the counted difference (fuse 12 → 10, others unchanged)', await qty('MAINTE00311') === 10 && await qty('MAINTE00020') === 3 && await qty('MAINTW00015') === 1, String(await qty('MAINTE00311')));
  check('Adjustment transaction says who counted', (await db.collection('tenants/mnsb/transactions').where('user', '==', 'Stocktake').get()).docs.some(d => /counted by Hafiz/.test(d.data().note)));
  check('Excel report downloaded', !!f && /Stocktake_/.test(f.suggestedFilename()));
  const st = (await db.collection('tenants/mnsb/stocktakes').get()).docs[0].data();
  check('Stocktake closed with summary', st.status === 'finalized' && st.summary.verified === 4 && st.summary.variances === 1 && st.summary.unverified === 0 && st.summary.totalParts === 4);
  await tech.waitForFunction(() => !document.getElementById('ts-b2'), null, { timeout: 10000 });
  check('Banner disappears after finalize', true);
} catch (e) { console.error('E2E error:', e); results.push(false); }
await browser.close();
try { process.kill(-server.pid); } catch (e) {}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

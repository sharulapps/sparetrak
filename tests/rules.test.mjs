// Security-rules tests for the multi-tenant layout.
// Run: npm test   (starts the Firestore emulator, runs these, stops it)
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection,
  writeBatch, increment, serverTimestamp,
} from 'firebase/firestore';

let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-sparetrack-rules',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env.cleanup(); });

// Two tenants, each with its own admin / manager / technician.
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'platformAdmins/owner'), { name: 'Platform Owner' });
    for (const t of ['mnsb', 'acme']) {
      await setDoc(doc(db, `tenants/${t}`), { name: t.toUpperCase(), status: 'active', plan: 'pro', maxUsers: 20 });
      await setDoc(doc(db, `tenants/${t}/members/${t}-admin`), { role: 'admin', status: 'active', name: `${t} admin` });
      await setDoc(doc(db, `tenants/${t}/members/${t}-mgr`), { role: 'manager', status: 'active', name: `${t} manager` });
      await setDoc(doc(db, `tenants/${t}/members/${t}-tech`), { role: 'technician', status: 'active', name: `${t} tech` });
      await setDoc(doc(db, `tenants/${t}/parts/p1`), { name: `${t} bearing`, qty: 5, min: 2, max: 10 });
      for (const r of ['admin', 'mgr', 'tech']) await setDoc(doc(db, `userTenants/${t}-${r}`), { tenantId: t });
    }
  });
});

const as = uid => env.authenticatedContext(uid).firestore();
// Every write to parts / transactions / approvals carries updatedAt (the app's sync needs it)
const S = o => ({ ...o, updatedAt: serverTimestamp() });
// Delete the way the app does: the doc + a deletions/{col}~{id} record in one batch
function del(db, tid, col, id, { log = true } = {}) {
  const b = writeBatch(db);
  b.delete(doc(db, `tenants/${tid}/${col}/${id}`));
  if (log) b.set(doc(db, `tenants/${tid}/deletions/${col}~${id}`), { col, docId: id, deletedAt: serverTimestamp() });
  return b.commit();
}

// Add a member the way the app does: member doc + userTenants + userCount+1 in one batch
function addMember(db, tid, uid, role = 'technician', { bump = true, mapping = true } = {}) {
  const b = writeBatch(db);
  b.set(doc(db, `tenants/${tid}/members/${uid}`), { role, status: 'active', name: uid });
  if (mapping) b.set(doc(db, `userTenants/${uid}`), { tenantId: tid });
  if (bump) b.update(doc(db, `tenants/${tid}`), { userCount: increment(1) });
  return b.commit();
}
// Self sign-up batch, as index.html's startTrial() writes it
function trialSignup(db, uid, tid, overrides = {}) {
  const b = writeBatch(db);
  b.set(doc(db, `tenants/${tid}`), { name: 'Trial Co', status: 'active', plan: 'trial', maxUsers: 3, maxParts: 10,
    userCount: 1, createdAt: 1, createdBy: uid, settings: { ntfyTopic: 'st-x-abc123' }, ...overrides });
  b.set(doc(db, `tenants/${tid}/members/${uid}`), { role: 'admin', status: 'active', name: 'Owner', email: uid + '@x.test' });
  b.set(doc(db, `userTenants/${uid}`), { tenantId: tid });
  return b.commit();
}

// ── Isolation ───────────────────────────────────
test('member reads own tenant parts', async () => {
  await assertSucceeds(getDocs(collection(as('mnsb-tech'), 'tenants/mnsb/parts')));
});
test('member CANNOT read another tenant parts', async () => {
  await assertFails(getDocs(collection(as('mnsb-admin'), 'tenants/acme/parts')));
  await assertFails(getDoc(doc(as('mnsb-admin'), 'tenants/acme/parts/p1')));
});
test('member CANNOT write another tenant parts', async () => {
  await assertFails(setDoc(doc(as('mnsb-admin'), 'tenants/acme/parts/x'), { name: 'hack', qty: 1 }));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenants/acme/parts/p1'), { qty: 0 }));
});
test('member CANNOT list another tenant users', async () => {
  await assertFails(getDocs(collection(as('mnsb-admin'), 'tenants/acme/members')));
});
test('signed-out user reads nothing', async () => {
  await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'tenants/mnsb/parts')));
});
test('old single-tenant root collections are closed', async () => {
  await assertFails(getDocs(collection(as('mnsb-admin'), 'parts')));
});

// ── Roles inside a tenant ───────────────────────
test('technician cannot add parts or change stock', async () => {
  await assertFails(addDoc(collection(as('mnsb-tech'), 'tenants/mnsb/parts'), { name: 'x', qty: 1 }));
  await assertFails(updateDoc(doc(as('mnsb-tech'), 'tenants/mnsb/parts/p1'), { qty: 99 }));
});
test('technician can submit an OUT request for approval', async () => {
  await assertSucceeds(addDoc(collection(as('mnsb-tech'), 'tenants/mnsb/approvals'),
    S({ partId: 'p1', qty: 1, status: 'pending', requestedByUid: 'mnsb-tech' })));
});
test('technician cannot submit a request in someone else\'s name', async () => {
  await assertFails(addDoc(collection(as('mnsb-tech'), 'tenants/mnsb/approvals'),
    S({ partId: 'p1', qty: 1, status: 'pending', requestedByUid: 'mnsb-admin' })));
});
test('technician cannot approve', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'tenants/mnsb/approvals/a1'),
    { status: 'pending', requestedByUid: 'mnsb-tech' }));
  await assertFails(updateDoc(doc(as('mnsb-tech'), 'tenants/mnsb/approvals/a1'), S({ status: 'approved' })));
  await assertSucceeds(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/approvals/a1'), S({ status: 'approved' })));
});
test('only tenant admin can edit or delete transactions (audit trail)', async () => {
  const ref = await addDoc(collection(as('mnsb-mgr'), 'tenants/mnsb/transactions'), S({ type: 'in', qty: 1 }));
  await assertFails(del(as('mnsb-mgr'), 'mnsb', 'transactions', ref.id));
  await assertFails(updateDoc(doc(as('mnsb-mgr'), ref.path), S({ qty: 9 })));
  await assertSucceeds(del(as('mnsb-admin'), 'mnsb', 'transactions', ref.id));
});

// ── Tenant admin manages own users ──────────────
test('tenant admin adds a user to own tenant', async () => {
  await assertSucceeds(addMember(as('mnsb-admin'), 'mnsb', 'new-user'));
});
test('adding a member without bumping userCount is refused', async () => {
  await assertFails(addMember(as('mnsb-admin'), 'mnsb', 'sneaky', 'technician', { bump: false }));
});
test('tenant admin CANNOT add a user to another tenant', async () => {
  const db = as('mnsb-admin');
  await assertFails(setDoc(doc(db, 'userTenants/new-user'), { tenantId: 'acme' }));
  await assertFails(addMember(db, 'acme', 'new-user'));
});
test('tenant admin CANNOT take over a user that already belongs to another tenant', async () => {
  await assertFails(setDoc(doc(as('mnsb-admin'), 'userTenants/acme-tech'), { tenantId: 'mnsb' }));
});
test('manager cannot create or promote to admin', async () => {
  await assertFails(addMember(as('mnsb-mgr'), 'mnsb', 'u2', 'admin'));
  await assertFails(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/members/mnsb-tech'), { role: 'admin' }));
  await assertSucceeds(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/members/mnsb-tech'), { role: 'engineer' }));
});
test('nobody can change their own role', async () => {
  await assertFails(updateDoc(doc(as('mnsb-tech'), 'tenants/mnsb/members/mnsb-tech'), { role: 'admin' }));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/members/mnsb-admin'), { role: 'technician' }));
});
test('technician cannot manage users', async () => {
  await assertFails(addMember(as('mnsb-tech'), 'mnsb', 'u3'));
});

// ── Disable / suspend ───────────────────────────
test('disabled user is locked out immediately', async () => {
  await assertSucceeds(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/members/mnsb-tech'), { status: 'disabled' }));
  await assertFails(getDocs(collection(as('mnsb-tech'), 'tenants/mnsb/parts')));
});
test('disabled user can read only their own member record', async () => {
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'tenants/mnsb/members/mnsb-tech'), { status: 'disabled' }));
  await assertSucceeds(getDoc(doc(as('mnsb-tech'), 'tenants/mnsb/members/mnsb-tech')));
  await assertFails(getDoc(doc(as('mnsb-tech'), 'tenants/mnsb/members/mnsb-admin')));
  await assertFails(getDoc(doc(as('mnsb-tech'), 'tenants/acme/members/acme-tech')));
});
test('suspended tenant is locked out; tenant admin cannot un-suspend', async () => {
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'tenants/acme'), { status: 'suspended' }));
  await assertFails(getDocs(collection(as('acme-admin'), 'tenants/acme/parts')));
  await assertFails(updateDoc(doc(as('acme-admin'), 'tenants/acme'), { status: 'active' }));
});
test('tenant admin can change the ntfy topic; manager and technician cannot', async () => {
  await assertSucceeds(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb'), { 'settings.ntfyTopic': 'st-mnsb-new123' }));
  await assertFails(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb'), { 'settings.ntfyTopic': 'hijack' }));
  await assertFails(updateDoc(doc(as('mnsb-tech'), 'tenants/mnsb'), { 'settings.ntfyTopic': 'hijack' }));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenants/acme'), { 'settings.ntfyTopic': 'hijack' }));
});
test('tenant admin can rename company but not change plan', async () => {
  await assertSucceeds(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb'), { name: 'MNSB Sdn Bhd' }));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb'), { plan: 'enterprise' }));
});

// ── Platform owner ──────────────────────────────
test('platform owner creates tenants; tenant admins cannot', async () => {
  await assertSucceeds(setDoc(doc(as('owner'), 'tenants/newco'), { name: 'NewCo', status: 'active', plan: 'starter', maxUsers: 5 }));
  await assertFails(setDoc(doc(as('mnsb-admin'), 'tenants/evil'), { name: 'Evil', status: 'active' }));
});
test('nobody can make themselves platform owner', async () => {
  await assertFails(setDoc(doc(as('mnsb-admin'), 'platformAdmins/mnsb-admin'), { name: 'me' }));
});

// ── Free trial: self sign-up and plan limits ─────
test('anyone signed in can start one free trial and becomes its admin', async () => {
  await assertSucceeds(trialSignup(as('newbie'), 'newbie', 'newco-1a2b'));
  await assertSucceeds(getDocs(collection(as('newbie'), 'tenants/newco-1a2b/parts')));
  await assertFails(getDocs(collection(as('newbie'), 'tenants/mnsb/parts')));
});
test('trial sign-up must use the fixed trial limits', async () => {
  await assertFails(trialSignup(as('greedy'), 'greedy', 'big-co', { maxParts: 100000 }));
  await assertFails(trialSignup(as('greedy'), 'greedy', 'big-co', { maxUsers: 50 }));
  await assertFails(trialSignup(as('greedy'), 'greedy', 'big-co', { plan: 'business' }));
  await assertFails(trialSignup(as('greedy'), 'greedy', 'big-co', { createdBy: 'someone-else' }));
});
test('one free trial per account; existing members cannot start another', async () => {
  await assertSucceeds(trialSignup(as('newbie'), 'newbie', 'first-co'));
  await assertFails(trialSignup(as('newbie'), 'newbie', 'second-co'));
  await assertFails(trialSignup(as('mnsb-tech'), 'mnsb-tech', 'tech-co'));
});
test('sign-up cannot take over an existing company', async () => {
  await assertFails(trialSignup(as('attacker'), 'attacker', 'mnsb'));
  await assertFails(setDoc(doc(as('attacker'), 'tenants/mnsb/members/attacker'), { role: 'admin', status: 'active' }));
  await assertFails(setDoc(doc(as('attacker'), 'userTenants/attacker'), { tenantId: 'mnsb' }));
});
test('signed-out visitors cannot sign up', async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(setDoc(doc(db, 'tenants/anon-co'), { name: 'x', status: 'active', plan: 'trial', maxUsers: 3, maxParts: 10, userCount: 1, createdBy: 'x' }));
});
test('trial: 3 users max', async () => {
  await assertSucceeds(trialSignup(as('owner1'), 'owner1', 'trial-co'));
  const db = as('owner1');
  await assertSucceeds(addMember(db, 'trial-co', 'tu2'));
  await assertSucceeds(addMember(db, 'trial-co', 'tu3'));
  await assertFails(addMember(db, 'trial-co', 'tu4'));
});
test('trial admin cannot raise their own limits or reset the counter', async () => {
  await assertSucceeds(trialSignup(as('owner1'), 'owner1', 'trial-co'));
  const db = as('owner1');
  await assertFails(updateDoc(doc(db, 'tenants/trial-co'), { maxParts: 999 }));
  await assertFails(updateDoc(doc(db, 'tenants/trial-co'), { maxUsers: 99 }));
  await assertFails(updateDoc(doc(db, 'tenants/trial-co'), { userCount: 0 }));
  await assertFails(updateDoc(doc(db, 'tenants/trial-co'), { plan: 'pro' }));
  await assertSucceeds(updateDoc(doc(db, 'tenants/trial-co'), { name: 'Renamed Co' }));
});
test('trial: parts only in slot-1..slot-10, so an 11th part cannot exist', async () => {
  await assertSucceeds(trialSignup(as('owner1'), 'owner1', 'trial-co'));
  const db = as('owner1');
  for (let i = 1; i <= 10; i++) await assertSucceeds(setDoc(doc(db, `tenants/trial-co/parts/slot-${i}`), S({ name: 'p' + i, qty: 1 })));
  await assertFails(setDoc(doc(db, 'tenants/trial-co/parts/slot-11'), S({ name: 'p11', qty: 1 })));
  await assertFails(addDoc(collection(db, 'tenants/trial-co/parts'), S({ name: 'random id', qty: 1 })));
  await assertFails(setDoc(doc(db, 'tenants/trial-co/parts/slot-0'), S({ name: 'p0', qty: 1 })));
  // editing an existing slot is still fine; deleting frees it for reuse
  await assertSucceeds(updateDoc(doc(db, 'tenants/trial-co/parts/slot-3'), S({ qty: 5 })));
  await assertSucceeds(del(db, 'trial-co', 'parts', 'slot-3'));
  await assertSucceeds(setDoc(doc(db, 'tenants/trial-co/parts/slot-3'), S({ name: 'reused', qty: 1 })));
});
test('companies without a part limit keep normal ids', async () => {
  await assertSucceeds(addDoc(collection(as('mnsb-admin'), 'tenants/mnsb/parts'), S({ name: 'any id', qty: 1 })));
});
test('platform owner upgrades a trial by lifting the limits', async () => {
  await assertSucceeds(trialSignup(as('owner1'), 'owner1', 'trial-co'));
  await assertSucceeds(updateDoc(doc(as('owner'), 'tenants/trial-co'), { plan: 'pro', maxUsers: 20, maxParts: 0 }));
  await assertSucceeds(addDoc(collection(as('owner1'), 'tenants/trial-co/parts'), S({ name: 'unlimited now', qty: 1 })));
});

// ── Sync bookkeeping and stock movements ────────
test('writes without updatedAt are refused (other devices would never see them)', async () => {
  const db = as('mnsb-admin');
  await assertFails(setDoc(doc(db, 'tenants/mnsb/parts/p2'), { name: 'x', qty: 1 }));
  await assertFails(updateDoc(doc(db, 'tenants/mnsb/parts/p1'), { qty: 6 }));
  await assertFails(addDoc(collection(db, 'tenants/mnsb/transactions'), { type: 'in', qty: 1 }));
  await assertFails(addDoc(collection(as('mnsb-tech'), 'tenants/mnsb/approvals'), { status: 'pending', requestedByUid: 'mnsb-tech' }));
  await assertFails(updateDoc(doc(db, 'tenants/mnsb/parts/p1'), { qty: 6, updatedAt: new Date(0) }));
  await assertSucceeds(updateDoc(doc(db, 'tenants/mnsb/parts/p1'), S({ qty: 6 })));
});
test('stock movement: transaction + increment in one batch; stock cannot go below 0', async () => {
  const db = as('mnsb-mgr');
  const move = n => {
    const b = writeBatch(db);
    b.set(doc(collection(db, 'tenants/mnsb/transactions')), S({ partId: 'p1', type: n > 0 ? 'in' : 'out', qty: Math.abs(n) }));
    b.update(doc(db, 'tenants/mnsb/parts/p1'), S({ qty: increment(n) }));
    return b.commit();
  };
  await assertSucceeds(move(-3));            // 5 -> 2
  await assertFails(move(-3));               // would be -1: whole batch refused
  await env.withSecurityRulesDisabled(async ctx => {
    const fs = ctx.firestore();
    const d = (await getDoc(doc(fs, 'tenants/mnsb/parts/p1'))).data();
    if (d.qty !== 2) throw new Error('qty should be 2, got ' + d.qty);
    if ((await getDocs(collection(fs, 'tenants/mnsb/transactions'))).size !== 1) throw new Error('refused batch left a transaction');
  });
  await assertSucceeds(move(-2));            // exactly 0 is fine
  await assertFails(setDoc(doc(as('mnsb-admin'), 'tenants/mnsb/parts/neg'), S({ name: 'neg', qty: -1 })));
});
test('a part that already has negative stock can still be edited (qty untouched)', async () => {
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'tenants/mnsb/parts/p1'), { qty: -4 }));
  await assertSucceeds(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/parts/p1'), S({ name: 'renamed' })));
  await assertSucceeds(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/parts/p1'), S({ qty: 0 })));
});
test('a request can be approved only once', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'tenants/mnsb/approvals/a2'),
    { status: 'pending', requestedByUid: 'mnsb-tech', qty: 1 }));
  await assertSucceeds(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/approvals/a2'), S({ status: 'approved' })));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/approvals/a2'), S({ status: 'approved' })));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/approvals/a2'), S({ status: 'rejected' })));
});
test('deleting a part needs a deletions record in the same batch', async () => {
  await assertFails(deleteDoc(doc(as('mnsb-admin'), 'tenants/mnsb/parts/p1')));
  await assertFails(del(as('mnsb-tech'), 'mnsb', 'parts', 'p1'));
  await assertSucceeds(del(as('mnsb-mgr'), 'mnsb', 'parts', 'p1'));
  await assertSucceeds(getDoc(doc(as('mnsb-tech'), 'tenants/mnsb/deletions/parts~p1')));
  await assertFails(getDoc(doc(as('acme-admin'), 'tenants/mnsb/deletions/parts~p1')));
});
test('a fake deletions record cannot hide a part that still exists', async () => {
  const db = as('mnsb-admin');
  await assertFails(setDoc(doc(db, 'tenants/mnsb/deletions/parts~p1'), { col: 'parts', docId: 'p1', deletedAt: serverTimestamp() }));
  // key must match col~docId
  const b = writeBatch(db);
  b.delete(doc(db, 'tenants/mnsb/parts/p1'));
  b.set(doc(db, 'tenants/mnsb/deletions/parts~other'), { col: 'parts', docId: 'p1', deletedAt: serverTimestamp() });
  await assertFails(b.commit());
  await assertFails(setDoc(doc(db, 'tenants/mnsb/deletions/members~x'), { col: 'members', docId: 'x', deletedAt: serverTimestamp() }));
});

// ── Suppliers ───────────────────────────────────
test('suppliers: members read, managers write, technicians cannot write', async () => {
  await assertSucceeds(setDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/suppliers/s1'), { name: 'DPSTAR', phone: '012' }));
  await assertSucceeds(getDoc(doc(as('mnsb-tech'), 'tenants/mnsb/suppliers/s1')));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/suppliers/s2'), { name: 'X' }));
  await assertFails(updateDoc(doc(as('mnsb-tech'), 'tenants/mnsb/suppliers/s1'), { phone: '999' }));
  await assertFails(deleteDoc(doc(as('mnsb-tech'), 'tenants/mnsb/suppliers/s1')));
  await assertFails(setDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/suppliers/s3'), { name: '' }));
  await assertFails(getDoc(doc(as('acme-admin'), 'tenants/mnsb/suppliers/s1')));
  await assertFails(setDoc(doc(as('acme-admin'), 'tenants/mnsb/suppliers/s4'), { name: 'hack' }));
  await assertSucceeds(deleteDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/suppliers/s1')));
});

// ── Audit trail ─────────────────────────────────
test('audit log: written in own name only, cannot be edited or deleted, read by admin/manager', async () => {
  const E = (uid, o = {}) => ({ uid, user: uid, role: 'technician', action: 'Stock OUT', type: 'stock', at: Date.now(), ts: serverTimestamp(), ...o });
  await assertSucceeds(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/auditLog/a1'), E('mnsb-tech')));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/auditLog/a2'), E('mnsb-admin')));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/auditLog/a3'), E('mnsb-tech', { ts: 1 })));
  await assertFails(setDoc(doc(as('acme-admin'), 'tenants/mnsb/auditLog/a4'), E('acme-admin')));
  await assertFails(getDoc(doc(as('mnsb-tech'), 'tenants/mnsb/auditLog/a1')));
  await assertSucceeds(getDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/auditLog/a1')));
  await assertFails(getDoc(doc(as('acme-admin'), 'tenants/mnsb/auditLog/a1')));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/auditLog/a1'), { action: 'nothing' }));
  await assertFails(deleteDoc(doc(as('mnsb-admin'), 'tenants/mnsb/auditLog/a1')));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/auditLog/a1'), E('mnsb-tech', { action: 'overwrite' })));
});

// ── Deleting a company (platform owner) ─────────
test('owner can read / delete company data only while the company is marked deleting', async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'platformAdmins/owner'), { name: 'Owner' }); });
  const o = as('owner');
  await assertFails(getDocs(collection(o, 'tenants/acme/parts')));
  await assertFails(deleteDoc(doc(o, 'tenants/acme/parts/p1')));
  await assertFails(updateDoc(doc(as('acme-admin'), 'tenants/acme'), { status: 'deleting' }));
  await assertSucceeds(updateDoc(doc(o, 'tenants/acme'), { status: 'deleting' }));
  await assertSucceeds(getDocs(collection(o, 'tenants/acme/parts')));
  await assertSucceeds(deleteDoc(doc(o, 'tenants/acme/parts/p1')));
  await assertSucceeds(deleteDoc(doc(o, 'tenants/acme/members/acme-tech')));
  // members of that company lose access, other companies untouched
  await assertFails(getDocs(collection(as('acme-admin'), 'tenants/acme/parts')));
  await assertFails(deleteDoc(doc(o, 'tenants/mnsb/parts/p1')));
  await assertFails(getDocs(collection(o, 'tenants/mnsb/parts')));
  await assertSucceeds(deleteDoc(doc(o, 'userTenants/acme-tech')));
  await assertSucceeds(deleteDoc(doc(o, 'tenants/acme')));
});

// ── Team stocktake ──────────────────────────────
test('team stocktake: start, take categories (first come), count in own name while open', async () => {
  const C = (uid, n = 5) => ({ partId: 'p1', actualQty: n, systemQty: 5, variance: n - 5, countedByUid: uid, countedBy: uid, countedAt: 1 });
  const K = uid => ({ cat: 'W/JET', uid, name: uid, at: 1 });
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1'), { status: 'open', cats: ['E'] }));
  await assertSucceeds(setDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/stocktakes/s1'), { status: 'open', cats: ['E', 'W/JET'] }));
  await assertSucceeds(getDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1')));
  // claims: own name only, first come, release by self or a lead
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1/claims/W%2FJET'), K('mnsb-mgr')));
  await assertSucceeds(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1/claims/W%2FJET'), K('mnsb-tech')));
  await assertFails(setDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/stocktakes/s1/claims/W%2FJET'), K('mnsb-mgr')));
  await assertFails(deleteDoc(doc(as('acme-admin'), 'tenants/mnsb/stocktakes/s1/claims/W%2FJET')));
  await assertSucceeds(deleteDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/stocktakes/s1/claims/W%2FJET')));
  // counts
  await assertSucceeds(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1/counts/p1'), C('mnsb-tech', 4)));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1/counts/p2'), C('mnsb-mgr', 4)));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1/counts/p3'), C('mnsb-tech', -1)));
  await assertFails(getDoc(doc(as('acme-admin'), 'tenants/mnsb/stocktakes/s1/counts/p1')));
  await assertFails(updateDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1'), { status: 'finalized' }));
  await assertSucceeds(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/stocktakes/s1'), { status: 'finalized' }));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1/counts/p1'), C('mnsb-tech', 3)));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/stocktakes/s1/claims/E'), { cat: 'E', uid: 'mnsb-tech' }));
});

// ── Dedicated database: claim a fresh project once; company directory ──
function claim(db, uid) {
  const b = writeBatch(db);
  b.update(doc(db, 'setup/dedicated'), { open: false, owner: uid, claimedAt: Date.now() });
  b.set(doc(db, `platformAdmins/${uid}`), { name: 'Owner' });
  return b.commit();
}
const openSetup = () => env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'setup/dedicated'), { open: true }));

test('shared project (no setup/dedicated): nobody can make themselves platform owner', async () => {
  await assertFails(claim(as('stranger'), 'stranger'));
  await assertFails(setDoc(doc(as('stranger'), 'platformAdmins/stranger'), { name: 'x' }));
  await assertFails(setDoc(doc(as('stranger'), 'setup/dedicated'), { open: true }));
});

test('dedicated project: first user claims it once, then is the owner there', async () => {
  await openSetup();
  await assertFails(setDoc(doc(as('owner2'), 'platformAdmins/owner2'), { name: 'x' }));                 // not without the claim
  await assertFails(updateDoc(doc(as('owner2'), 'setup/dedicated'), { open: false, owner: 'owner2' })); // not without platformAdmins
  const o2 = as('owner2'), b = writeBatch(o2);                                                            // not for someone else
  b.update(doc(o2, 'setup/dedicated'), { open: false, owner: 'other' });
  b.set(doc(o2, 'platformAdmins/other'), { name: 'x' });
  await assertFails(b.commit());
  await assertSucceeds(claim(as('owner2'), 'owner2'));
  await assertFails(trialSignup(as('walkin'), 'walkin', 'walkin-co'));                                    // no self sign-up there
  await assertSucceeds(setDoc(doc(as('owner2'), 'tenants/dedi'), { name: 'Dedi', status: 'active', plan: 'pro', maxUsers: 50, maxParts: 0, userCount: 0 }));
  await assertFails(claim(as('late'), 'late'));                                                           // only once
  await assertFails(updateDoc(doc(as('late'), 'setup/dedicated'), { open: true }));
  await assertFails(getDoc(doc(as('late'), 'setup/dedicated')));
  await assertSucceeds(getDoc(doc(as('owner2'), 'setup/dedicated')));
});

test('company directory: anyone may read one code; only the owner lists or writes', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'tenantDirectory/dedi'), { name: 'Dedi', status: 'active', firebaseConfig: { projectId: 'x' } }));
  await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'tenantDirectory/dedi')));
  await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'tenantDirectory')));
  await assertFails(getDocs(collection(as('mnsb-admin'), 'tenantDirectory')));
  await assertFails(setDoc(doc(as('mnsb-admin'), 'tenantDirectory/evil'), { name: 'x' }));
  await assertFails(updateDoc(doc(as('mnsb-admin'), 'tenantDirectory/dedi'), { status: 'active' }));
  await assertSucceeds(getDocs(collection(as('owner'), 'tenantDirectory')));
  await assertSucceeds(setDoc(doc(as('owner'), 'tenantDirectory/dedi'), { status: 'suspended' }, { merge: true }));
});

// ── Departments: one company, separate data per department ──
async function seedStore() {
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, 'tenants/mnsb/members/store-mgr'), { role: 'manager', status: 'active', dept: 'store', name: 'Store mgr' });
    await setDoc(doc(db, 'tenants/mnsb/members/store-tech'), { role: 'technician', status: 'active', dept: 'store', name: 'Store tech' });
    await setDoc(doc(db, 'tenants/mnsb/depts/store/parts/s1'), { name: 'Store glove', qty: 9 });
    await setDoc(doc(db, 'tenants/mnsb/depts/store/suppliers/x'), { name: 'GLOVE SUPPLIER' });
  });
}
test('departments: each sees only its own data; the company admin sees all', async () => {
  await seedStore();
  await assertSucceeds(getDocs(collection(as('store-mgr'), 'tenants/mnsb/depts/store/parts')));
  await assertSucceeds(getDocs(collection(as('store-tech'), 'tenants/mnsb/depts/store/parts')));
  await assertFails(getDocs(collection(as('store-mgr'), 'tenants/mnsb/parts')));             // main dept
  await assertFails(getDocs(collection(as('store-mgr'), 'tenants/mnsb/suppliers')));
  await assertFails(getDocs(collection(as('store-mgr'), 'tenants/mnsb/transactions')));
  await assertFails(getDocs(collection(as('mnsb-mgr'), 'tenants/mnsb/depts/store/parts')));  // other manager
  await assertFails(getDocs(collection(as('mnsb-mgr'), 'tenants/mnsb/depts/store/suppliers')));
  await assertFails(getDoc(doc(as('mnsb-tech'), 'tenants/mnsb/depts/store/parts/s1')));
  await assertSucceeds(getDocs(collection(as('mnsb-admin'), 'tenants/mnsb/depts/store/parts')));
  await assertSucceeds(getDocs(collection(as('mnsb-admin'), 'tenants/mnsb/parts')));
  await assertFails(getDocs(collection(as('acme-admin'), 'tenants/mnsb/depts/store/parts'))); // other company
});
test('departments: writes stay inside the department', async () => {
  await seedStore();
  await assertSucceeds(setDoc(doc(as('store-mgr'), 'tenants/mnsb/depts/store/parts/s2'), S({ name: 'Mask', qty: 3 })));
  await assertFails(setDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/depts/store/parts/s3'), S({ name: 'x', qty: 1 })));
  await assertFails(setDoc(doc(as('store-mgr'), 'tenants/mnsb/parts/p9'), S({ name: 'x', qty: 1 })));
  await assertFails(setDoc(doc(as('store-tech'), 'tenants/mnsb/depts/store/parts/s4'), S({ name: 'x', qty: 1 })));   // technician
  await assertSucceeds(addDoc(collection(as('store-tech'), 'tenants/mnsb/depts/store/approvals'), S({ requestedByUid: 'store-tech', status: 'pending' })));
  // delete with its deletion record in the department
  const sm = as('store-mgr'), b = writeBatch(sm);
  b.delete(doc(sm, 'tenants/mnsb/depts/store/parts/s1'));
  b.set(doc(sm, 'tenants/mnsb/depts/store/deletions/parts~s1'), { col: 'parts', docId: 's1', deletedAt: serverTimestamp() });
  await assertSucceeds(b.commit());
  // a company with a part limit (trial) cannot use departments
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'tenants/mnsb'), { maxParts: 10 }));
  await assertFails(setDoc(doc(as('store-mgr'), 'tenants/mnsb/depts/store/parts/slot-1'), S({ name: 'x', qty: 1 })));
});
test('departments: a manager adds and edits users of their own department only', async () => {
  await seedStore();
  const add = (db, uid, dept) => { const b = writeBatch(db);
    b.set(doc(db, `tenants/mnsb/members/${uid}`), { role: 'technician', status: 'active', name: uid, dept });
    b.set(doc(db, `userTenants/${uid}`), { tenantId: 'mnsb' });
    b.update(doc(db, 'tenants/mnsb'), { userCount: increment(1) }); return b.commit(); };
  await assertSucceeds(add(as('store-mgr'), 'new-store', 'store'));
  await assertFails(add(as('store-mgr'), 'new-main', 'main'));
  await assertFails(add(as('mnsb-mgr'), 'new-store2', 'store'));
  await assertSucceeds(add(as('mnsb-admin'), 'new-store3', 'store'));
  await assertFails(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/members/store-tech'), { role: 'engineer' }));     // other dept
  await assertFails(updateDoc(doc(as('store-mgr'), 'tenants/mnsb/members/store-tech'), { dept: 'main' }));       // move out
  await assertSucceeds(updateDoc(doc(as('store-mgr'), 'tenants/mnsb/members/store-tech'), { role: 'engineer' }));
  await assertSucceeds(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb/members/store-tech'), { dept: 'main' }));   // admin moves
  // department list lives on the company doc: admin only
  await assertSucceeds(updateDoc(doc(as('mnsb-admin'), 'tenants/mnsb'), { depts: { main: { name: 'Maintenance' }, store: { name: 'Store' } } }));
  await assertFails(updateDoc(doc(as('mnsb-mgr'), 'tenants/mnsb'), { depts: { main: { name: 'X' } } }));
});
test('tools register: editors keep the list, anyone in the department checks out and returns', async () => {
  await seedStore();
  const T = 'tenants/mnsb/tools/t1';
  await assertSucceeds(setDoc(doc(as('mnsb-mgr'), T), { name: 'Torque wrench 3/8', status: 'in' }));
  await assertFails(setDoc(doc(as('mnsb-tech'), 'tenants/mnsb/tools/t2'), { name: 'x', status: 'in' }));        // technician cannot add
  await assertFails(setDoc(doc(as('mnsb-mgr'), 'tenants/mnsb/tools/t3'), { name: 'x', status: 'out' }));        // must start in
  // technician checks it out with a log entry in their own name
  const tech = as('mnsb-tech'), b = writeBatch(tech);
  b.update(doc(tech, T), { status: 'out', holder: 'Hafiz', holderUid: 'mnsb-tech', outAt: 1, outBy: 'Hafiz' });
  b.set(doc(tech, 'tenants/mnsb/toolLog/l1'), { toolId: 't1', action: 'out', byUid: 'mnsb-tech', ts: serverTimestamp(), at: 1, person: 'Hafiz' });
  await assertSucceeds(b.commit());
  // already out: nobody can take it again; technician cannot rename it
  await assertFails(updateDoc(doc(as('mnsb-mgr'), T), { status: 'out', holder: 'Aiman' }));
  await assertFails(updateDoc(doc(tech, T), { name: 'Mine now' }));
  await assertFails(addDoc(collection(tech, 'tenants/mnsb/toolLog'), { toolId: 't1', action: 'in', byUid: 'someone-else', ts: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(tech, T), { status: 'in', holder: '', lastInAt: 2, lastInBy: 'Hafiz' }));
  await assertFails(updateDoc(doc(tech, 'tenants/mnsb/toolLog/l1'), { person: 'x' }));                         // log is permanent
  await assertSucceeds(updateDoc(doc(as('mnsb-mgr'), T), { name: 'Torque wrench 3/8 (20-100 Nm)' }));
  // other departments cannot see or move it
  await assertFails(getDoc(doc(as('store-tech'), T)));
  await assertFails(updateDoc(doc(as('store-tech'), T), { status: 'out', holder: 'x' }));
  await assertSucceeds(setDoc(doc(as('store-mgr'), 'tenants/mnsb/depts/store/tools/s1'), { name: 'Pallet jack', status: 'in' }));
  await assertFails(deleteDoc(doc(tech, T)));
  await assertSucceeds(deleteDoc(doc(as('mnsb-mgr'), T)));
});

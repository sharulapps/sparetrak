#!/usr/bin/env python3
"""Writes the per-department collection rules into firestore.rules.

The same rules apply to a company's main department (tenants/{tid}/{col}) and to every
other department (tenants/{tid}/depts/{did}/{col}). They are kept once, in TEMPLATE below,
and written twice between the  // <dept-rules:main>  and  // <dept-rules:depts>  markers.
Edit TEMPLATE, then run:  python3 tools/gen-dept-rules.py
"""
import re, pathlib

RULES = pathlib.Path(__file__).resolve().parent.parent / 'firestore.rules'

# {D}: the department id expression; {B}: the path of the department's data
TEMPLATE = r'''
      match /parts/{id} {
        allow read: if inDept(tid, {D});
        allow create: if canEditPartsIn(tid, {D}) && {PARTID} && stamped() && qtyOk();
        allow delete: if canEditPartsIn(tid, {D}) && logged({B}/deletions/$('parts~' + id));
        allow update: if canMoveStockIn(tid, {D}) && stamped() && qtyUnchangedOrOk();
      }

      match /transactions/{id} {
        allow read: if inDept(tid, {D});
        allow create: if (canMoveStockIn(tid, {D}) || canApproveIn(tid, {D})) && stamped();
        // keep the audit trail
        allow update: if hasRoleIn(tid, {D}, ['admin']) && stamped();
        allow delete: if hasRoleIn(tid, {D}, ['admin']) && logged({B}/deletions/$('transactions~' + id));
      }

      match /approvals/{id} {
        allow read: if inDept(tid, {D});
        allow create: if inDept(tid, {D})
          && request.resource.data.requestedByUid == request.auth.uid
          && request.resource.data.status == 'pending'
          && stamped();
        // Only a pending request can be approved / rejected (no double booking)
        allow update: if canApproveIn(tid, {D}) && stamped() && resource.data.status == 'pending';
        allow delete: if hasRoleIn(tid, {D}, ['admin']) && logged({B}/deletions/$('approvals~' + id));
      }

      // Supplier records (contacts, terms). Parts link to them by supplier name.
      match /suppliers/{id} {
        allow read: if inDept(tid, {D});
        allow create, update: if hasRoleIn(tid, {D}, ['admin','manager','engineer','purchasing'])
          && request.resource.data.name is string
          && request.resource.data.name.size() > 0
          && request.resource.data.name.size() <= 200;
        allow delete: if hasRoleIn(tid, {D}, ['admin','manager','engineer','purchasing']);
      }

      // Tools register: who took which tool and when it came back. Not stock: no quantity,
      // no value. Admin / manager / engineer keep the list; anyone in the department checks
      // a tool out or returns it. A tool that is out cannot be taken again until returned.
      match /tools/{id} {
        function toolNameOk() {
          return request.resource.data.name is string
            && request.resource.data.name.size() > 0 && request.resource.data.name.size() <= 200;
        }
        function toolMove() {
          return request.resource.data.diff(resource.data).affectedKeys()
              .hasOnly(['status','holder','holderUid','outAt','dueAt','outNote','outBy','lastInAt','lastInBy'])
            && ((resource.data.status == 'in' && request.resource.data.status == 'out'
                 && request.resource.data.holder is string && request.resource.data.holder.size() > 0)
              || (resource.data.status == 'out' && request.resource.data.status == 'in'));
        }
        allow read: if inDept(tid, {D});
        allow create: if hasRoleIn(tid, {D}, ['admin','manager','engineer']) && toolNameOk()
          && request.resource.data.status == 'in';
        allow update: if (inDept(tid, {D}) && toolMove())
          || (hasRoleIn(tid, {D}, ['admin','manager','engineer']) && toolNameOk()
              && !request.resource.data.diff(resource.data).affectedKeys()
                .hasAny(['status','holder','holderUid','outAt','dueAt','outNote','outBy','lastInAt','lastInBy']));
        allow delete: if hasRoleIn(tid, {D}, ['admin','manager','engineer']);
      }

      // Tool movements: written in the recorder's own name, never edited or deleted.
      match /toolLog/{id} {
        allow read: if inDept(tid, {D});
        allow create: if inDept(tid, {D})
          && request.resource.data.byUid == request.auth.uid
          && request.resource.data.ts == request.time
          && request.resource.data.action in ['out','in']
          && request.resource.data.toolId is string;
        allow update, delete: if false;
      }

      // Team stocktake: a lead or store role starts it; each member takes the categories
      // they will count (claims/{category}, first come, locked for others) and records
      // counts in their own name while it is open. Admin / manager / engineer finalize.
      match /stocktakes/{sid} {
        function stkOpen() {
          return get({B}/stocktakes/$(sid)).data.status == 'open';
        }
        allow read: if inDept(tid, {D});
        allow create: if hasRoleIn(tid, {D}, ['admin','manager','engineer','production','finance','purchasing'])
          && request.resource.data.status == 'open';
        allow update: if hasRoleIn(tid, {D}, ['admin','manager','engineer']);
        match /claims/{cat} {
          allow read: if inDept(tid, {D});
          // create only: a category someone has taken cannot be overwritten
          allow create: if inDept(tid, {D}) && request.resource.data.uid == request.auth.uid && stkOpen();
          allow delete: if inDept(tid, {D}) && (resource.data.uid == request.auth.uid || hasRoleIn(tid, {D}, ['admin','manager','engineer']));
        }
        match /counts/{pid} {
          allow read: if inDept(tid, {D});
          allow create, update: if inDept(tid, {D})
            && request.resource.data.countedByUid == request.auth.uid
            && request.resource.data.actualQty is int && request.resource.data.actualQty >= 0
            && stkOpen();
        }
      }

      // Audit trail: anyone in the department adds entries in their own name;
      // nobody can edit or delete them. Admin and manager read them.
      match /auditLog/{id} {
        allow read: if hasRoleIn(tid, {D}, ['admin','manager']);
        allow create: if inDept(tid, {D})
          && request.resource.data.uid == request.auth.uid
          && request.resource.data.ts == request.time
          && request.resource.data.at is number
          && request.resource.data.action is string;
        allow update, delete: if false;
      }

      // deletions/{col}~{docId}: tells other devices to drop a deleted doc.
      // Only written together with the real delete (the doc must be gone after the batch).
      match /deletions/{key} {
        allow read: if inDept(tid, {D});
        allow create, update: if request.resource.data.keys().hasOnly(['col','docId','deletedAt'])
          && request.resource.data.col in ['parts','transactions','approvals']
          && request.resource.data.docId is string
          && key == request.resource.data.col + '~' + request.resource.data.docId
          && request.resource.data.deletedAt == request.time
          && !existsAfter({B}/$(request.resource.data.col)/$(request.resource.data.docId))
          && (request.resource.data.col == 'parts' ? canEditPartsIn(tid, {D}) : hasRoleIn(tid, {D}, ['admin']));
        allow delete: if false;
      }
'''

MAIN = dict(D="'main'", B='/databases/$(db)/documents/tenants/$(tid)', PARTID='partIdAllowed(tid, id)')
# Departments exist only for companies without a part limit (slot-N ids are per company)
DEPT = dict(D='did', B='/databases/$(db)/documents/tenants/$(tid)/depts/$(did)',
            PARTID="get(tenantPath(tid)).data.get('maxParts', 0) == 0")

def fill(v, indent=''):
    t = TEMPLATE.replace('{D}', v['D']).replace('{B}', v['B']).replace('{PARTID}', v['PARTID'])
    return ''.join((indent + l if l.strip() else l) for l in t.strip('\n').splitlines(True))

src = RULES.read_text()
for name, v, ind in [('main', MAIN, ''), ('depts', DEPT, '  ')]:
    pat = re.compile(r'(// <dept-rules:%s>[^\n]*\n)(.*?)([ \t]*// </dept-rules:%s>)' % (name, name), re.S)
    assert pat.search(src), 'marker missing: ' + name
    src = pat.sub(lambda m: m.group(1) + fill(v, ind) + '\n' + m.group(3), src)
RULES.write_text(src)
print('firestore.rules: department rules written')

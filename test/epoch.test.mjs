// M5 connection epoch: approvals/proposals minted before a client
// disconnect/reconnect must not execute after. Unit + fake-D1 semantics +
// real SQLite (node:sqlite, skipped where unavailable) applying the actual
// migrations, so the atomic epoch predicates are verified as SQL, not mocks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeConnectionEpoch, connectionEpochMatches } from "../src/security.mjs";
import { insertProposal, proposalFloodCheck, claimProposalDecision,
  getConnectionEpoch, bumpConnectionEpoch, assertProposalCurrentEpoch,
  insertApprovalRecord, consumeApprovalRecord, publicProposal } from "../src/proposals.mjs";

const future = () => new Date(Date.now() + 36e5).toISOString();
const prop = (id, extra = {}) => ({ id, clientId: "acme-cafe", tool: "gbp_reply_review",
  payload: { client_id: "acme-cafe", comment: "thanks" }, payloadHash: `h-${id}`,
  preview: "reply", ...extra });

// --- pure helpers -------------------------------------------------------------
test("epoch: normalize/match fail closed on missing or corrupt values", () => {
  assert.equal(normalizeConnectionEpoch(1), 1);
  assert.equal(normalizeConnectionEpoch("3"), 3);
  for (const bad of [null, undefined, 0, -1, 1.5, NaN, true, "", "x", "01", {}, []])
    assert.equal(normalizeConnectionEpoch(bad), null, JSON.stringify(bad));
  assert.equal(connectionEpochMatches(2, 2), true, "current epoch passes");
  assert.equal(connectionEpochMatches(1, 2), false, "stale epoch rejected");
  assert.equal(connectionEpochMatches(null, 1), false, "missing minted epoch fails closed");
  assert.equal(connectionEpochMatches(1, null), false, "missing current epoch fails closed");
  assert.equal(connectionEpochMatches(null, null), false, "both missing never matches");
  assert.throws(() => assertProposalCurrentEpoch({ connection_epoch: 1 }, 2),
    e => e.code === "connection_epoch_stale");
  assert.throws(() => assertProposalCurrentEpoch({ connection_epoch: null }, 1),
    e => e.code === "connection_epoch_stale", "pre-0007 proposal cannot approve");
  assert.doesNotThrow(() => assertProposalCurrentEpoch({ connection_epoch: 2 }, 2));
  assert.equal(publicProposal({ id: "x", payload_json: "{}", status: "pending",
    expires_at: future() }).connection_epoch, null, "legacy row exposes null epoch");
});

// --- fake D1 honouring the epoch SQL semantics --------------------------------
function fakeDb({ noEpochColumn = false } = {}) {
  const tables = { clients: [{ id: "acme-cafe", revoked: 0, connection_epoch: 1 }],
    proposals: [], approvals: [] };
  const client = id => tables.clients.find(c => c.id === id);
  const epochCurrent = (clientId, stamped) => {
    const c = client(clientId);
    return !!c && !c.revoked && stamped !== null && stamped !== undefined &&
      stamped === c.connection_epoch;
  };
  const stmt = sql => ({ args: [], bind(...a) { this.args = a; return this; },
    guard() { if (noEpochColumn && /connection_epoch/.test(sql))
      throw new Error("no such column: connection_epoch"); },
    async first() { this.guard(); const a = this.args;
      if (/SELECT connection_epoch, revoked FROM gbp_clients/.test(sql)) {
        const c = client(a[0]);
        return c ? { connection_epoch: c.connection_epoch, revoked: c.revoked } : null; }
      if (/FROM gbp_proposals WHERE client_id=\? AND payload_hash=\?/.test(sql)) {
        const p = tables.proposals.find(x => x.client_id === a[0] &&
          x.payload_hash === a[1] && x.status === "pending" && x.expires_at > a[2] &&
          (!/connection_epoch=\?/.test(sql) || x.connection_epoch === a[3]));
        return p ? { id: p.id, expires_at: p.expires_at } : null; }
      if (/COUNT\(\*\).*gbp_proposals/.test(sql))
        return { n: tables.proposals.filter(p => p.client_id === a[0] &&
          p.status === "pending" && p.expires_at > a[1]).length };
      return null; },
    async run() { this.guard(); const a = this.args;
      if (/UPDATE gbp_clients SET connection_epoch=COALESCE/.test(sql)) {
        const c = client(a[0]); if (!c) return { meta: { changes: 0 } };
        c.connection_epoch = (c.connection_epoch ?? 1) + 1;
        return { meta: { changes: 1 } }; }
      if (/INSERT INTO gbp_proposals/.test(sql)) {
        tables.proposals.push({ id: a[0], client_id: a[1], tool: a[2],
          payload_json: a[3], payload_hash: a[4], preview: a[5], status: "pending",
          expires_at: a[6],
          connection_epoch: /connection_epoch/.test(sql) ? a[7] : null,
          approval_id: null, decision_note: null });
        return { meta: { changes: 1 } }; }
      if (/UPDATE gbp_proposals SET status=\?/.test(sql)) {
        const p = tables.proposals.find(x => x.id === a[3] &&
          x.status === "pending" && x.expires_at > a[4] &&
          (!/SELECT connection_epoch FROM gbp_clients/.test(sql) ||
            epochCurrent(x.client_id, x.connection_epoch)));
        if (!p) return { meta: { changes: 0 } };
        p.status = a[0]; p.approval_id = a[1]; p.decision_note = a[2];
        return { meta: { changes: 1 } }; }
      if (/INSERT INTO gbp_approvals/.test(sql)) {
        tables.approvals.push({ id: a[0], payload_hash: a[1], expires_at: a[2],
          client_id: a[3], connection_epoch: a[4], used: 0 });
        return { meta: { changes: 1 } }; }
      if (/UPDATE gbp_approvals SET used=1/.test(sql)) {
        const r = tables.approvals.find(x => x.id === a[0] && !x.used &&
          x.payload_hash === a[1] && x.expires_at > a[2] &&
          x.client_id === a[3] && epochCurrent(a[4], x.connection_epoch));
        if (!r) return { meta: { changes: 0 } };
        r.used = 1; return { meta: { changes: 1 } }; }
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const env = opts => ({ DB: fakeDb(opts) });

test("epoch: proposal approve passes current, rejected stale/missing, reject always allowed", async () => {
  const e = env();
  await insertProposal(e, prop("p1", { connectionEpoch: 1 }));
  assert.equal(await claimProposalDecision(e, "p1",
    { status: "approved", approvalId: "a1", requireCurrentEpoch: true }), true,
    "current-epoch proposal approves");

  await insertProposal(e, prop("p2", { connectionEpoch: 1 }));
  assert.equal(await bumpConnectionEpoch(e, "acme-cafe"), 2, "disconnect/reconnect bumps");
  assert.equal(await claimProposalDecision(e, "p2",
    { status: "approved", approvalId: "a2", requireCurrentEpoch: true }), false,
    "stale-epoch proposal cannot approve after bump");
  assert.equal(e.DB.tables.proposals.find(p => p.id === "p2").status, "pending");
  assert.equal(await claimProposalDecision(e, "p2", { status: "rejected" }), true,
    "rejecting a stale proposal needs no epoch");

  await insertProposal(e, prop("p3")); // legacy unstamped (pre-0007 caller)
  assert.equal(await claimProposalDecision(e, "p3",
    { status: "approved", approvalId: "a3", requireCurrentEpoch: true }), false,
    "missing epoch fails closed at approve");
  await assert.rejects(() => insertProposal(e, prop("p4", { connectionEpoch: null })),
    err => err.code === "connection_epoch_stale", "invalid supplied epoch never mints");
  assert.equal(e.DB.tables.proposals.some(p => p.id === "p4"), false);
});

test("epoch: approval consume passes current once, stale/missing/wrong-client/revoked fail", async () => {
  const e = env();
  const mint = (id, epoch) => insertApprovalRecord(e, { id, payloadHash: "hash",
    expiresAt: future(), clientId: "acme-cafe", connectionEpoch: epoch });
  const spend = id => consumeApprovalRecord(e,
    { id, payloadHash: "hash", clientId: "acme-cafe" });

  await mint("ok", 1);
  assert.equal(await spend("ok"), true, "current epoch consumes");
  assert.equal(await spend("ok"), false, "still single-use");

  await mint("stale", 1);
  await bumpConnectionEpoch(e, "acme-cafe"); // disconnect
  e.DB.tables.clients[0].revoked = 1;
  assert.equal(await spend("stale"), false, "revoked + stale cannot execute");
  e.DB.tables.clients[0].revoked = 0; // reconnect (worker also bumps here)
  await bumpConnectionEpoch(e, "acme-cafe");
  assert.equal(await spend("stale"), false,
    "approval minted before disconnect/reconnect stays dead after reconnect");

  e.DB.tables.approvals.push({ id: "legacy", payload_hash: "hash",
    expires_at: future(), client_id: null, connection_epoch: null, used: 0 });
  assert.equal(await spend("legacy"), false, "pre-0007 NULL epoch fails closed");
  await mint("other", 3);
  assert.equal(await consumeApprovalRecord(e,
    { id: "other", payloadHash: "hash", clientId: "someone-else" }), false,
    "approval is bound to its client");
  assert.equal(await consumeApprovalRecord(e,
    { id: "other", payloadHash: "hash", clientId: null }), false,
    "missing client fails closed without consuming");
  await assert.rejects(() => mint("noepoch", undefined),
    err => err.code === "connection_epoch_stale", "mint without epoch refused");
});

test("epoch: flood duplicate is epoch-scoped; get/bump + pre-0007 fail closed", async () => {
  const e = env();
  await insertProposal(e, prop("p1", { connectionEpoch: 1 }));
  assert.equal((await proposalFloodCheck(e, "acme-cafe", "h-p1", 1)).duplicateId, "p1");
  await bumpConnectionEpoch(e, "acme-cafe");
  assert.equal((await proposalFloodCheck(e, "acme-cafe", "h-p1", 2)).duplicateId, null,
    "stale twin does not block re-proposing after reconnect");
  assert.deepEqual(await getConnectionEpoch(e, "acme-cafe"), { epoch: 2, revoked: false });
  assert.equal(await getConnectionEpoch(e, "nope"), null);
  assert.equal(await bumpConnectionEpoch(e, "nope"), null);

  const old = env({ noEpochColumn: true }); // pre-0007 database
  for (const call of [
    () => getConnectionEpoch(old, "acme-cafe"),
    () => bumpConnectionEpoch(old, "acme-cafe"),
    () => insertProposal(old, prop("px", { connectionEpoch: 1 })),
    () => insertApprovalRecord(old, { id: "ax", payloadHash: "h",
      expiresAt: future(), clientId: "acme-cafe", connectionEpoch: 1 }),
    () => consumeApprovalRecord(old, { id: "ax", payloadHash: "h", clientId: "acme-cafe" }),
    () => claimProposalDecision(old, "px", { status: "approved", requireCurrentEpoch: true }),
  ]) await assert.rejects(call, err => err.code === "migration_required" &&
    /0007_connection_epoch/.test(err.message), "pre-0007 fails closed, never unstamped");
});

test("epoch: migration 0007 is additive, run-once, fail-closed defaults", () => {
  const sql = readFileSync(new URL("../migrations/0007_connection_epoch.sql", import.meta.url), "utf8");
  assert.match(sql, /ALTER TABLE gbp_clients ADD COLUMN connection_epoch INTEGER NOT NULL DEFAULT 1/);
  assert.match(sql, /ALTER TABLE gbp_approvals ADD COLUMN client_id TEXT/);
  assert.match(sql, /ALTER TABLE gbp_approvals ADD COLUMN connection_epoch INTEGER/);
  assert.match(sql, /ALTER TABLE gbp_proposals ADD COLUMN connection_epoch INTEGER/);
  assert.match(sql, /exactly once/);
  assert.doesNotMatch(sql, /^\s*(DROP|DELETE|UPDATE)\b/m, "additive only");
});

// --- real SQLite: actual migrations + actual module SQL -----------------------
let DatabaseSync = null;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch { /* older Node */ }

test("epoch: real SQLite migrations + atomic predicates end to end",
  { skip: !DatabaseSync && "node:sqlite unavailable" }, async () => {
    const db = new DatabaseSync(":memory:");
    for (const f of ["0001_init.sql", "0005_client_bindings.sql",
                     "0006_proposals.sql", "0007_connection_epoch.sql"])
      db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
    // Pre-existing-style rows: client defaults to epoch 1; a legacy approval
    // (NULL client/epoch, as 0007 leaves existing rows) must fail closed.
    db.exec(`INSERT INTO gbp_clients(id,label,refresh_token_enc) VALUES('acme-cafe','Acme','enc');
             INSERT INTO gbp_approvals(id,payload_hash,expires_at)
               VALUES('legacy','hash','${future()}')`);
    const e = { DB: { prepare: sql => ({ args: [], bind(...a) { this.args = a; return this; },
      async first() { return db.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...this.args) }; },
      async run() { const r = db.prepare(sql).run(...this.args);
        return { meta: { changes: Number(r.changes) } }; } }) } };

    assert.deepEqual(await getConnectionEpoch(e, "acme-cafe"), { epoch: 1, revoked: false });
    assert.equal(await consumeApprovalRecord(e,
      { id: "legacy", payloadHash: "hash", clientId: "acme-cafe" }), false,
      "legacy NULL-epoch approval cannot execute");

    await insertProposal(e, prop("p1", { connectionEpoch: 1 }));
    await insertApprovalRecord(e, { id: "a1", payloadHash: "hash",
      expiresAt: future(), clientId: "acme-cafe", connectionEpoch: 1 });
    // Disconnect exactly as the worker will: revoke + bump in one statement.
    db.exec(`UPDATE gbp_clients SET revoked=1, refresh_token_enc='',
             connection_epoch=COALESCE(connection_epoch,1)+1 WHERE id='acme-cafe'`);
    assert.equal(await claimProposalDecision(e, "p1",
      { status: "approved", approvalId: "a1", requireCurrentEpoch: true }), false);
    assert.equal(await consumeApprovalRecord(e,
      { id: "a1", payloadHash: "hash", clientId: "acme-cafe" }), false);
    // Reconnect exactly as the OAuth upsert will: un-revoke + bump.
    db.exec(`UPDATE gbp_clients SET revoked=0, refresh_token_enc='enc2',
             connection_epoch=connection_epoch+1 WHERE id='acme-cafe'`);
    assert.deepEqual(await getConnectionEpoch(e, "acme-cafe"), { epoch: 3, revoked: false });
    assert.equal(await claimProposalDecision(e, "p1",
      { status: "approved", approvalId: "a1", requireCurrentEpoch: true }), false,
      "pre-disconnect proposal stays dead after reconnect");
    assert.equal(await consumeApprovalRecord(e,
      { id: "a1", payloadHash: "hash", clientId: "acme-cafe" }), false,
      "pre-disconnect approval stays dead after reconnect");
    // Fresh mint under the new epoch works.
    await insertProposal(e, prop("p2", { connectionEpoch: 3 }));
    assert.equal(await claimProposalDecision(e, "p2",
      { status: "approved", approvalId: "a2", requireCurrentEpoch: true }), true);
    await insertApprovalRecord(e, { id: "a2", payloadHash: "hash",
      expiresAt: future(), clientId: "acme-cafe", connectionEpoch: 3 });
    assert.equal(await consumeApprovalRecord(e,
      { id: "a2", payloadHash: "hash", clientId: "acme-cafe" }), true);
    db.close();
  });

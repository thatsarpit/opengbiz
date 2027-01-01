// External cron trigger (v2.13.1): dedicated token, fail closed, counts only.
import { test } from "node:test"; import assert from "node:assert";
import worker from "../src/worker.mjs";
import { cronTokenConfigured, cronCounts, cronStale, CRON_PATH } from "../src/cron.mjs";

const CRON = "test-cron-token-0123456789abcdef0123"; // 36 chars, dummy
function fakeDb() {
  const audit = [];
  return { audit, prepare(sql) { return { args: [], bind(...a) { this.args = a; return this; },
    async first() { if (/tool='cron_run'/.test(sql)) {
        const r = [...audit].reverse().find(a => a[1] === "cron_run");
        return r ? { created_at: r[3] } : null; } return null; },
    async all() { return { results: [] }; },
    async run() { if (/INSERT INTO gbp_audit_log/.test(sql))
        audit.push([...this.args, new Date().toISOString().replace("T", " ").slice(0, 19)]);
      return { meta: { changes: 1 } }; } }; } };
}
const env = (over = {}) => ({ DB: fakeDb(), MCP_BEARER_TOKEN: "test-mcp-token-123456",
  APPROVAL_BEARER_TOKEN: "test-approval-token-123", DASHBOARD_BEARER_TOKEN: "test-dash-token-12345",
  CRON_BEARER_TOKEN: CRON, ...over });
const post = (e, headers = {}, path = CRON_PATH) =>
  worker.fetch(new Request("https://x.example" + path, { method: "POST", headers }), e);

test("cron token config: unset/short/reused all fail closed", () => {
  assert.equal(cronTokenConfigured({}), false);
  assert.equal(cronTokenConfigured({ CRON_BEARER_TOKEN: "short" }), false);
  assert.equal(cronTokenConfigured({ CRON_BEARER_TOKEN: CRON, MCP_BEARER_TOKEN: CRON }), false);
  assert.equal(cronTokenConfigured({ CRON_BEARER_TOKEN: CRON, PUBSUB_SECRET: CRON }), false);
  assert.equal(cronTokenConfigured({ CRON_BEARER_TOKEN: CRON }), true);
});
test("cron counts: only checked/published/requeued/failed", () => {
  assert.deepEqual(cronCounts({ checked: 4, results: [{ status: "published" },
    { status: "requeued" }, { status: "failed" }, { status: "skipped_claimed_elsewhere" }] }),
    { checked: 4, published: 1, requeued: 1, failed: 1 });
  assert.equal(cronStale(null), null);
  assert.equal(cronStale(new Date().toISOString()), false);
  assert.equal(cronStale(new Date(Date.now() - 3600e3).toISOString()), true);
});
test("endpoint: 503 unconfigured, 401 wrong/other-lane token, 400 query token, 405 GET", async () => {
  assert.equal((await post(env({ CRON_BEARER_TOKEN: undefined }),
    { authorization: `Bearer ${CRON}` })).status, 503);
  assert.equal((await post(env(), { authorization: "Bearer wrong-token-wrong-token-wrong" })).status, 401);
  assert.equal((await post(env(), { authorization: "Bearer test-mcp-token-123456" })).status, 401);
  assert.equal((await post(env(), { authorization: `Bearer ${CRON}` },
    CRON_PATH + "?token=" + CRON)).status, 400);
  const get = await worker.fetch(new Request("https://x.example" + CRON_PATH), env());
  assert.equal(get.status, 405);
});
test("endpoint: valid token runs jobs, counts only, audit + health surface it", async () => {
  const e = env();
  const res = await post(e, { authorization: `Bearer ${CRON}` });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(),
    ["checked", "failed", "ok", "published", "ran_at", "requeued"]);
  assert.equal(body.checked, 0);
  assert.ok(e.DB.audit.some(a => a[1] === "cron_run" && /source=external/.test(a[2])));
  const health = await (await worker.fetch(new Request("https://x.example/health"), e)).json();
  assert.equal(health.cron_configured, true);
  assert.ok(health.last_cron_run_at); assert.equal(health.cron_stale, false);
});

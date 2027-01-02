// Deploy-readiness tests: smoke script logic, migration inventory, and
// config/docs accuracy (env names, wrangler template, version consistency).
import { test } from "node:test";
import assert from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { parseArgs, runSmoke } from "../scripts/smoke.mjs";

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("smoke: parseArgs validates base url and flags", () => {
  assert.equal(parseArgs(["--base-url", "https://x.example/"]).baseUrl, "https://x.example");
  assert.equal(parseArgs(["--base-url=http://127.0.0.1:8787"]).baseUrl, "http://127.0.0.1:8787");
  assert.throws(() => parseArgs([]), /--base-url is required/);
  assert.throws(() => parseArgs(["--base-url", "http://x.example"]), /https/);
  assert.throws(() => parseArgs(["--base-url", "https://x.example", "--nope"]), /unknown/);
  assert.throws(() => parseArgs(["--base-url", "https://x.example", "--approval-dry-run"]), /approval-client/);
});

function fakeFetch(routes) {
  return async (url, init = {}) => {
    const path = new URL(url).pathname;
    const r = routes[path];
    if (!r) return new Response("not found", { status: 404 });
    return typeof r === "function" ? r(init) : r.clone();
  };
}
const jsonRes = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

function healthyRoutes() {
  return {
    "/health": jsonRes({ ok: true, app: "OpenGBiz", version: "2.6.0" }),
    "/mcp": init => {
      if (!init.headers.authorization) return jsonRes({ error: { code: "unauthorized" } }, 401);
      const body = JSON.parse(init.body);
      if (body.method === "initialize") return jsonRes({ result: { protocolVersion: "2025-06-18" } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      if (body.method === "ping") return jsonRes({ result: {} });
      return jsonRes({ result: { tools: [{ name: "gbp_health" }, { name: "gbp_weekly_report" }, { name: "gbp_reply_review" }] } });
    },
    "/approvals": jsonRes({ error: { code: "unauthorized" } }, 401),
    "/dashboard": new Response("<h1>Dashboard</h1> Demo mode — Sample data", { status: 200 }),
    "/app": new Response('<form id="login-form"><button>Sign in</button></form>', { status: 401 }),
  };
}

test("smoke: healthy deployment passes incl. 401 login page + MCP handshake", async () => {
  const opts = parseArgs(["--base-url", "https://x.example", "--expect-version", "2.6.0", "--require-token"]);
  const { ok, results } = await runSmoke(opts, {
    env: { MCP_BEARER_TOKEN: "t".repeat(20) }, fetchImpl: fakeFetch(healthyRoutes()),
  });
  assert.equal(ok, true, JSON.stringify(results));
  assert.equal(results.find(r => r.name === "app-login").status, "pass");
  assert.equal(results.find(r => r.name === "mcp-handshake").status, "pass");
});

test("smoke: wrong version, missing token, and --expect-app fail", async () => {
  const base = ["--base-url", "https://x.example"];
  let r = await runSmoke(parseArgs([...base, "--expect-version", "9.9.9"]),
    { env: {}, fetchImpl: fakeFetch(healthyRoutes()) });
  assert.equal(r.ok, false);
  r = await runSmoke(parseArgs([...base, "--require-token"]),
    { env: {}, fetchImpl: fakeFetch(healthyRoutes()) });
  assert.equal(r.ok, false);
  r = await runSmoke(parseArgs([...base, "--expect-app"]),
    { env: { MCP_BEARER_TOKEN: "t".repeat(20) }, fetchImpl: fakeFetch(healthyRoutes()) });
  assert.equal(r.ok, true, JSON.stringify(r.results)); // 401+login is healthy
  const noApp = healthyRoutes(); noApp["/app"] = new Response("not found", { status: 404 });
  r = await runSmoke(parseArgs([...base, "--expect-app"]),
    { env: { MCP_BEARER_TOKEN: "t".repeat(20) }, fetchImpl: fakeFetch(noApp) });
  assert.equal(r.ok, false);
  r = await runSmoke(parseArgs(base),
    { env: { MCP_BEARER_TOKEN: "t".repeat(20) }, fetchImpl: fakeFetch(noApp) });
  assert.equal(r.results.find(x => x.name === "app-login").status, "warn");
  const badApp = healthyRoutes();
  badApp["/app"] = new Response('<form id="login-form">Sign in</form>', { status: 503 });
  r = await runSmoke(parseArgs([...base, "--expect-app"]),
    { env: { MCP_BEARER_TOKEN: "t".repeat(20) }, fetchImpl: fakeFetch(badApp) });
  assert.equal(r.ok, false);
  assert.match(r.results.find(x => x.name === "app-login").detail, /DASHBOARD_BEARER_TOKEN/);
});

test("smoke: 503 on unauthenticated checks points at secret config", async () => {
  const routes = healthyRoutes();
  routes["/approvals"] = jsonRes({ error: { code: "server_misconfigured" } }, 503);
  const { ok, results } = await runSmoke(parseArgs(["--base-url", "https://x.example"]),
    { env: { MCP_BEARER_TOKEN: "t".repeat(20) }, fetchImpl: fakeFetch(routes) });
  assert.equal(ok, false);
  assert.match(results.find(x => x.name === "approvals-unauth-401").detail, /APPROVAL_BEARER_TOKEN/);
});

test("migrations: contiguous, ordered, idempotent except 0003/0005/0007/0010 ALTERs (run once)", () => {
  const files = readdirSync(new URL("../migrations", import.meta.url)).sort();
  assert.deepEqual(files, ["0001_init.sql", "0002_features.sql", "0003_security.sql", "0004_indexes.sql", "0005_client_bindings.sql", "0006_proposals.sql", "0007_connection_epoch.sql", "0008_oauth.sql", "0009_scoped_tokens.sql", "0010_epoch_pubsub_snapshots.sql", "0011_payments.sql"]);
  for (const f of files) {
    const sql = read(`migrations/${f}`);
    for (const m of sql.matchAll(/CREATE (TABLE|INDEX) (?!IF NOT EXISTS)/g))
      assert.fail(`${f}: CREATE ${m[1]} without IF NOT EXISTS`);
    if (!["0003_security.sql","0005_client_bindings.sql", "0006_proposals.sql", "0007_connection_epoch.sql", "0010_epoch_pubsub_snapshots.sql", "0011_payments.sql"].includes(f)) assert.ok(!/^ALTER TABLE/m.test(sql), `${f} must not ALTER`);
  }
  const alters = read("migrations/0003_security.sql").match(/^ALTER TABLE/gm) || [];
  assert.equal(alters.length, 2);
  // Every gbp_ table the code queries is created by a migration — or by
  // the gated tenancy/billing DRAFT, which must stay out of migrations/
  // (asserted by the exact file list above) until its launch gates pass.
  const draft = read("migrations-draft/0012_tenancy_billing.sql") + "\n" +
    read("migrations-draft/0013_client_report_links.sql") + "\n" +
    read("migrations-draft/0014_reply_stamps.sql") + "\n" +
    read("migrations-draft/0015_alert_sender.sql");
  assert.match(draft, /DRAFT — DO NOT APPLY/);
  const allSql = files.map(f => read(`migrations/${f}`)).join("\n") + "\n" + draft;
  const src = readdirSync(new URL("../src", import.meta.url))
    .map(f => read(`src/${f}`)).join("\n");
  for (const m of src.matchAll(/(?:FROM|INTO|UPDATE) (gbp_[a-z_]+)/g))
    assert.ok(allSql.includes(`CREATE TABLE IF NOT EXISTS ${m[1]}`), `missing migration for ${m[1]}`);
});

test("wrangler example + DEPLOY cover every env name the code reads", () => {
  const src = readdirSync(new URL("../src", import.meta.url))
    .map(f => read(`src/${f}`)).join("\n");
  const envNames = [...new Set([...src.matchAll(/env\.([A-Z][A-Z0-9_]+)/g)].map(m => m[1]))]
    .filter(n => n !== "DB");
  const wrangler = read("wrangler.example.toml");
  const deploy = read("DEPLOY.md");
  for (const name of envNames) {
    assert.ok(wrangler.includes(name), `wrangler.example.toml missing ${name}`);
    assert.ok(deploy.includes(name), `DEPLOY.md missing ${name}`);
  }
  assert.match(wrangler, /binding = "DB"/);
  assert.match(wrangler, /migrations_dir = "migrations"/);
  assert.match(wrangler, /compatibility_date = "\d{4}-\d{2}-\d{2}"/);
  assert.match(wrangler, /crons = \["\*\/15 \* \* \* \*"\]/);
  assert.match(wrangler, /\[vars\]\nGOOGLE_APP_STATUS = "testing"/);
  assert.ok(deploy.includes("DASHBOARD_BEARER_TOKEN"));
  assert.ok(deploy.includes("/oauth/callback"));
  assert.ok(deploy.includes("business.manage"));
  assert.match(deploy, /wrangler rollback/);
  // No doc may instruct putting the pubsub secret in the URL.
  for (const doc of ["README.md", ".dev.vars.example", "DEPLOY.md"])
    assert.ok(!read(doc).includes("?token=<"), `${doc} suggests query-token pubsub auth`);
});

test("version consistency: package.json, config, changelog", () => {
  const pkg = JSON.parse(read("package.json"));
  const config = read("src/config.mjs");
  assert.ok(config.includes(`VERSION = "${pkg.version}"`));
  const changelog = read("CHANGELOG.md");
  assert.match(changelog, /## \[2\.7\.0\]/);
  assert.ok(changelog.includes(`## [${pkg.version}]`));
});

test("executor example: approval rule prompts unless readOnlyHint, propose exempt", () => {
  const src = read("examples/executor-gbp-manager/index.ts");
  assert.match(src, /gbp_propose_write/);
  assert.match(src, /gbp_list_proposals/);
  assert.match(src, /readOnlyHint === true \? undefined : always\(\)/);
  assert.doesNotMatch(src, /destructiveHint === true \? always/);
});

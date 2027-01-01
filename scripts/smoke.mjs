#!/usr/bin/env node
// OpenGBiz post-deploy smoke test. Node >=18, zero dependencies.
//
//   MCP_BEARER_TOKEN=... node scripts/smoke.mjs --base-url https://<worker>
//   node scripts/smoke.mjs --base-url http://127.0.0.1:8787 --expect-version 2.7.0
//
// Tokens come from the environment only (never CLI args: args leak into
// shell history and process lists) and are never printed.
// Exit codes: 0 = all required checks passed (warnings allowed),
//             1 = a required check failed, 2 = usage error.
//
// This script performs NO Google writes. The optional approval dry-run
// (--approval-dry-run) only creates a 15-minute approval row in D1 for an
// exact payload and deliberately never executes it; see DEPLOY.md.
import { pathToFileURL } from "node:url";

export function parseArgs(argv, env = {}) {
  const opts = {
    baseUrl: env.SMOKE_BASE_URL || env.BASE_URL || "",
    expectVersion: "",
    expectApp: false,
    requireToken: false,
    approvalDryRun: false,
    approvalClient: "",
    approvalAccountLocation: "",
    timeoutMs: 10000,
    json: false,
    help: false,
  };
  const valueFlags = {
    "--base-url": "baseUrl",
    "--expect-version": "expectVersion",
    "--approval-client": "approvalClient",
    "--approval-account-location": "approvalAccountLocation",
    "--timeout-ms": "timeoutMs",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--expect-app") opts.expectApp = true;
    else if (arg === "--require-token") opts.requireToken = true;
    else if (arg === "--approval-dry-run") opts.approvalDryRun = true;
    else if (arg === "--json") opts.json = true;
    else if (arg in valueFlags) {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      opts[valueFlags[arg]] = arg === "--timeout-ms" ? Number(value) : value;
    } else if (arg.startsWith("--base-url=")) opts.baseUrl = arg.slice("--base-url=".length);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!opts.help) {
    if (!opts.baseUrl) throw new Error("--base-url is required (or set SMOKE_BASE_URL)");
    let url;
    try { url = new URL(opts.baseUrl); } catch { throw new Error(`--base-url is not a URL: ${opts.baseUrl}`); }
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("--base-url must be http(s)");
    if (url.protocol === "http:" && !["127.0.0.1", "localhost", "::1"].includes(url.hostname))
      throw new Error("--base-url must be https (http allowed only for localhost)");
    opts.baseUrl = url.origin + url.pathname.replace(/\/+$/, "");
    if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs < 100 || opts.timeoutMs > 60000)
      throw new Error("--timeout-ms must be 100..60000");
    if (opts.approvalDryRun && (!opts.approvalClient || !opts.approvalAccountLocation))
      throw new Error("--approval-dry-run needs --approval-client <slug> and --approval-account-location accounts/{id}/locations/{id}");
  }
  return opts;
}

export const HELP = `Usage: MCP_BEARER_TOKEN=... node scripts/smoke.mjs --base-url https://<worker> [options]
  --expect-version X.Y.Z   fail unless /health reports exactly this version
  --expect-app             fail unless GET /app serves a login page
                           (default: 404 is a warning for pre-v2.7.0 builds)
  --require-token          fail if MCP_BEARER_TOKEN is not set in the env
  --approval-dry-run       with APPROVAL_BEARER_TOKEN in env, create (never
                           execute) one approval; needs --approval-client and
                           --approval-account-location. No Google write.
  --timeout-ms N           per-request timeout (default 10000)
  --json                   machine-readable results
Exit: 0 pass (warnings allowed), 1 required check failed, 2 usage error.`;

async function request(fetchImpl, opts, path, init = {}) {
  const res = await fetchImpl(opts.baseUrl + path, {
    redirect: "manual",
    ...init,
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* HTML endpoints */ }
  return { status: res.status, text, json, location: res.headers?.get?.("location") || null };
}

const postJson = (body, token) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

export async function runSmoke(opts, { env = {}, fetchImpl = fetch } = {}) {
  const results = [];
  const add = (name, status, detail) => results.push({ name, status, detail });
  const check = async (name, fn) => {
    try { add(name, ...(await fn())); }
    catch (e) { add(name, "fail", `request error: ${e.cause?.code || e.name || "unknown"}`); }
  };

  await check("health", async () => {
    const r = await request(fetchImpl, opts, "/health");
    if (r.status !== 200 || r.json?.ok !== true) return ["fail", `GET /health -> ${r.status}`];
    if (opts.expectVersion && r.json.version !== opts.expectVersion)
      return ["fail", `version ${r.json.version} != expected ${opts.expectVersion}`];
    return ["pass", `ok, app=${r.json.app} version=${r.json.version}`];
  });

  await check("mcp-unauth-401", async () => {
    const r = await request(fetchImpl, opts, "/mcp", postJson({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    if (r.status === 401) return ["pass", "unauthenticated /mcp rejected"];
    if (r.status === 503) return ["fail", "/mcp -> 503: MCP_BEARER_TOKEN unset or <16 chars on the Worker"];
    return ["fail", `unauthenticated /mcp -> ${r.status}, expected 401`];
  });

  await check("approvals-unauth-401", async () => {
    const r = await request(fetchImpl, opts, "/approvals", postJson({ tool: "gbp_create_post", payload: {} }));
    if (r.status === 401) return ["pass", "unauthenticated /approvals rejected"];
    if (r.status === 503)
      return ["fail", "/approvals -> 503: APPROVAL_BEARER_TOKEN unset, <16 chars, or equal to MCP_BEARER_TOKEN"];
    return ["fail", `unauthenticated /approvals -> ${r.status}, expected 401`];
  });

  await check("dashboard-demo-labelled", async () => {
    const r = await request(fetchImpl, opts, "/dashboard");
    if (r.status !== 200) return ["fail", `GET /dashboard -> ${r.status}`];
    if (!/demo mode/i.test(r.text) || !/sample data/i.test(r.text))
      return ["fail", "/dashboard is missing its Demo mode / Sample data labelling"];
    return ["pass", "public dashboard is labelled demo/sample"];
  });

  await check("app-login", async () => {
    // Healthy contract: unauthenticated GET /app = 401 + login page HTML
    // (browsers render it, auth is required). 503 + login page means the
    // dashboard token is misconfigured. Anything else is a failure.
    const r = await request(fetchImpl, opts, "/app");
    const isLogin = /id="login-form"/.test(r.text) && /Sign in/.test(r.text);
    if (r.status === 401 && isLogin)
      return ["pass", "GET /app serves login page (401, auth required)"];
    if (r.status === 503 && isLogin)
      return ["fail", "/app -> 503: DASHBOARD_BEARER_TOKEN unset, <16 chars, or not distinct from MCP/approval tokens"];
    if (r.status === 404 && !opts.expectApp)
      return ["warn", "GET /app -> 404 (authenticated dashboard missing; expected pre-v2.7.0 — use --expect-app to require it)"];
    return ["fail", `GET /app -> ${r.status}${r.location ? ` -> ${r.location}` : ""} (expected 401 login page)`];
  });

  const mcpToken = env.MCP_BEARER_TOKEN || "";
  if (!mcpToken) {
    add("mcp-tools-list", opts.requireToken ? "fail" : "warn",
      "MCP_BEARER_TOKEN not set in env; tools/list not checked");
  } else {
    await check("mcp-tools-list", async () => {
      const r = await request(fetchImpl, opts, "/mcp",
        postJson({ jsonrpc: "2.0", id: 2, method: "tools/list" }, mcpToken));
      const tools = r.json?.result?.tools;
      if (r.status !== 200 || !Array.isArray(tools) || tools.length === 0)
        return ["fail", `tools/list -> ${r.status}`];
      const names = new Set(tools.map(t => t.name));
      const missing = ["gbp_health", "gbp_weekly_report", "gbp_reply_review"].filter(n => !names.has(n));
      if (missing.length) return ["fail", `tools/list missing: ${missing.join(", ")}`];
      return ["pass", `${tools.length} tools listed`];
    });
    await check("mcp-handshake", async () => {
      const init = await request(fetchImpl, opts, "/mcp",
        postJson({ jsonrpc: "2.0", id: 3, method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } }, mcpToken));
      if (init.status !== 200 || !init.json?.result?.protocolVersion)
        return ["fail", `initialize -> ${init.status}`];
      const note = await request(fetchImpl, opts, "/mcp",
        postJson({ jsonrpc: "2.0", method: "notifications/initialized" }, mcpToken));
      if (note.status !== 202) return ["fail", `notifications/initialized -> ${note.status}, expected 202`];
      const ping = await request(fetchImpl, opts, "/mcp",
        postJson({ jsonrpc: "2.0", id: 4, method: "ping" }, mcpToken));
      if (ping.status !== 200 || !ping.json?.result) return ["fail", `ping -> ${ping.status}`];
      return ["pass", `initialize ${init.json.result.protocolVersion}, notification 202, ping ok`];
    });
  }

  if (opts.approvalDryRun) {
    const approvalToken = env.APPROVAL_BEARER_TOKEN || "";
    if (!approvalToken) {
      add("approval-dry-run", "fail", "APPROVAL_BEARER_TOKEN not set in env");
    } else {
      await check("approval-dry-run", async () => {
        // Creates an approval row only. Nothing is executed, no Google write.
        const r = await request(fetchImpl, opts, "/approvals", postJson({
          tool: "gbp_create_post",
          payload: {
            client_id: opts.approvalClient,
            account_location: opts.approvalAccountLocation,
            post: { topicType: "STANDARD", summary: "OpenGBiz smoke test — approval created, never executed." },
          },
        }, approvalToken));
        if (r.status !== 200 || !r.json?.approval_id)
          return ["fail", `approval create -> ${r.status} ${r.json?.error?.code || ""}`.trim()];
        return ["pass", `approval created (expires in ${r.json.expires_in_minutes} min), deliberately not executed`];
      });
    }
  } else {
    add("approval-dry-run", "warn",
      "skipped. To dry-run: APPROVAL_BEARER_TOKEN=... node scripts/smoke.mjs --base-url <url> " +
      "--approval-dry-run --approval-client <slug> --approval-account-location accounts/{id}/locations/{id} " +
      "(creates an approval row only; never executes it, no Google write)");
  }

  const failed = results.filter(r => r.status === "fail").length;
  return { ok: failed === 0, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2), process.env); }
  catch (e) { console.error(`smoke: ${e.message}\n${HELP}`); process.exit(2); }
  if (opts.help) { console.log(HELP); process.exit(0); }
  const { ok, results } = await runSmoke(opts, { env: process.env });
  if (opts.json) console.log(JSON.stringify({ ok, baseUrl: opts.baseUrl, results }, null, 2));
  else {
    for (const r of results)
      console.log(`${r.status === "pass" ? "PASS" : r.status === "warn" ? "WARN" : "FAIL"} ${r.name}: ${r.detail}`);
    console.log(ok ? "SMOKE PASS" : "SMOKE FAIL");
  }
  process.exit(ok ? 0 : 1);
}

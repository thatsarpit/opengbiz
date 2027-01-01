// MCP Streamable HTTP transport conformance (legacy handshake era) +
// canonical-origin alias handling. Dummy credentials only.
import { test } from "node:test"; import assert from "node:assert";
import worker, { TOOLS } from "../src/worker.mjs";

const TOKEN = "test-mcp-bearer-token";
const env = (over = {}) => ({
  DB: { prepare: () => ({ bind() { return this; },
    async first() { return null; }, async all() { return { results: [] }; },
    async run() { return { meta: { changes: 1 } }; } }) },
  MCP_BEARER_TOKEN: TOKEN,
  APPROVAL_BEARER_TOKEN: "test-approval-bearer-token",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  GOOGLE_CLIENT_ID: "test-client-id", GOOGLE_CLIENT_SECRET: "test-client-secret",
  ...over,
});
const post = (body, headers = {}, url = "https://gbp.example.com/mcp") =>
  worker.fetch(new Request(url, { method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json",
      accept: "application/json, text/event-stream", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body) }), env());

test("mcp: initialize negotiates protocol version, declares tools + instructions", async () => {
  for (const [requested, expected] of [["2025-03-26", "2025-03-26"],
      ["2025-06-18", "2025-06-18"], ["2025-11-25", "2025-11-25"],
      ["1999-01-01", "2025-11-25"], [undefined, "2025-11-25"]]) {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: requested, capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    const j = await r.json();
    assert.equal(j.result.protocolVersion, expected, String(requested));
    assert.equal(j.result.capabilities.tools.listChanged, false);
    assert.match(j.result.instructions, /approval/i);
    assert.equal(j.result.serverInfo.name, "OpenGBiz");
  }
});

test("mcp: notifications get 202 empty, ping answers, empty resources/prompts", async () => {
  const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(note.status, 202);
  assert.equal(await note.text(), "");
  const ping = await post({ jsonrpc: "2.0", id: 2, method: "ping" });
  assert.deepEqual((await ping.json()).result, {});
  for (const [method, key] of [["resources/list", "resources"], ["prompts/list", "prompts"]]) {
    const r = await post({ jsonrpc: "2.0", id: 3, method });
    assert.deepEqual((await r.json()).result[key], []);
  }
});

test("mcp: tools/list carries annotations + titles; reads vs destructive writes", async () => {
  const r = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const tools = (await r.json()).result.tools;
  assert.equal(tools.length, TOOLS.length);
  const byName = Object.fromEntries(tools.map(t => [t.name, t]));
  assert.equal(byName.gbp_list_reviews.annotations.readOnlyHint, true);
  assert.equal(byName.gbp_reply_review.annotations.readOnlyHint, false);
  assert.equal(byName.gbp_delete_post.annotations.destructiveHint, true);
  assert.equal(byName.gbp_disconnect_client.annotations.destructiveHint, true);
  assert.equal(byName.gbp_propose_write.annotations.readOnlyHint, false);
  assert.equal(byName.gbp_propose_write.annotations.destructiveHint, false);
  for (const t of tools) assert.ok(t.title && t.annotations, t.name);
});

test("mcp: header validation — content-type 415, accept 406, protocol 400, origin 403", async () => {
  let r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "content-type": "text/plain" });
  assert.equal(r.status, 415);
  r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { accept: "text/html" });
  assert.equal(r.status, 406);
  r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "2026-07-28" });
  assert.equal(r.status, 400);
  r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example.com" });
  assert.equal(r.status, 403);
  r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://gbp.example.com" });
  assert.equal(r.status, 200);
});

test("mcp: batch/invalid request -32600, lowercase bearer scheme accepted, 401 challenge", async () => {
  let r = await post([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error.code, -32600);
  r = await post({ jsonrpc: "2.0", id: 1, method: "ping" },
    { authorization: `bearer ${TOKEN}` });
  assert.equal(r.status, 200);
  r = await worker.fetch(new Request("https://gbp.example.com/mcp", { method: "POST",
    headers: { "content-type": "application/json" }, body: "{}" }), env());
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate") || "", /^Bearer realm=/);
  r = await worker.fetch(new Request("https://gbp.example.com/mcp", { method: "GET" }), env());
  assert.equal(r.status, 401, "unauthenticated GET gets discovery challenge");
  r = await worker.fetch(new Request("https://gbp.example.com/mcp",
    { method: "GET", headers: { authorization: `Bearer ${TOKEN}` } }), env());
  assert.equal(r.status, 405);
  assert.equal(r.headers.get("allow"), "POST");
});

test("canonical origin: connect link minted via alias uses canonical host", async () => {
  const e = env({ CANONICAL_ORIGIN: "https://gbp.example.com" });
  const r = await worker.fetch(new Request("https://opengbiz.example.com/connect-link", {
    method: "POST",
    headers: { authorization: "Bearer test-approval-bearer-token", "content-type": "application/json" },
    body: JSON.stringify({ client_id: "demo-x", label: "Demo X" }) }), e);
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.ok(j.connect_url.startsWith("https://gbp.example.com/connect?state="), j.connect_url);
});

test("canonical origin: invalid value fails connect paths closed, health stays up", async () => {
  const e = env({ CANONICAL_ORIGIN: "http://insecure.example.com/path" });
  const r = await worker.fetch(new Request("https://gbp.example.com/connect-link", {
    method: "POST",
    headers: { authorization: "Bearer test-approval-bearer-token", "content-type": "application/json" },
    body: JSON.stringify({ client_id: "demo-x", label: "Demo X" }) }), e);
  assert.equal(r.status, 500);
  const h = await worker.fetch(new Request("https://gbp.example.com/health"), e);
  assert.equal(h.status, 200);
});

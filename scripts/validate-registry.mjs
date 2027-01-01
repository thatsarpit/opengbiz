#!/usr/bin/env node
// Validate server.json (official MCP registry, schema 2025-12-11) and
// glama.json against registry rules + repo consistency, offline.
//   node scripts/validate-registry.mjs
// Exit 0 = publishable shape (submission itself stays gated, see
// docs/mcp-registry.md), 1 = validation errors, 2 = usage/read error.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const REGISTRY_SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
const NAME_RE = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;
const RANGE_RE = /[\^~><=*x]/;

export function validateServerJson(server, { packageVersion } = {}) {
  const errors = [], warnings = [];
  if (!server || typeof server !== "object" || Array.isArray(server))
    return { errors: ["server.json is not an object"], warnings };
  if (server.$schema !== REGISTRY_SCHEMA)
    errors.push(`$schema must be exactly ${REGISTRY_SCHEMA}`);
  if (typeof server.name !== "string" || !NAME_RE.test(server.name) ||
      server.name.length < 3 || server.name.length > 200)
    errors.push("name must be reverse-DNS namespace/name, 3-200 chars");
  if (typeof server.description !== "string" ||
      server.description.length < 1 || server.description.length > 100)
    errors.push("description must be 1-100 chars");
  else if (!/self-host/i.test(server.description))
    warnings.push("description should state self-hosted positioning");
  if (typeof server.version !== "string" || !server.version ||
      server.version.length > 255 || RANGE_RE.test(server.version) ||
      server.version === "latest")
    errors.push("version must be an exact immutable version, no ranges");
  if (packageVersion && server.version !== packageVersion)
    errors.push(`version ${server.version} != package.json ${packageVersion} (publish only what is live)`);
  if (server.title != null &&
      (typeof server.title !== "string" || server.title.length > 100))
    errors.push("title must be <=100 chars");
  const hasPackages = Array.isArray(server.packages) && server.packages.length > 0;
  const hasRemotes = Array.isArray(server.remotes) && server.remotes.length > 0;
  const hasSite = typeof server.websiteUrl === "string" &&
    server.websiteUrl.startsWith("https://");
  if (!hasPackages && !hasRemotes && !hasSite)
    errors.push("need packages[], remotes[], or https websiteUrl (repository alone is rejected)");
  for (const r of server.remotes || []) {
    if (!["streamable-http", "sse"].includes(r?.type))
      errors.push(`remote type invalid: ${r?.type}`);
    if (r?.type === "sse") warnings.push("sse remote is legacy; prefer streamable-http");
    if (!/^https:\/\/[^\s]+$/.test(r?.url || ""))
      errors.push("remote url must be public https");
    for (const h of r?.headers || []) {
      if (!h?.name) errors.push("remote header missing name");
      // A literal credential in the listing is a leak, never a template.
      if (typeof h?.value === "string" && /bearer\s+(?!\{)[A-Za-z0-9._-]{16,}/i.test(h.value))
        errors.push("remote header contains a literal bearer token");
    }
  }
  for (const p of server.packages || []) {
    if (!["npm", "pypi", "oci", "nuget", "mcpb", "cargo"].includes(p?.registryType))
      errors.push(`package registryType not allowlisted: ${p?.registryType}`);
    if (!p?.identifier) errors.push("package identifier missing");
    if (!["stdio", "streamable-http", "sse"].includes(p?.transport?.type))
      errors.push("package transport.type invalid");
    if (p?.registryType === "mcpb" && !/^[a-f0-9]{64}$/.test(p?.fileSha256 || ""))
      errors.push("mcpb package requires fileSha256");
  }
  if (server.repository && (!server.repository.url || !server.repository.source))
    errors.push("repository requires url + source");
  if (JSON.stringify(server).length > 131072)
    errors.push("server.json exceeds 128KiB compact limit");
  return { errors, warnings };
}

export function validateGlamaJson(glama) {
  const errors = [];
  if (glama?.$schema !== "https://glama.ai/mcp/schemas/server.json")
    errors.push("glama.json $schema must be https://glama.ai/mcp/schemas/server.json");
  const m = glama?.maintainers;
  if (!Array.isArray(m) || m.length === 0 ||
      m.some(x => typeof x !== "string" || !x) || new Set(m).size !== m.length)
    errors.push("glama.json maintainers must be non-empty unique GitHub usernames");
  return { errors, warnings: [] };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  let server, glama, pkg;
  try {
    server = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8"));
    glama = JSON.parse(readFileSync(new URL("../glama.json", import.meta.url), "utf8"));
    pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  } catch (e) { console.error(`read error: ${e.message}`); process.exit(2); }
  const a = validateServerJson(server, { packageVersion: pkg.version });
  const b = validateGlamaJson(glama);
  for (const w of [...a.warnings, ...b.warnings]) console.warn(`warn: ${w}`);
  for (const e of [...a.errors, ...b.errors]) console.error(`error: ${e}`);
  if (a.errors.length || b.errors.length) process.exit(1);
  console.log(`server.json + glama.json valid (version ${server.version}); submission remains gated per docs/mcp-registry.md`);
}

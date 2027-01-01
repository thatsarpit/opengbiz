# MCP registry submission prep

Status: **prepared, not submitted.** `server.json` at the repo root is the
draft official-registry entry; `glama.json` is in place and
`npm run validate:registry` checks both offline against registry rules +
package version (v2.23.0). All 39 tools carry title + explicit annotations.
Do not publish until the blockers below clear — including live version ==
`server.json` version (repo is ahead of the deployed Worker).

## Verdict: do not publish the hosted remote yet

1. **Google policy.** Business Profile API policies prohibit allowing
   agencies/end-clients/third parties to use our GBP project for
   automated/programmatic access; automated users must use their own
   project, and a tool provider may not build an API letting customers
   access the GBP API via scripts. A public hosted MCP endpoint on our
   approved project used by strangers' agents sits in that prohibition.
   Compliant positioning: **self-hosting** — each operator deploys their
   own Worker with their own Google Cloud project, approval and quota.
   Listing copy and README must lead with that; the hosted instance is a
   reference/demo deployment only.
2. **Auth off by default.** Registry remotes must be publicly accessible
   and functioning. With OAuth 2.1 AS disabled and bearer-only access
   nobody else can obtain, the listing is a dead end and risks removal
   as non-functioning.
3. **Version skew.** Publish only a version that matches what is live
   (published versions are immutable).

Recommended path: publish once the entry honestly represents a
self-hostable server — ideally with a package entry (OCI image or MCPB)
alongside/instead of the remote, README leading with self-host docs.

## Official registry facts (Jan 2027)

- Metadata-only catalog, preview, free, publish via `mcp-publisher` CLI
  (`init` → `login` → `publish`). No PR/review queue. Listing there does
  not list in Claude/OpenAI directories.
- `server.json`: `name`, `description` ≤100 chars, unique immutable
  `version`, optional `title`/`websiteUrl`/`repository`/`icons`/
  `packages`/`remotes`. Schema:
  `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`
- Remotes: `{type: "streamable-http", url}`; optional `headers[]`
  documenting bearer. **No OAuth field** — auth is discovered at runtime
  via 401 + `WWW-Authenticate` → protected-resource metadata (RFC 9728)
  → authorization server → PKCE/DCR.
- Namespace: DNS auth gives `io.arpitbajpai/opengbiz` (Ed25519 TXT at
  apex `arpitbajpai.io`: `v=MCPv1; k=ed25519; p=<base64>`), matching the
  live subdomain. Fallback `io.github.thatsarpit/opengbiz` via GitHub
  device flow, zero setup. Pick once; the name is the listing identity.
  Private key custody = signing-key custody (vault/KMS).

## Other directories

| Directory | Cost | Notes |
|---|---|---|
| Glama | Free | Syncs official registry hourly; `glama.json` in repo; MIT grades well |
| Claude Connectors Directory | Free, paid Claude plan | Remote HTTPS, OAuth required, every tool needs title + readOnly/destructive hints, privacy/support/icon, reviewer test account |
| OpenAI plugin directory | Free | OAuth on HTTPS, no fixed bearer keys, domain verification, video walkthrough |
| awesome-mcp-servers | Free PR | Line must link Glama listing first |
| mcp.so | $39 instant | Skip; low value vs free channels |
| Smithery | — | Submission channel shut down 31 Oct 2026 |
| PulseMCP | — | Submissions paused; will auto-ingest registry entries |

## Checklist

Blockers first:

- [ ] Self-host positioning in listing + README; hosted = reference only
- [ ] OAuth enabled on listed endpoint, or package/self-host-only listing
- [ ] Live version == `server.json` version
- [ ] Unauthenticated `POST /mcp` → 401 + `WWW-Authenticate` → PRM whose
      resource matches the `/mcp` URL exactly
- [ ] All tools carry title + readOnlyHint/destructiveHint
- [ ] Privacy/terms/support/icon/docs live (already served since v2.18)

Then: decide namespace → DNS TXT if domain namespace → `mcp-publisher
validate` → `login` → `publish` → verify via registry search API →
Glama claim → awesome list PR → Claude/OpenAI directories after OAuth.
Bump `server.json` version on every tool-list change and republish;
keep the file in-repo as source of truth while the registry is preview.

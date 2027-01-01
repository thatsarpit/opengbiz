# Contributing to OpenGBiz

OpenGBiz is MIT-licensed open source. Contributions are welcome — bug reports,
docs fixes, tests, and focused features.

## Ground rules (non-negotiable)

- Never commit secrets, tokens, client data, or real review content. Demo
  data must stay fictional.
- Every Google write stays approval-gated (exact-payload hash, single-use,
  15-minute expiry, separate human-held approval token). Do not add a bypass,
  and do not weaken the separation between the MCP token and the approval
  token.
- No fake, gated, or suppressed reviews — ever. No email/WhatsApp
  report-sending features in core.
- Label data sources honestly; never present aggregator or caller-supplied
  data as Google data. Claims in docs must match the code — if a feature is
  demo-only, stored-only, or not yet verified live, say so.

## Development setup

Prerequisites: Node 18+. Wrangler is not a dependency; use `npx wrangler`.

```sh
git clone https://github.com/thatsarpit/opengbiz.git
cd opengbiz
npm test            # node --test; no network, secrets, or Google account needed
cp wrangler.example.toml wrangler.toml
cp .dev.vars.example .dev.vars   # set local-only random tokens, 16+ chars, different
npx wrangler dev    # local Worker; /demo + /dashboard work without Google
```

- Tests live in `test/` (`node --test`); security regressions are in
  `test/security.test.mjs`. Add or update tests for every behaviour change —
  especially anything touching auth, approvals, connect links, or validation.
- Keep runtime dependencies at zero unless there is a strong reason, discussed
  in an issue first.
- Regenerate the dashboard preview after UI changes:
  `node scripts/preview.mjs` (writes `dashboard-preview.html`, sample data only).
- Schema changes need a new numbered migration in `migrations/`, applied in
  order. Note in the PR whether it is safe to re-run; `ALTER TABLE`
  migrations run exactly once.

## Pull requests

- Small and focused, with tests passing and docs updated in the same PR.
- Explain the user-visible change and, for anything security-sensitive, the
  threat model in a sentence or two.
- UI changes: include a screenshot using demo data only.
- Contributions are accepted under the MIT licence; no CLA or DCO sign-off is
  required. By opening a PR you agree your contribution is MIT-licensed.

## Reporting bugs and security issues

Bugs: use the issue templates, with version/commit, deploy type
(local/demo/Cloudflare), Node/Wrangler versions, and redacted logs — never
secrets or client data. Vulnerabilities: do **not** open a public issue; see
[SECURITY.md](SECURITY.md).

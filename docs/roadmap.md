# Roadmap & feature status

Honest status as of v2.13.0. Done = in code with tests; blocked = Google
API/quota or permission, not effort.

| Area | Status |
|---|---|
| Multi-client onboarding (signed connect links, expected-email binding) | Done |
| Client disconnect/revoke (approval-gated) | Done (v2.9.0) |
| Locations + profile completeness score (honest unknowns) | Done (v2.9.0) |
| Reviews inbox: filter/search/sort, unreplied, rating trend, templates/voice | Done |
| Approval queue: proposals store, approve/reject, audit trail | Done (v2.9.0, migration 0006) |
| Posts create/schedule/list, media | Done (approval-gated writes) |
| Performance/keywords normalised + charts/sparklines | Done |
| Weekly report + PII-stripped snapshots with same-epoch deltas | Done (v2.12.0) |
| Notifications/PubSub event storage + composite dedupe | Done; OIDC verification opt-in (v2.10.0, live delivery unverified); alerts pending |
| Connection epoch: disconnect/reconnect invalidates approvals/proposals/scheduled posts | Done (v2.10.0–v2.12.0) |
| Posts operator view, onboarding binding checklist, weekly report v2 | Done (v2.10.0) |
| MCP Streamable-HTTP conformance (ping/notifications/negotiation) | Done (v2.11.0); GET/SSE stream + verified client matrix pending |
| Per-client scoped MCP tokens, enforced per tool call | Done (v2.12.0, migration 0009) |
| OAuth 2.1 authorization server for MCP (off by default) | Done (v2.12.0, migration 0008); grants are all-tenant — per-client grant scoping planned |
| External cron trigger (no Cloudflare cron slot needed) | Done (v2.13.0) |
| Health/status incl. cron staleness, settings/token status (values never exposed) | Done |
| Command palette, toasts, sortable tables, badges, empty states | Done (v2.9.0) |
| Dashboard screenshot | Done — real demo-UI capture in `assets/` (desktop, sample data labelled) |
| Q&A | Blocked: no Q&A tool/API quota in current Google access — not faked |
| CI workflow on main | Blocked: GitHub App lacks workflows permission; badge removed until it runs |
| Per-approver identity | Planned for operator lane (one human-held bearer today); tenant approvers are identified in audit once tenancy is enabled |
| Multi-tenancy (org/user/role/plan, tenant dashboard/approvals) | Foundation in code, gated OFF, migration draft not applied — see docs/multi-tenancy.md launch gates |
| Billing (Paddle/Razorpay webhooks + entitlements) | Webhook layer in code, gated OFF, no live keys/checkout — see docs/billing.md |
| New-review alerts | Triage v2.34.0 + delivery planner v2.35.0 (dedupe fingerprints, escalation re-alert, digest/cap/seeding) + prefs wiring & gated sender design v2.36.0 (consent, per-location routing, dedupe ledger draft) + recipient verification v2.37.0 (confirmed opt-in, hashed tokens, suppression, merged into draft 0015); sender execution still gated off — no alert sent yet |

Not planned: fake/gated reviews, WhatsApp report sending, per-location
pricing in core.

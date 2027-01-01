# Roadmap & feature status

Honest status as of v2.10.0. Done = in code with tests; blocked = Google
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
| Weekly report (MCP/dashboard text; no email/WhatsApp sender in core) | Done |
| Notifications/PubSub event storage + dedupe | Done; OIDC verification opt-in (v2.10.0, live delivery unverified); alerts pending |
| Connection epoch: disconnect/reconnect invalidates approvals/proposals | Done (v2.10.0, migration 0007) |
| Posts operator view, onboarding binding checklist, weekly report v2 | Done (v2.10.0) |
| Health/status, settings/token status (values never exposed) | Done |
| Command palette, toasts, sortable tables, badges, empty states | Done (v2.9.0) |
| Q&A | Blocked: no Q&A tool/API quota in current Google access — not faked |
| CI workflow on main | Blocked: GitHub App lacks workflows permission; badge removed until it runs |
| Dashboard screenshot PNG | Done — real demo-UI captures in `assets/` (desktop, dark, mobile), sample data labelled |
| Per-client MCP scoping, per-approver identity | Planned (scope library exists, not wired/enforced) |
| Full MCP transport (ping/notifications/SSE) + verified client matrix | Planned |

Not planned: fake/gated reviews, WhatsApp report sending, per-location
pricing in core.

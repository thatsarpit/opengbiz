# Dashboard feature matrix & roadmap

Honest status. **Shipped** = in code with tests. **Local** = works in the
operator's browser only until tenant accounts (Better Auth) ship — labelled
in the UI, never presented as synced. **Planned** = designed, not built.
**Blocked** = Google API/quota, not effort.

Pricing principle (from competitor research, Dec 2026): gate by **scale,
not core value**. Rivals gate AI replies/templates/export behind $95–$599
tiers (NiceJob Pro, Podium Pro, Reviewshake Ultimate/Agency $199);
OpenGBiz includes them at Solo $12 / ₹499. White-label is the agency gate.

| Area | Status | Notes / next |
|---|---|---|
| Reviews inbox: filter/search/sort/star bounds, trend, unreplied | Shipped | Priority sort = low-star unreplied first |
| Reply speed & ageing: median/p90, % in 24h/72h, ageing buckets | Shipped v2.31 | Reply timestamp is Google's last-update time (edited replies measure to latest edit, labelled); unmeasured counted, never instant |
| Bulk select, bulk copy drafts, CSV/JSON export | Shipped v2.17 | CSV formula-injection defended; selected or all loaded |
| Tags / assignee / internal notes / workflow status | Local v2.17 | Per-review, this browser; tenant DB sync planned |
| Reply templates (en/Hinglish/Hindi) + saved voice | Shipped | Deterministic drafts, guardrails, approval-gated |
| Custom templates `{name} {business} {stars}` | Local v2.17 | CRUD + preview logic in `src/dashboard-prefs.mjs` |
| Brand voice: tone, language, brand name, sign-off | Local v2.17 | Server voice via MCP tool remains source for agents |
| Auto-draft rules (stars + keyword → template) | Logic shipped v2.17 | `evaluateDraftRules`; **never auto-posts**, 1–3★ always human |
| Approval queue: proposals, exact payload, epoch invalidation | Shipped | Viewer read-only; approval token decides |
| Bulk approve | Planned | Deliberately absent: exact-payload review per item first; bulk only with per-item diff |
| Posts: create/schedule/list, operator view, media | Shipped (MCP) | Calendar list shipped v2.19; composer/recurring planned |
| Q&A | Blocked | Google discontinued Q&A API 3 Nov 2025; replace with FAQ/services completeness |
| Profile editor: hours/photos/services/categories | Partial | Audit + completeness shipped; editor writes approval-gated via MCP, form UI planned |
| Performance/keywords, weekly report v2, snapshots | Shipped | Copy + JSON export + print/PDF v2.17; scheduled email planned |
| Multi-location switcher, client binding | Shipped | Bulk cross-location actions planned |
| Team roles/permissions | Planned | Better Auth orgs: owner/manager/viewer, location-scoped; seats not hard-gated |
| Notifications: new/low-star/digest prefs + quiet hours | Local prefs, wired to alert queue v2.35 | Sender designed + gated off (consent/routing/dedupe planner, dry-run); email/dashboard/MCP only, **reports never WhatsApp** |
| Integrations: MCP + OAuth + scoped tokens | Shipped | Webhooks/Zapier/Make/Sheets planned (Growth) |
| API keys | Partial | Scoped MCP tokens shipped; self-serve key UI planned |
| Billing / plan usage | Planned | Paddle intl + Razorpay India; usage meters per location |
| Theme dark/light/system, density, accent branding | Shipped v2.17 | Accent = light white-label preview |
| White-label: logo/domain/sender, client portal | Planned | Light (reports/portal) Agency; full custom domain later |
| Audit log (redacted, cursor, filter) | Shipped | Per-approver identity planned |
| Command palette Ctrl-K: sections/clients/actions/export | Shipped | Global review/post search planned |
| Settings export/import preferences | Shipped v2.24 | Versioned portable JSON bundle (prefs, templates, rules, workflow metadata); strict import validation, legacy export recognised, merge mode in core logic; see `docs/research/2027-01-02-portability.md` |
| Review requests: QR/short link/WhatsApp share | Shipped v2.22 | Google-issued link or writereview fallback, en/Hinglish/Hindi same-ask copy + lint, local-only share log; paid SMS pass-through only, not built |
| Competitor snapshot, sentiment/topics | Planned P1 | Growth tier; geo-grid/AI-visibility watch, don't build yet |
| 100+ site monitoring, citation sync, CRM/phones | Skip | Data-partner cost / different product at this price |

## Auto-draft rule format

```json
[{ "min_stars": 1, "max_stars": 3, "template_id": "sorry-fix" },
 { "min_stars": 4, "max_stars": 5, "keyword": "food", "template_id": "food-thanks" }]
```

First match wins. A rule only chooses which draft a human sees; posting
still requires exact-text approval. There is no auto-post setting by design.

## Priority order

1. Tenant accounts + synced tags/notes/templates/settings (Better Auth).
2. ~~Review-request QR/link/WhatsApp share + request log~~ shipped v2.22 (log local-only until tenant accounts).
3. Posts calendar + recurring; profile editor form UI.
4. Scheduled report email + negative-review alerts (sender).
5. Billing entitlements + usage; webhooks/Zapier; light white-label.

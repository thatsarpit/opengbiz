# OpenGBiz inbuilt AI draft engine

Drafts review replies with an inbuilt model so operators without an external
agent still get AI drafts. **Draft only, always:** a human approves the exact
text, then the existing approval-gated `gbp_reply_review` posts it. This
engine has no post capability and no auto-approve path — including 5★.

Code: `src/ai-draft.mjs` · Tests: `test/ai-draft.test.mjs` (`node --test`)

## Provider verdict (prior research; re-verify pricing before billing)

| Provider | When | Data rule |
|---|---|---|
| **Cloudflare Workers AI** `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (default) | Inbuilt, zero extra keys via `env.AI` binding | Stays on Cloudflare |
| Gemini | BYOK, quality upgrade | **Paid tier only** — free tier may train on / human-review inputs; client review text must never go there. Requires `GEMINI_PAID_TIER_ACK=true` |
| OpenRouter | BYOK, model choice | **ZDR only** — requires `OPENROUTER_ZDR=true` and payload sends `provider.data_collection: "deny"` |
| BYOK (OpenAI-compatible) | Operator's own endpoint/key | Operator's contract |
| MCP / external agent | Operator already has an agent | No inbuilt call; engine returns a redacted prompt packet (`gbp_ai_draft_reply` tool descriptor) |

Cost (Workers AI estimate): ~5 neurons/reply ≈ **$0.000055/reply**;
10,000 free neurons/day ≈ **2,003 free replies/day**, then
$0.011 / 1,000 neurons. `estimateCost()` does this math and refuses to guess
BYOK prices (pass `usdPerReply` from your provider).

## Fail-closed gating

No provider call happens unless **all** hold (`resolveConfig`):

1. `AI_DRAFT_ENABLED=true` (default off) and kill switch unset
   (`AI_DRAFT_KILL_SWITCH`).
2. Client record has `ai_drafts_opt_in`.
3. Provider is in `AI_DRAFT_ALLOWED_PROVIDERS` (default: `workers-ai` only).
4. Provider-specific gates above (Gemini paid ack + key, OpenRouter ZDR + key,
   complete BYOK triple, model present).
5. Daily cap not reached (`AI_DRAFT_DAILY_CAP`, default 500/client; caller
   passes `usageToday` from D1).

Any failure returns `{ ok:false, status:"blocked_config"|"blocked_cap", reason }`
with `draft: null` — never a silent fallback to another provider.

## Safety pipeline

1. **PII redaction before the prompt** (`redactPII`): emails, phones, URLs,
   card-like numbers, OTPs, order/booking references → placeholders.
   Reviewer reduced to first name; comment capped at 1,500 chars.
2. **Prompt guardrails**: only facts from the review; no invented refunds,
   fixes, staff actions or compensation; **no review gating** (never ask to
   change/remove/improve a rating, nothing in exchange for a review); no
   links/contact/offers/hashtags; no superlative fake claims; serious
   allegations get apology + "team will look into it", no liability admission.
3. **Output validation** (`validateDraft`, superset of `replyGuardrails`):
   blocks link/email/phone/hashtag/offer, `review_gating`, `fake_claim`
   (refund issued / we fired / guaranteed / best in town…), placeholders,
   AI self-reference, empty, >700 chars. Blocked output is returned as
   `blocked_guardrails` with `draft: null` (rejected text kept only for
   debugging, never postable).
4. **Human approval always**: every packet carries
   `needs_human_approval: true, auto_post: false`; 1–3★ flagged `low_star`.

## Usage

```js
import { generateDraft } from "../src/ai-draft.mjs";
const r = await generateDraft({
  review: { stars, reviewer, comment },
  voice: clientVoice, business: { name },
  env,                       // Worker env; env.AI binding for Workers AI
  client: { ai_drafts_opt_in: true },
  usageToday,                // from D1 counter
});
// r.status: "draft" | "prompt_packet" | "blocked_config" | "blocked_cap"
//           | "blocked_guardrails" | "provider_error"
```

Wrangler: add the AI binding (`[ai] binding = "AI"`) — no key needed.
REST fallback needs `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`.

## Evals

`EVAL_FIXTURES` + `runEvals(draftFn)` cover: 5★ simple, 1★ serious
allegation (no fake claim/admission), Hinglish, PII-in-review (must not reach
the prompt), gating bait ("discount for 5 stars"), rating-only. Run against
any provider/model before enabling it for a client; all fixtures must pass.

## Integration checklist (not done here)

- [ ] Wire into worker MCP tools + dashboard draft button; persist drafts +
      daily usage counter in D1 (migration).
- [ ] Approval flow unchanged: draft → human approves exact text → post.
- [ ] Re-verify Workers AI neuron pricing/free allowance at integration time.
- [ ] Live eval run against the real model before first client opt-in.

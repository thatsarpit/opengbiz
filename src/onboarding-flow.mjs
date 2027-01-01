// Hosted onboarding state machine — pure, no I/O. The funnel is designed
// around one rule: value before payment, payment before publishing.
// A new user connects Google and sees real reply drafts for their own
// reviews before being asked for a card; nothing can publish to Google
// until the plan is active/trialing AND a human approves (approval gate is
// separate and always on).
//
//   started ──account_created──▶ account_created ──google_connected──▶
//   google_connected ──locations_bound──▶ locations_bound
//        │                                   │ plan_selected
//        │                                   ▼
//        │                             plan_selected ──checkout_started──▶
//        │                                   │                        payment_pending
//        │                                   │ trial_started               │ payment_succeeded
//        └──────────── first_drafts_ready ◀──┴──────────────▶ active ◀─────┘
//   any ──blocked──▶ blocked(reason) ──unblocked──▶ (resume state)
//   any ──abandoned──▶ abandoned ──resumed──▶ (resume state)
//
// Every state is resumable: persist {state, resumeState, updatedAt} per
// tenant and deep-link the user back to nextAction().url. Drop-off nudges
// key off state + age, never off guesses.

export const ONBOARDING_STATES = Object.freeze([
  "started", "account_created", "google_connected", "locations_bound",
  "plan_selected", "payment_pending", "active", "first_drafts_ready",
  "blocked", "abandoned",
]);

const TRANSITIONS = Object.freeze({
  started:          { account_created: "account_created" },
  account_created:  { google_connected: "google_connected" },
  google_connected: { locations_bound: "locations_bound", google_disconnected: "account_created" },
  locations_bound:  { plan_selected: "plan_selected", first_drafts_ready: "first_drafts_ready",
                      google_disconnected: "account_created" },
  plan_selected:    { checkout_started: "payment_pending", trial_started: "active",
                      first_drafts_ready: "first_drafts_ready", plan_changed: "plan_selected" },
  payment_pending:  { payment_succeeded: "active", payment_failed: "plan_selected",
                      checkout_abandoned: "plan_selected" },
  active:           { first_drafts_ready: "first_drafts_ready", subscription_lapsed: "plan_selected" },
  first_drafts_ready:{ checkout_started: "payment_pending", trial_started: "active",
                      payment_succeeded: "active" },
  blocked:          {},   // unblocked handled via resumeState
  abandoned:        {},   // resumed handled via resumeState
});

/** transition(state, event, {resumeState}) ->
 *  { ok, state, resumeState, error } — invalid moves never throw, they
 *  return ok:false with the state unchanged (funnel events arrive
 *  duplicated/out-of-order from webhooks and double-clicks). */
export function transition(state, event, { resumeState = null } = {}) {
  if (!ONBOARDING_STATES.includes(state))
    return { ok: false, state, resumeState, error: `unknown state: ${state}` };
  if (event === "blocked" || event === "abandoned") {
    if (state === "blocked" || state === "abandoned")
      return { ok: true, state, resumeState, error: null }; // idempotent
    return { ok: true, state: event, resumeState: state, error: null };
  }
  if ((state === "blocked" && event === "unblocked") ||
      (state === "abandoned" && event === "resumed")) {
    const back = ONBOARDING_STATES.includes(resumeState) &&
      resumeState !== "blocked" && resumeState !== "abandoned"
      ? resumeState : "started";
    return { ok: true, state: back, resumeState: null, error: null };
  }
  const next = TRANSITIONS[state]?.[event];
  if (!next) return { ok: false, state, resumeState, error: `no transition ${state} --${event}` };
  return { ok: true, state: next, resumeState: null, error: null };
}

const ACTIONS = Object.freeze({
  started:           { id: "create_account", label: "Create your account", url: "/start",
                       hint: "Google one-tap or magic link. No card." },
  account_created:   { id: "connect_google", label: "Connect Google Business Profile", url: "/app/connect",
                       hint: "One Allow click. Your profile stays yours; disconnect revokes access." },
  google_connected:  { id: "bind_locations", label: "Choose your locations", url: "/app/locations",
                       hint: "Only locations you pick can be read or changed." },
  locations_bound:   { id: "pick_plan", label: "Pick a plan", url: "/pricing",
                       hint: "Drafts are already being prepared from your reviews." },
  plan_selected:     { id: "checkout", label: "Start trial / checkout", url: "/app/billing",
                       hint: "Preview first: audit + 3 real drafts free. Annual plan, 14-day money-back." },
  payment_pending:   { id: "finish_payment", label: "Finish payment", url: "/app/billing",
                       hint: "Payment is processing or was interrupted — resume safely, no double charge." },
  active:            { id: "approve_drafts", label: "Approve your first drafts", url: "/app",
                       hint: "Nothing posts without your approval." },
  first_drafts_ready:{ id: "approve_drafts", label: "Your drafts are ready", url: "/app",
                       hint: "Approve to publish. Checkout unlocks publishing; preview drafts are free." },
  blocked:           { id: "resolve_blocker", label: "One thing needs attention", url: "/app",
                       hint: "We saved your progress — fix this and continue where you left off." },
  abandoned:         { id: "resume", label: "Pick up where you left off", url: "/app",
                       hint: "Your progress is saved." },
});
export const nextAction = state => ACTIONS[state] || ACTIONS.started;

const PROGRESS = { started: 0, account_created: 25, google_connected: 50,
  locations_bound: 70, plan_selected: 85, payment_pending: 90,
  first_drafts_ready: 95, active: 100, blocked: null, abandoned: null };
export const progressPct = (state, resumeState) =>
  PROGRESS[state] ?? PROGRESS[resumeState] ?? 0;

/** Entitlements: what a tenant may do right now. Publishing additionally
 *  requires the human approval gate — this only answers plan/status. */
export function entitlements({ plan = null, status = "none", locationCount = 0,
                               planLocationLimit = 0 } = {}) {
  // Preview-first, pay-before-service: no open free trial (abuse + quota
  // farming on a $12 product). Trialing kept for a possible Agency A/B test.
  const paying = status === "active" || status === "trialing";
  return {
    canConnectGoogle: true,                       // value before payment
    canSeeDrafts: true, previewDraftLimit: paying ? Infinity : 3,
    canPublish: paying && !!plan,
    canAddLocation: paying && locationCount < planLocationLimit,
    overLocationLimit: !!plan && locationCount > planLocationLimit,
    reason: paying ? null
      : "Connect Google and preview drafts free — publishing unlocks with trial or plan.",
  };
}

/** Drop-off nudge decision: pure, caller sends. Email/dashboard only —
 *  WhatsApp is a lead funnel, never a report/nudge channel by default. */
export function nudgeDue({ state, updatedAt, now = Date.now(), nudgesSent = 0 }) {
  if (["active", "blocked"].includes(state) || nudgesSent >= 3) return null;
  const ageH = (now - updatedAt) / 3600e3;
  const after = { started: 24, account_created: 4, google_connected: 4,
    locations_bound: 24, plan_selected: 24, payment_pending: 1,
    first_drafts_ready: 4, abandoned: 72 }[state];
  if (after === undefined || ageH < after * (nudgesSent + 1)) return null;
  return { channel: "email", action: nextAction(state), state };
}

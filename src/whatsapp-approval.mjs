// WhatsApp approval surface — gated OFF by default, not wired into the
// Worker yet. Pure policy logic only: no network, no sends. WhatsApp is a
// decision transport, never the authority; reports never go on WhatsApp.
// Design: docs/whatsapp-approval.md

export const WA_MESSAGE_TYPES = Object.freeze([
  'approval_digest',
  'approval_instant',
  'approval_confirmation',
  'enrollment_otp',
]);

// Hard deny-list: report payloads can never use the WhatsApp sender.
export function assertWhatsAppMessageType(type) {
  if (!WA_MESSAGE_TYPES.includes(type)) {
    throw new Error(`whatsapp_message_type_forbidden:${type}`);
  }
  return type;
}

export function whatsappConfig(env = {}) {
  const enabled = env.WHATSAPP_ENABLED === 'true';
  const mode = ['dry_run', 'pull_only', 'digest'].includes(env.WHATSAPP_MODE)
    ? env.WHATSAPP_MODE
    : 'dry_run';
  const provider = ['meta', 'ycloud'].includes(env.WHATSAPP_PROVIDER)
    ? env.WHATSAPP_PROVIDER
    : 'meta';
  const dailyCap = Number.parseInt(env.WHATSAPP_DAILY_CAP_PER_APPROVER ?? '3', 10);
  const allowlist = String(env.WHATSAPP_ALLOWLIST_TENANTS ?? '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  const secretsPresent = provider === 'meta'
    ? Boolean(env.META_WA_APP_SECRET && env.META_WA_VERIFY_TOKEN && env.META_WA_ACCESS_TOKEN)
    : Boolean(env.YCLOUD_API_KEY && env.YCLOUD_WEBHOOK_SECRET);
  return Object.freeze({
    enabled,
    mode,
    provider,
    dailyCap: Number.isFinite(dailyCap) && dailyCap > 0 ? dailyCap : 3,
    allowlist,
    secretsPresent,
    // Fail closed: every gate must pass before any send is even attempted.
    canSend: enabled && mode !== 'dry_run' && secretsPresent,
  });
}

const RISK_ORDER = { low: 1, medium: 2, high: 3 };

// Decide whether a proposal may be presented for WhatsApp approval.
// Long payloads get no Approve button (signed PWA link only) so nobody
// approves a truncated summary. High-risk tools require dashboard step-up.
export function whatsappApprovalPolicy({
  config,
  tenantId,
  approver, // { bound, consented, maxRiskTier, revoked }
  toolRisk = 'low',
  renderedPayloadChars = 0,
  sentToday = 0,
  quietHours = false,
  instant = false,
} = {}) {
  const deny = (reason) => ({ allowed: false, reason, approveButton: false });
  if (!config?.enabled) return deny('whatsapp_disabled');
  if (config.allowlist.length && !config.allowlist.includes(tenantId)) {
    return deny('tenant_not_allowlisted');
  }
  if (!approver?.bound || approver.revoked) return deny('approver_not_bound');
  if ((RISK_ORDER[toolRisk] ?? 3) > (RISK_ORDER[approver.maxRiskTier] ?? 0)) {
    return deny('risk_tier_exceeded');
  }
  if (toolRisk === 'high') return deny('high_risk_requires_dashboard');
  if (instant) {
    // Business-initiated: recorded opt-in is a legal gate, not a UI hint.
    if (!approver.consented) return deny('no_opt_in');
    if (config.mode === 'pull_only') return deny('pull_only_mode');
    if (sentToday >= config.dailyCap) return deny('daily_cap_reached');
    if (quietHours) return deny('quiet_hours');
  }
  return {
    allowed: true,
    reason: 'ok',
    approveButton: renderedPayloadChars <= 900,
    pwaLinkOnly: renderedPayloadChars > 900,
  };
}

// Free-text "yes/approve/ok" never executes. Only button replies carrying
// an opaque decision nonce are decisions.
export function parseWhatsAppDecision(message) {
  const buttonId = message?.interactive?.button_reply?.id;
  if (typeof buttonId !== 'string') return null;
  const match = /^ogb:v1:([A-Za-z0-9_-]{16,})$/.exec(buttonId);
  if (!match) return null;
  return { nonce: match[1] };
}

export function isOptOutKeyword(text) {
  if (typeof text !== 'string') return false;
  return ['stop', 'unsubscribe', 'band karo', 'roko']
    .includes(text.trim().toLowerCase());
}

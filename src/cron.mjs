// External cron trigger (docs/cron-scheduler.md): for accounts with no free
// Cloudflare cron slot, an external scheduler POSTs /internal/cron/run-scheduled
// with a dedicated CRON_BEARER_TOKEN. The token can only trigger the same
// housekeeping + due-approved-post publishing as scheduled() — no caller
// parameters are honoured, so a leaked cron token cannot approve or alter
// anything. Fail closed: unset, short (<32) or reused tokens disable it.
export const CRON_PATH = "/internal/cron/run-scheduled";
export const CRON_MIN_TOKEN_LEN = 32;
const OTHER_TOKEN_NAMES = ["MCP_BEARER_TOKEN", "APPROVAL_BEARER_TOKEN",
  "DASHBOARD_BEARER_TOKEN", "OAUTH_OPERATOR_TOKEN", "PUBSUB_SECRET",
  "GOOGLE_CLIENT_SECRET", "TOKEN_ENCRYPTION_KEY"];
export function cronTokenConfigured(env) {
  const t = env?.CRON_BEARER_TOKEN;
  if (!t || String(t).length < CRON_MIN_TOKEN_LEN) return false;
  return !OTHER_TOKEN_NAMES.some(n => env[n] && env[n] === t);
}
// Counts only — never post ids, client ids or error text in the response.
export function cronCounts(schedulerResult) {
  const counts = { checked: schedulerResult?.checked || 0, published: 0, requeued: 0, failed: 0 };
  for (const r of schedulerResult?.results || []) {
    if (r.status === "published") counts.published++;
    else if (r.status === "requeued") counts.requeued++;
    else if (r.status === "failed") counts.failed++;
  }
  return counts;
}
// Last run is read back from the audit trail (tool='cron_run'), so no extra
// table/migration is needed. Fails soft: health must answer even if D1 is down.
export async function lastCronRunAt(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT created_at FROM gbp_audit_log WHERE tool='cron_run' ORDER BY id DESC LIMIT 1").first();
    if (!row?.created_at) return null;
    const iso = String(row.created_at).includes("T") ? String(row.created_at)
      : String(row.created_at).replace(" ", "T") + "Z";
    const t = Date.parse(iso);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  } catch { return null; }
}
export const cronStale = (lastIso, now = Date.now()) =>
  lastIso ? (now - Date.parse(lastIso) > 45 * 60e3) : null; // null = never ran

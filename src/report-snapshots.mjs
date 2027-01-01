// Weekly report snapshots (migration 0010): persisted, PII-stripped summary
// metrics so report v2 can delta against the previous period instead of
// staying "baseline" forever. Written explicitly via gbp_save_report_snapshot
// (never on dashboard GET, never for demo). Previous lookup requires the
// same connection epoch — a reconnect as a different business must not delta.
const iso = ms => new Date(ms).toISOString();
const isMigrationError = e => /no such table|has no column/i.test(String(e?.message || e));
export const snapshotMigrationError = () => Object.assign(
  new Error("apply migrations/0010_epoch_pubsub_snapshots.sql first"), { code: "migration_required" });

export function snapshotFromReport(report, { clientId, accountLocation, location = null,
  days = 7, source = "mcp", connectionEpoch = null, now = Date.now(), sampleCapped = false }) {
  const s = report?.summary || {};
  const completeness = report?.completeness || null;
  return {
    id: crypto.randomUUID(), client_id: clientId, account_location: accountLocation,
    location, period_days: days,
    period_start: iso(now - days * 864e5).slice(0, 10), period_end: iso(now).slice(0, 10),
    captured_at: iso(now), source, connection_epoch: connectionEpoch,
    rating_avg: s.rated > 0 && Number.isFinite(s.averageRating) ? s.averageRating : null,
    total_reviews: s.total ?? null, rated_reviews: s.rated ?? null,
    unreplied: report?.unreplied_aging?.total_unreplied ?? s.unreplied ?? null,
    low_star_unreplied: s.lowStarUnreplied ?? null,
    completeness_score: completeness?.score ?? null,
    completeness_coverage: completeness?.coverage ?? null,
    sample_capped: sampleCapped ? 1 : 0,
    // PII-stripped: aggregate metrics only, no reviewer names/comments.
    metrics_json: JSON.stringify({ summary: s, rating_delta: report?.rating_delta || null,
      post_cadence: report?.post_cadence || null }).slice(0, 16384),
    completeness_json: completeness ? JSON.stringify(completeness).slice(0, 8192) : null,
    report_text: String(report?.text || "").slice(0, 8192) || null,
  };
}

export async function saveSnapshot(env, snap) {
  try {
    await env.DB.prepare(`INSERT INTO gbp_report_snapshots(id,client_id,account_location,location,
      period_days,period_start,period_end,captured_at,source,connection_epoch,rating_avg,
      total_reviews,rated_reviews,unreplied,low_star_unreplied,completeness_score,
      completeness_coverage,sample_capped,metrics_json,completeness_json,report_text)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(client_id,account_location,period_days,period_end,source) DO UPDATE SET
      captured_at=excluded.captured_at,connection_epoch=excluded.connection_epoch,
      rating_avg=excluded.rating_avg,total_reviews=excluded.total_reviews,
      rated_reviews=excluded.rated_reviews,unreplied=excluded.unreplied,
      low_star_unreplied=excluded.low_star_unreplied,
      completeness_score=excluded.completeness_score,
      completeness_coverage=excluded.completeness_coverage,
      sample_capped=excluded.sample_capped,metrics_json=excluded.metrics_json,
      completeness_json=excluded.completeness_json,report_text=excluded.report_text`)
      .bind(snap.id, snap.client_id, snap.account_location, snap.location, snap.period_days,
        snap.period_start, snap.period_end, snap.captured_at, snap.source, snap.connection_epoch,
        snap.rating_avg, snap.total_reviews, snap.rated_reviews, snap.unreplied,
        snap.low_star_unreplied, snap.completeness_score, snap.completeness_coverage,
        snap.sample_capped, snap.metrics_json, snap.completeness_json, snap.report_text).run();
  } catch (e) { if (isMigrationError(e)) throw snapshotMigrationError(); throw e; }
  return snap;
}

// Previous snapshot in [now-(days+14)d, now-days+1d], same epoch. Returns
// {previousSummary, previousCompleteness, snapshot} or nulls pre-migration.
export async function previousSnapshot(env, { clientId, accountLocation, days = 7,
  connectionEpoch = null, now = Date.now() }) {
  let row;
  try {
    row = await env.DB.prepare(`SELECT * FROM gbp_report_snapshots
      WHERE client_id=? AND account_location=? AND captured_at>=? AND captured_at<=?
      ORDER BY captured_at DESC LIMIT 1`)
      .bind(clientId, accountLocation, iso(now - (days + 14) * 864e5),
        iso(now - (days - 1) * 864e5)).first();
  } catch (e) { if (isMigrationError(e)) return null; throw e; }
  if (!row) return null;
  if (connectionEpoch !== null && row.connection_epoch !== null &&
      row.connection_epoch !== connectionEpoch) return null;
  let completeness = null;
  try { completeness = row.completeness_json ? JSON.parse(row.completeness_json) : null; } catch {}
  return { snapshot: { id: row.id, captured_at: row.captured_at, source: row.source },
    previousSummary: row.rating_avg === null ? null
      : { averageRating: row.rating_avg, total: row.total_reviews, rated: row.rated_reviews },
    previousCompleteness: completeness };
}

export async function listSnapshots(env, clientId, limit = 20) {
  try {
    const { results } = await env.DB.prepare(`SELECT id,account_location,period_days,period_end,
      captured_at,source,rating_avg,total_reviews,unreplied,completeness_score,sample_capped
      FROM gbp_report_snapshots WHERE client_id=? ORDER BY captured_at DESC LIMIT ?`)
      .bind(clientId, Math.min(Math.max(limit, 1), 100)).all();
    return results || [];
  } catch (e) { if (isMigrationError(e)) throw snapshotMigrationError(); throw e; }
}

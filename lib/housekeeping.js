/* Daily housekeeping (started from server.js): removes what is no longer needed, so the database stays small and fast
   after years of use. Nothing that people look at is removed.
   - sign-in sessions that have expired (7 days) and two-step login challenges that have expired (5 minutes)
   - notifications older than 180 days (the Inbox shows recent ones; the audit log keeps the history)
   - closed / expired HR review links older than 180 days (their answers stay)
   - then SQLite's own "optimize" (keeps the query planner's statistics fresh) */
const { run } = require('../db/database');

async function housekeeping() {
  const now = Date.now(), done = [];
  const step = async (label, sql, args = []) => { try { const r = await run(sql, args); if (r && r.changes) done.push(`${label} ${r.changes}`); } catch (e) { /* table may not exist yet */ } };
  await step('sessions', 'DELETE FROM sessions WHERE expires_at < ?', [now]);
  await step('2-step challenges', 'DELETE FROM mfa_challenges WHERE expires_at < ?', [now]);
  await step('notifications', "DELETE FROM notifications WHERE created_at < datetime('now', '-180 days')");
  await step('HR links', "DELETE FROM hr_review_links WHERE (closed_at IS NOT NULL OR expires_at < datetime('now')) AND created_at < datetime('now', '-180 days') AND id NOT IN (SELECT link_id FROM hr_review_reports)");
  try { await run('PRAGMA optimize'); } catch { /* Turso / older SQLite */ }
  if (done.length) console.log('[housekeeping] removed:', done.join(', '));
  return done;
}

function startHousekeeping() {
  setTimeout(() => housekeeping().catch(e => console.error('[housekeeping]', e.message)), 60 * 1000).unref();
  setInterval(() => housekeeping().catch(e => console.error('[housekeeping]', e.message)), 24 * 3600 * 1000).unref();
}

module.exports = { housekeeping, startHousekeeping };

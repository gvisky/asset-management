/* KPI Report — management summary of the asset register (public/kpi-report.html).

   GET /api/kpi-report
     → { month, months, rows, models, targets, exemptTypes }
       rows   : one row per month × country × asset type (kpi_report_snapshots), the user's countries only
                { month, country, asset_type, total, active, broken, stock, checked, missing,
                  no_serial, no_code, no_pc_ad, dup_serial }
       models : current register, one row per country × asset type × Brand/Model { country, asset_type, brand_model, n }

   Rules are the same as the KPI page (routes/kpi.js):
     utilisation  = Active ÷ all assets (target 85–90 %)
     data quality = checked assets without missing info ÷ checked assets (target 98 %);
                    missing info = no serial, no asset code, laptop / desktop without PC No (or Active without AD Name),
                    or a serial used twice; exempt types (Screen, IP phone, Camera, …) are not checked.
   The current month's counts are taken live and saved on every view, so the history grows one month at a time. */

const express = require('express');
const router = express.Router();
const { all, get, run } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { countrySql } = require('../lib/scope');
const { MISSING_PC_AD_SQL, NOT_FLAGGED_SQL, NO_FLAG_TYPES } = require('./assets').quality;

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
router.use(requireAuth);
router.use((req, res, next) => (req.user && req.user.asset_access === 0 ? res.status(403).json({ error: 'No access' }) : next()));

const TYPE_SQL = `COALESCE(NULLIF(TRIM(asset_type), ''), 'Type not set')`;
const COUNTRY_SQL = `COALESCE(NULLIF(TRIM(country), ''), 'Unknown')`;

/** Live counts per country × asset type for the user's countries. */
async function liveCounts(req) {
  const cs = countrySql(req, 'country', '');
  const W = cs.clause ? ` AND ${cs.clause}` : '';
  const DUP = `serial_no IN (SELECT serial_no FROM assets WHERE deleted_at IS NULL AND serial_no <> ''${W} GROUP BY serial_no HAVING COUNT(*) > 1)`;
  const status = await all(`SELECT ${COUNTRY_SQL} AS country, ${TYPE_SQL} AS asset_type, COUNT(*) AS total,
        SUM(CASE WHEN status = 'Active' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN status = 'Broken' THEN 1 ELSE 0 END) AS broken,
        SUM(CASE WHEN status = 'Stock'  THEN 1 ELSE 0 END) AS stock
      FROM assets WHERE deleted_at IS NULL${W} GROUP BY 1, 2`, cs.params);
  const quality = await all(`SELECT ${COUNTRY_SQL} AS country, ${TYPE_SQL} AS asset_type, COUNT(*) AS checked,
        SUM(CASE WHEN serial_no IS NULL OR serial_no = '' THEN 1 ELSE 0 END) AS no_serial,
        SUM(CASE WHEN asset_code IS NULL OR asset_code = '' THEN 1 ELSE 0 END) AS no_code,
        SUM(CASE WHEN ${MISSING_PC_AD_SQL} THEN 1 ELSE 0 END) AS no_pc_ad,
        SUM(CASE WHEN ${DUP} THEN 1 ELSE 0 END) AS dup_serial,
        SUM(CASE WHEN serial_no IS NULL OR serial_no = '' OR asset_code IS NULL OR asset_code = ''
                   OR ${MISSING_PC_AD_SQL} OR ${DUP} THEN 1 ELSE 0 END) AS missing
      FROM assets WHERE deleted_at IS NULL${W} AND ${NOT_FLAGGED_SQL} GROUP BY 1, 2`,
    [...cs.params, ...cs.params, ...cs.params, ...NO_FLAG_TYPES]);
  const q = new Map(quality.map((r) => [`${r.country}|${r.asset_type}`, r]));
  const n = (v) => Number(v) || 0;
  return status.map((r) => {
    const x = q.get(`${r.country}|${r.asset_type}`) || {};
    return { country: r.country, asset_type: r.asset_type, total: n(r.total), active: n(r.active), broken: n(r.broken), stock: n(r.stock),
      checked: n(x.checked), missing: n(x.missing), no_serial: n(x.no_serial), no_code: n(x.no_code), no_pc_ad: n(x.no_pc_ad), dup_serial: n(x.dup_serial) };
  });
}

router.get('/', wrap(async (req, res) => {
  const month = new Date().toISOString().slice(0, 7);
  const live = await liveCounts(req);

  // Save this month's counts (replace the month's rows for the countries this user sees) — at most every 15 minutes:
  // the Overview shows these figures too and is opened far more often.
  const countries = [...new Set(live.map((r) => r.country))];
  const fresh = countries.length ? await get(`SELECT MIN(updated_at) AS t FROM kpi_report_snapshots WHERE month = ? AND country IN (${countries.map(() => '?').join(',')})
      AND updated_at > datetime('now', '-15 minutes')`, [month, ...countries]) : null;
  const saved = countries.length ? await get(`SELECT COUNT(DISTINCT country) AS n FROM kpi_report_snapshots WHERE month = ? AND country IN (${countries.map(() => '?').join(',')})
      AND updated_at > datetime('now', '-15 minutes')`, [month, ...countries]) : null;
  if (countries.length && !(fresh && fresh.t && saved && Number(saved.n) === countries.length)) {
    await run(`DELETE FROM kpi_report_snapshots WHERE month = ? AND country IN (${countries.map(() => '?').join(',')})`, [month, ...countries]);
    for (const r of live) {
      await run(`INSERT OR REPLACE INTO kpi_report_snapshots (month, country, asset_type, total, active, broken, stock, checked, missing, no_serial, no_code, no_pc_ad, dup_serial, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
        [month, r.country, r.asset_type, r.total, r.active, r.broken, r.stock, r.checked, r.missing, r.no_serial, r.no_code, r.no_pc_ad, r.dup_serial]);
    }
  }

  // History: the last 12 months for the user's countries (this month = the live counts).
  const cs = countrySql(req, 'country', '');
  const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 11, 1)).toISOString().slice(0, 7);
  const hist = await all(`SELECT month, country, asset_type, total, active, broken, stock, checked, missing, no_serial, no_code, no_pc_ad, dup_serial
      FROM kpi_report_snapshots WHERE month >= ? AND month < ?${cs.clause ? ' AND ' + cs.clause : ''} ORDER BY month`, [since, month, ...cs.params]);
  const rows = [...hist.map((r) => ({ ...r })), ...live.map((r) => ({ month, ...r }))];
  const months = [...new Set(rows.map((r) => r.month))].sort();

  const W = cs.clause ? ` AND ${cs.clause}` : '';
  const models = await all(`SELECT ${COUNTRY_SQL} AS country, ${TYPE_SQL} AS asset_type, TRIM(brand_model) AS brand_model, COUNT(*) AS n
      FROM assets WHERE deleted_at IS NULL AND brand_model IS NOT NULL AND TRIM(brand_model) <> ''${W}
      GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 400`, cs.params);

  res.set('Cache-Control', 'no-store');
  res.json({ month, months, rows, models: models.map((m) => ({ ...m, n: Number(m.n) || 0 })),
    targets: { utilisation: [85, 90], dataQuality: 98 }, exemptTypes: NO_FLAG_TYPES });
}));

module.exports = router;

/* App status vs Active Directory — one rule for Users, Leavers and the reports.
   After an AD list upload (User Inventory → Upload AD list) every person found in the file gets ad_seen_at = that upload
   (app_meta 'ad_last_import'); the countries the file covered are in app_meta 'ad_import_countries'. So for a person of a
   covered country: in the latest AD list ⇔ ad_seen_at >= ad_last_import. The AD export lists the accounts that exist —
   an account deleted in AD is no longer in it.

   adCheck(person, ctx) → { ad: 'in' | 'gone' | 'unknown', seen, level: 'ok' | 'info' | 'warn' | 'bad' | 'none', text, todo }
     ctx = await adContext()  (read once per request). */
const { get } = require('../db/database');

const STEPS = ['to be delete', 'pending delete', 'jira ticket'];
const LABEL = { 'to be delete': 'To be delete', 'pending delete': 'Confirmed Delete', 'jira ticket': 'Deleted Jira ticket', deleted: 'Deleted' };

async function adContext() {
  const last = ((await get("SELECT value FROM app_meta WHERE key = 'ad_last_import'")) || {}).value || null;
  let countries = [];
  try { countries = JSON.parse(((await get("SELECT value FROM app_meta WHERE key = 'ad_import_countries'")) || {}).value || '[]'); } catch { countries = []; }
  return { last, countries: Array.isArray(countries) ? countries : [] };
}

function adCheck(p, ctx) {
  const status = String(p.status || 'Active');
  const seen = p.ad_seen_at ? String(p.ad_seen_at).slice(0, 10) : '';
  if (!ctx || !ctx.last || !ctx.countries.includes(p.country)) {
    return { ad: 'unknown', seen, level: 'none', text: ctx && ctx.last ? `No AD list for ${p.country || 'this country'} yet` : 'No AD list uploaded yet', todo: '' };
  }
  const inAd = !!(p.ad_seen_at && p.ad_seen_at >= ctx.last);
  const ad = inAd ? 'in' : 'gone';
  const left = p.leaving_date && String(p.leaving_date) < new Date().toISOString().slice(0, 10);
  if (Number(p.ad_resource) === 1) return { ad, seen, level: 'none', text: inAd ? 'Shared / resource account in AD' : 'Resource account — not in AD', todo: '' };
  if (status === 'deleted') {
    return inAd ? { ad, seen, level: 'bad', text: 'Deleted in the app — AD account still there', todo: 'Delete / disable the AD account' }
      : { ad, seen, level: 'ok', text: 'Deleted in the app and in AD', todo: '' };
  }
  if (status === 'jira ticket') {
    return inAd ? { ad, seen, level: 'warn', text: 'Jira ticket raised — AD account still there', todo: 'Follow up the Jira ticket' }
      : { ad, seen, level: 'info', text: 'Removed from AD — app not "Deleted" yet', todo: 'Set the status to Deleted' };
  }
  if (STEPS.includes(status)) {
    return inAd ? { ad, seen, level: 'warn', text: `${LABEL[status]} — AD account still there`, todo: 'Raise the Jira ticket to delete the AD account' }
      : { ad, seen, level: 'info', text: 'Already removed from AD — app not "Deleted" yet', todo: 'Set the status to Deleted' };
  }
  // Active
  if (!inAd) return { ad, seen, level: 'bad', text: 'Active in the app — not in AD', todo: 'Left? Set the status, or check the AD account name' };
  if (left) return { ad, seen, level: 'warn', text: 'Last day passed — AD account still there', todo: 'Start the deletion (To be delete)' };
  return { ad, seen, level: 'ok', text: 'Active in the app and in AD', todo: '' };
}

// SQL for the Users filters (table alias p) — the same rules as adCheck.
const COVERED = `((SELECT value FROM app_meta WHERE key = 'ad_last_import') IS NOT NULL
  AND instr(COALESCE((SELECT value FROM app_meta WHERE key = 'ad_import_countries'), ''), '"' || p.country || '"') > 0 AND COALESCE(p.ad_resource, 0) = 0)`;
const IN_AD = `(COALESCE(p.ad_seen_at, '') >= (SELECT value FROM app_meta WHERE key = 'ad_last_import'))`;
const SQL = {
  deletedStillInAd: `(p.status = 'deleted' AND ${COVERED} AND ${IN_AD})`,
  goneNotDeleted: `(p.status IN ('to be delete', 'pending delete', 'jira ticket') AND ${COVERED} AND NOT ${IN_AD})`,
};

module.exports = { adContext, adCheck, SQL, LABEL };

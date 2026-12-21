/* Country scope for the Network map (routes/netmap.js, routes/netmap-workbook.js).
   A network-map site has a free name ("Hayat Factory", "HCM Office" …), no country column. Its country is the country named
   in it (Vietnam / Thailand / Malaysia / China, or a city of one), else Vietnam — where every site is today.
   A user limited to some countries (users.country) may READ and CHANGE only sites of those countries; global users all.
   Writes whose site cannot be worked out are refused for limited users. */
const { get, all } = require('../db/database');
const { scopeList, inScope } = require('./scope');

const RULES = [
  [/thai|bangkok|\bTH\b|samut|chonburi|rayong/i, 'Thailand'],
  [/malay|kuala|\bKL\b|\bMY\b|selangor|johor|penang/i, 'Malaysia'],
  [/china|shanghai|guangzhou|shenzhen|\bCN\b/i, 'China'],
  [/viet|ho chi minh|\bHCM\b|hanoi|binh duong|long an|\bVN\b/i, 'Vietnam'],
];
function siteCountry(site) {
  const s = String(site || '');
  for (const [re, c] of RULES) if (re.test(s)) return c;
  return 'Vietnam';
}
const siteInScope = (req, site) => inScope(req, siteCountry(site));

// The sites a change touches, from the body / query / the record ids in the address.
async function sitesOf(req) {
  const out = new Set(), b = req.body || {}, add = (v) => { if (v != null && v !== '') out.add(String(v)); };
  add(b.site); add(req.query && req.query.site);
  const one = async (sql, id) => { const r = id ? await get(sql, [Number(id)]) : null; if (r) add(r.site); return !!r; };
  const m = req.path.match(/^\/(device|rack|rack-item|drawing)\/(\d+)/);
  if (m) {
    const sql = { device: 'SELECT site FROM net_devices WHERE id = ?', rack: 'SELECT site FROM net_racks WHERE id = ?', drawing: 'SELECT site FROM net_drawings WHERE id = ?',
      'rack-item': 'SELECT r.site FROM net_rack_items i JOIN net_racks r ON r.id = i.rack_id WHERE i.id = ?' }[m[1]];
    await one(sql, m[2]);
  }
  if (b.device_id) await one('SELECT site FROM net_devices WHERE id = ?', b.device_id);
  if (b.rack_id) await one('SELECT site FROM net_racks WHERE id = ?', b.rack_id);
  if (Array.isArray(b.items)) {
    const ids = b.items.map(i => Number(i && i.id)).filter(Boolean).slice(0, 2000);
    if (ids.length) for (const r of await all(`SELECT DISTINCT site FROM net_devices WHERE id IN (${ids.map(() => '?').join(',')})`, ids)) add(r.site);
  }
  return [...out];
}

// Router middleware: global users pass; limited users only for sites of their countries.
async function netScope(req, res, next) {
  try {
    if (!scopeList(req)) return next();
    const sites = await sitesOf(req);
    const read = req.method === 'GET';
    if (!sites.length) return read ? next() : res.status(403).json({ error: 'Only users of the site\'s country can change the network map' });
    if (sites.every(s => siteInScope(req, s))) return next();
    return res.status(403).json({ error: 'Not in your region' });
  } catch (e) { next(e); }
}

module.exports = { siteCountry, siteInScope, netScope };

const { get, run } = require('../db/database');
const { hashToken } = require('../db/auth-utils');
const { mfaRequired } = require('../lib/mfa-policy');

// Parse a cookie header into an object (avoids adding cookie-parser dependency).
function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx > -1) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

// Look up the logged-in user from the session cookie. Returns user or null.
// Looked up once per request (the body parser, the page gate, the Network-team gate and the route all ask).
function getUserFromRequest(req) {
  if (!req._authUser) req._authUser = lookupUser(req);
  return req._authUser;
}
async function lookupUser(req) {
  const cookies = parseCookies(req);
  const token = cookies.sid;
  if (!token) return null;

  const session = await get('SELECT * FROM sessions WHERE token_hash = ?', [hashToken(token)]);
  if (!session) return null;

  if (Number(session.expires_at) < Date.now()) {
    await run('DELETE FROM sessions WHERE token_hash = ?', [session.token_hash]);
    return null;
  }

  const user = await get(
    'SELECT id, username, full_name, role, country, team, asset_access, mfa_enabled FROM users WHERE id = ?', [session.user_id]
  );
  // OT admin (team OT + role admin): everywhere else an OT editor — never an IT admin — plus the OT activity log and
  // restoring / deleting OT devices (checked with user.ot_admin).
  if (user && user.team === 'OT' && user.role === 'admin') { user.role = 'editor'; user.ot_admin = 1; }
  // Network admin (team NET + role admin): a NET editor that also imports / deletes network devices — never an IT admin.
  if (user && user.team === 'NET' && user.role === 'admin') { user.role = 'editor'; user.net_admin = 1; }
  if (!user) return null;
  // Two-step login required but not set up yet: only the login / setup API works (pages send them to
  // /mfa-setup.html — see server.js). Everything else sees "not signed in" until the authenticator is added.
  if (!Number(user.mfa_enabled) && await mfaRequired()) {
    user.mfa_setup_required = true;
    req.mfaSetupPending = true;
    if (!String(req.originalUrl || req.url || '').startsWith('/api/auth/')) return null;
  }
  return user;
}

// Require any authenticated user.
async function requireAuth(req, res, next) {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return notAuth(req, res);
    req.user = user;
    next();
  } catch (e) { next(e); }
}
// 401, or 403 "set up two-step login first" for a signed-in user who still has to add the authenticator.
function notAuth(req, res) {
  if (req.mfaSetupPending) return res.status(403).json({ error: 'Set up two-step login first', mfa_setup: true });
  return res.status(401).json({ error: 'Not authenticated' });
}

// Require one of the given roles (e.g. requireRole('admin','editor')).
function requireRole(...roles) {
  return async (req, res, next) => {
    try {
      const user = await getUserFromRequest(req);
      if (!user) return notAuth(req, res);
      if (!roles.includes(user.role)) {
        return res.status(403).json({ error: 'You do not have permission for this action' });
      }
      req.user = user;
      next();
    } catch (e) { next(e); }
  };
}

// Require a GLOBAL IT admin (team IT + role 'admin' + no country restriction): logins (Users & access), the audit log,
// two-step login policy, permanent delete. Regional admins and admins of other teams (HR, OT, NET) are NOT allowed.
const isGlobalITAdmin = (user) => !!user && user.team === 'IT' && user.role === 'admin' && !String(user.country || '').trim();
function requireGlobalAdmin(req, res, next) {
  return (async () => {
    try {
      const user = await getUserFromRequest(req);
      if (!user) return notAuth(req, res);
      if (!isGlobalITAdmin(user)) {
        return res.status(403).json({ error: 'Global IT administrator only' });
      }
      req.user = user;
      next();
    } catch (e) { next(e); }
  })();
}

// True for an IT-team administrator (team 'IT' + role 'admin') — e.g. Viet.
// These are the only people allowed to unlock protected asset/server fields.
function isITAdmin(user) {
  return !!user && user.team === 'IT' && user.role === 'admin';
}

// Require an IT administrator (team IT + admin role).
function requireITAdmin(req, res, next) {
  return (async () => {
    try {
      const user = await getUserFromRequest(req);
      if (!user) return notAuth(req, res);
      if (!isITAdmin(user)) {
        return res.status(403).json({ error: 'IT administrator only' });
      }
      req.user = user;
      next();
    } catch (e) { next(e); }
  })();
}

module.exports = { notAuth, getUserFromRequest, requireAuth, requireRole, requireGlobalAdmin, requireITAdmin, isITAdmin, isGlobalITAdmin, parseCookies };

const express = require('express');
const router = express.Router();
const { get, run, audit } = require('../db/database');
const totp = require('../lib/totp');
const QRCode = require('qrcode');
const { mfaRequired } = require('../lib/mfa-policy');
const { hashPassword, verifyPassword, newToken, hashToken } = require('../db/auth-utils');
const { requireAuth, getUserFromRequest } = require('../middleware/auth');
const { isOwner } = require('../lib/owner');
const { clientIp } = require('../lib/activity');

// ── Brute-force limits (in memory; one app process) ─────────────────────────────
// Wrong passwords: 20 per network address and 8 per username in 15 minutes, then refused for the rest of the window
// (also stops a flood of password checks from slowing the app). Wrong two-step codes: 10 per login in 15 minutes,
// counted across sign-ins — a new password entry does not give new tries.
const WINDOW_MS = 15 * 60 * 1000;
const LIMITS = { ip: 20, user: 8, mfa: 10 };
const fails = new Map();   // key → [times]
const recent = (k) => (fails.get(k) || []).filter(t => Date.now() - t < WINDOW_MS);
const tooMany = (k, max) => recent(k).length >= max;
const addFail = (k) => { fails.set(k, [...recent(k), Date.now()]); if (fails.size > 20000) for (const [x, v] of fails) if (!v.some(t => Date.now() - t < WINDOW_MS)) fails.delete(x); };
const clearFails = (k) => fails.delete(k);
const LOCKED_MSG = 'Too many wrong tries — wait 15 minutes, or ask an IT admin.';

const SESSION_DAYS = 7;
const DUMMY_HASH = hashPassword(require('crypto').randomBytes(12).toString('hex'));
const isProd = process.env.NODE_ENV === 'production';
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

function setSessionCookie(res, token) {
  const maxAge = SESSION_DAYS * 24 * 60 * 60 * 1000;
  const parts = [
    `sid=${token}`, 'HttpOnly', 'Path=/',
    `Max-Age=${Math.floor(maxAge / 1000)}`, 'SameSite=Lax',
  ];
  if (isProd) parts.push('Secure'); // requires HTTPS in production
  res.setHeader('Set-Cookie', parts.join('; '));
}

// ── POST /api/auth/login ──────────────────────────────────────────────────
router.post('/login', wrap(async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }

  const uname = String(username).trim().slice(0, 60), ipKey = 'ip:' + clientIp(req), userKey = 'user:' + uname.toLowerCase();
  if (tooMany(ipKey, LIMITS.ip) || tooMany(userKey, LIMITS.user)) {
    await audit({ id: null, username: uname }, 'LOGIN_FAILED', null, 'Refused — too many wrong passwords (15-minute lock)');
    return res.status(429).json({ error: LOCKED_MSG });
  }
  // Usernames do not depend on letter case.
  const user = await get('SELECT * FROM users WHERE LOWER(username) = LOWER(?) ORDER BY id LIMIT 1', [uname]);
  // Same work for an unknown name as for a wrong password (the answer time does not tell which names exist).
  const ok = verifyPassword(String(password), user ? user.password_hash : DUMMY_HASH) && !!user;
  if (!ok) {
    addFail(ipKey); addFail(userKey);
    await audit(user ? { id: user.id, username: user.username } : { id: null, username: uname },
      'LOGIN_FAILED', null, user ? 'Wrong password' : 'Unknown username');
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  clearFails(userKey);

  // Two-step login on: no session yet — the browser must send the 6-digit code (or a recovery code).
  if (user.mfa_enabled) {
    const challenge = newToken();
    await run('DELETE FROM mfa_challenges WHERE expires_at < ?', [Date.now()]);
    await run('INSERT INTO mfa_challenges (token_hash, user_id, expires_at, attempts) VALUES (?, ?, ?, 0)',
      [hashToken(challenge), user.id, Date.now() + CHALLENGE_MS]);
    return res.json({ mfa_required: true, challenge });
  }
  await startSession(req, res, user, 'Logged in');
  // Two-step login required for everyone but not set up yet → the browser goes to the setup page.
  res.json({ ...publicUser(user), mfa_setup_required: await mfaRequired() });
}));

const CHALLENGE_MS = 5 * 60 * 1000;   // the code must be entered within 5 minutes
const MAX_TRIES = 5;                  // then the password must be entered again
const ISSUER = 'Hayat Tools';
const publicUser = (u) => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role, team: u.team || null });
const recoveryList = (u) => { try { const a = JSON.parse(u.mfa_recovery || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };

async function startSession(req, res, user, how) {
  const token = newToken();
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [hashToken(token), user.id, expires]);
  setSessionCookie(res, token);
  await audit(user, 'LOGIN', null, `${how} · ${String(req.headers['user-agent'] || '').replace(/\s+/g, ' ').slice(0, 160)}`);
}

// ── POST /api/auth/login/mfa — second step: { challenge, code } ───────────────
// code = 6 digits from the authenticator app, or a one-time recovery code (xxxx-xxxx).
router.post('/login/mfa', wrap(async (req, res) => {
  const { challenge, code } = req.body || {};
  if (!challenge || !code) return res.status(400).json({ error: 'Enter the 6-digit code' });
  const ch = await get('SELECT * FROM mfa_challenges WHERE token_hash = ?', [hashToken(String(challenge))]);
  if (!ch || ch.expires_at < Date.now()) {
    if (ch) await run('DELETE FROM mfa_challenges WHERE token_hash = ?', [ch.token_hash]);
    return res.status(401).json({ error: 'The sign-in expired — enter your password again', restart: true });
  }
  const user = await get('SELECT * FROM users WHERE id = ?', [ch.user_id]);
  if (!user || !user.mfa_enabled) { await run('DELETE FROM mfa_challenges WHERE token_hash = ?', [ch.token_hash]); return res.status(401).json({ error: 'Sign in again', restart: true }); }

  const mfaKey = 'mfa:' + user.id;
  if (tooMany(mfaKey, LIMITS.mfa)) {
    await run('DELETE FROM mfa_challenges WHERE token_hash = ?', [ch.token_hash]);
    return res.status(429).json({ error: LOCKED_MSG, restart: true });
  }
  const raw = String(code).trim();
  let how = null;
  if (/^\d{6}$/.test(raw.replace(/\s+/g, ''))) {
    const st = totp.verify(user.mfa_secret, raw, { afterStep: Number(user.mfa_last_step) || 0 });
    if (st != null) { await run('UPDATE users SET mfa_last_step = ? WHERE id = ?', [st, user.id]); how = 'Logged in with authenticator code'; }
  } else {
    const h = totp.hashRecovery(raw), list = recoveryList(user);
    if (list.includes(h)) {
      await run('UPDATE users SET mfa_recovery = ? WHERE id = ?', [JSON.stringify(list.filter(x => x !== h)), user.id]);
      how = `Logged in with a recovery code (${list.length - 1} left)`;
    }
  }
  if (!how) {
    addFail(mfaKey);
    const tries = Number(ch.attempts) + 1;
    await audit(user, 'LOGIN_FAILED', null, `Wrong two-step code (try ${tries} of ${MAX_TRIES})`);
    if (tries >= MAX_TRIES) {
      await run('DELETE FROM mfa_challenges WHERE token_hash = ?', [ch.token_hash]);
      return res.status(429).json({ error: 'Too many wrong codes — enter your password again', restart: true });
    }
    await run('UPDATE mfa_challenges SET attempts = ? WHERE token_hash = ?', [tries, ch.token_hash]);
    return res.status(401).json({ error: `Wrong code — ${MAX_TRIES - tries} tr${MAX_TRIES - tries === 1 ? 'y' : 'ies'} left` });
  }
  clearFails(mfaKey);
  await run('DELETE FROM mfa_challenges WHERE token_hash = ?', [ch.token_hash]);
  await startSession(req, res, user, how);
  res.json(publicUser(user));
}));

// ── Two-step login settings (each user, for their own account) ─────────────────
// GET  /api/auth/mfa            status
// POST /api/auth/mfa/setup      new secret + QR (not active until confirmed); already on → { password, code } (new phone)
// POST /api/auth/mfa/enable     { code } confirm the app works → on + 10 recovery codes (shown once)
// POST /api/auth/mfa/recovery   { password } new set of recovery codes
// POST /api/auth/mfa/disable    always refused — two-step login cannot be turned off by the user (admin: Reset 2-step)
// Adding a FIRST authenticator: allowed for a fully signed-in session (two-step login optional), but for a session that
// is only half signed in (two-step login required, none set up yet) only inside the window an IT admin opened — so a
// leaked or default password alone cannot register an attacker's phone. The app owner is exempt (cannot be locked out).
const ENROLL_MSG = 'Two-step login set-up is not open for your login. Ask an IT admin to press "Allow 2-step set-up" for you in Users & access, then sign in again within 72 hours.';
function enrollAllowed(u, req) {
  if (!req.mfaSetupPending) return true;
  if (isOwner(u.username)) return true;
  return Number(u.mfa_enroll_until) > Date.now();
}
router.get('/mfa', requireAuth, wrap(async (req, res) => {
  const u = await get('SELECT username, mfa_enabled, mfa_recovery, mfa_enroll_until FROM users WHERE id = ?', [req.user.id]);
  res.json({ enabled: !!(u && u.mfa_enabled), recovery_left: u ? recoveryList(u).length : 0,
    setup_open: !!u && (u.mfa_enabled || enrollAllowed(u, req)), setup_closed_msg: ENROLL_MSG });
}));
router.post('/mfa/setup', requireAuth, wrap(async (req, res) => {
  // Already on → moving to a new phone: prove it is you (password + a current code or a recovery code) first.
  const cur = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (cur && cur.mfa_enabled) {
    const { password, code } = req.body || {};
    if (!verifyPassword(String(password || ''), cur.password_hash)) return res.status(401).json({ error: 'Password is incorrect' });
    const st = totp.verify(cur.mfa_secret, code, { afterStep: Number(cur.mfa_last_step) || 0 });
    const list = recoveryList(cur), h = totp.hashRecovery(String(code || '').trim());
    if (st != null) await run('UPDATE users SET mfa_last_step = ? WHERE id = ?', [st, cur.id]);
    else if (list.includes(h)) await run('UPDATE users SET mfa_recovery = ? WHERE id = ?', [JSON.stringify(list.filter(x => x !== h)), cur.id]);   // used up
    else return res.status(401).json({ error: 'Enter a current 6-digit code from your old phone (or a recovery code)' });
  } else if (!enrollAllowed(cur, req)) {
    return res.status(403).json({ error: ENROLL_MSG, enroll_closed: true });
  }
  const secret = totp.newSecret();
  await run('UPDATE users SET mfa_pending = ? WHERE id = ?', [secret, req.user.id]);
  const url = totp.otpauthUrl(secret, req.user.username, ISSUER);
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 220 });
  res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), otpauth: url, qr });
}));
router.post('/mfa/enable', requireAuth, wrap(async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!u.mfa_pending) return res.status(400).json({ error: 'Start the setup again' });
  if (!u.mfa_enabled && !enrollAllowed(u, req)) return res.status(403).json({ error: ENROLL_MSG, enroll_closed: true });
  const st = totp.verify(u.mfa_pending, (req.body || {}).code);
  if (st == null) return res.status(400).json({ error: 'That code is not right — check the phone\'s time is automatic and try the newest code' });
  const codes = totp.newRecoveryCodes();
  await run('UPDATE users SET mfa_enabled = 1, mfa_enroll_until = 0, mfa_secret = ?, mfa_pending = ?, mfa_last_step = ?, mfa_recovery = ? WHERE id = ?',
    [u.mfa_pending, '', st, JSON.stringify(codes.map(totp.hashRecovery)), u.id]);
  await audit(req.user, 'MFA', null, 'Turned on two-step login (authenticator app)');
  res.json({ enabled: true, recovery_codes: codes });
}));
router.post('/mfa/recovery', requireAuth, wrap(async (req, res) => {
  const u = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!u.mfa_enabled) return res.status(400).json({ error: 'Two-step login is off' });
  if (!verifyPassword(String((req.body || {}).password || ''), u.password_hash)) return res.status(401).json({ error: 'Password is incorrect' });
  const codes = totp.newRecoveryCodes();
  await run('UPDATE users SET mfa_recovery = ? WHERE id = ?', [JSON.stringify(codes.map(totp.hashRecovery)), u.id]);
  await audit(req.user, 'MFA', null, 'Made new recovery codes (old ones no longer work)');
  res.json({ recovery_codes: codes });
}));
// Two-step login is required for every login: nobody turns it off for themselves. A lost phone (and no recovery code)
// → a global admin uses "Reset 2-step" on Users & Audit, and the user sets it up again at the next sign-in.
router.post('/mfa/disable', requireAuth, wrap(async (req, res) => {
  return res.status(403).json({ error: 'Two-step login is required and cannot be turned off. To change phone use "Move to a new phone"; if the phone is lost, ask an IT admin to reset it.' });
}));

// ── POST /api/auth/logout ─────────────────────────────────────────────────
router.post('/logout', wrap(async (req, res) => {
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/(?:^|;\s*)sid=([^;]+)/);
  if (match) {
    const who = await getUserFromRequest(req).catch(() => null);
    if (who) await audit(who, 'LOGOUT', null, 'Logged out');
    await run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(decodeURIComponent(match[1]))]);
  }
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
  res.json({ message: 'Logged out' });
}));

// ── GET /api/auth/me ──────────────────────────────────────────────────────
router.get('/me', requireAuth, (req, res) => {
  res.json(req.user);
});

// ── POST /api/auth/change-password ────────────────────────────────────────
router.post('/change-password', requireAuth, wrap(async (req, res) => {
  const { current_password, new_password } = req.body;
  if (!new_password || new_password.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  const row = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!verifyPassword(current_password, row.password_hash)) {
    await audit(req.user, 'PASSWORD', null, 'Password change refused — current password incorrect');
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  await run('UPDATE users SET password_hash = ?, weak_password = 0 WHERE id = ?', [hashPassword(new_password), req.user.id]);
  // Every OTHER session of this login ends (e.g. a stolen cookie); this browser stays signed in.
  const sid = (String(req.headers.cookie || '').match(/(?:^|;\s*)sid=([^;]+)/) || [])[1];
  await run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, sid ? hashToken(decodeURIComponent(sid)) : '']);
  await audit(req.user, 'PASSWORD', null, 'Changed own password (other sessions signed out)');
  res.json({ message: 'Password updated' });
}));

module.exports = router;

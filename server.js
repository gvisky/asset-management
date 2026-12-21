const express = require('express');
const path = require('path');
const { init } = require('./db/database');
const { getUserFromRequest } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');   // do not advertise the framework

// Browser security headers on every answer:
// - only this site may show its pages in a frame (stops "clickjacking" from another site);
// - files are used as the type they are sent as (no guessing a picture is a script);
// - no plugins (<object>), no changing the page's base address; links to other sites do not carry our full address;
// - HTTPS only for a year once seen over HTTPS (behind the Cloudflare tunnel).
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

// Middleware
// Request bodies: 1 MB normally; up to 75 MB (raw CSV / base64 .xlsx uploads, budget report ~50 MB)
// only for a logged-in user — so nobody can tie up the server with huge bodies before logging in.
const smallJson = express.json({ limit: '1mb' }), bigJson = express.json({ limit: '75mb' });
const smallForm = express.urlencoded({ extended: true, limit: '1mb' }), bigForm = express.urlencoded({ extended: true, limit: '75mb' });
app.use(async (req, res, next) => {
  try {
    const large = Number(req.headers['content-length'] || 0) > 1024 * 1024
      && !req.path.startsWith('/api/auth') && !req.path.startsWith('/api/health/ingest')
      && !!(await getUserFromRequest(req));
    (large ? bigJson : smallJson)(req, res, (err) => (err ? next(err) : (large ? bigForm : smallForm)(req, res, next)));
  } catch (e) { next(e); }
});

// Activity log (Users & Audit): logins, changes, exports and page visits, with the user's IP.
// After the body parsers, so the request context reaches the route handlers.
app.use(require('./lib/activity').activityLog);

// Network team (team NET): only its pages and APIs (lib/net-team.js) — the routes then show it the network devices only.
const NET = require('./lib/net-team');
app.use(async (req, res, next) => {
  try {
    const api = req.path.startsWith('/api');
    if (api ? NET.netApiAllowed(req.path) : NET.netPageAllowed(req.path)) return next();
    const u = await getUserFromRequest(req);
    if (!NET.isNET(u)) return next();
    if (api) return res.status(403).json({ error: 'Network team: network devices and the Network map only' });
    return res.redirect('/home.html');
  } catch (e) { next(e); }
});

// API routes
app.use('/api/auth',      require('./routes/auth'));
app.use('/api/assets',    require('./routes/assets'));
app.use('/api/servers',   require('./routes/servers'));
app.use('/api/virtual-servers', require('./routes/virtual-servers'));
app.use('/api/users',     require('./routes/users'));
app.use('/api/personnel', require('./routes/personnel'));
app.use('/api/maintenance', require('./routes/maintenance'));
app.use('/api/licenses', require('./routes/licenses'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/sap', require('./routes/sap'));
app.use('/api/budget', require('./routes/budget'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/countries', require('./routes/countries'));
app.use('/api/devices', require('./routes/devices'));
app.use('/api/health',  require('./routes/health'));
app.use('/api/custody', require('./routes/custody'));
app.use('/api/stocktake', require('./routes/stocktake'));
app.use('/api/m365', require('./routes/m365'));
app.use('/api/leavers', require('./routes/leavers'));
app.use('/api/kpi', require('./routes/kpi'));
app.use('/api/kpi-report', require('./routes/kpi-report'));
app.use('/api/catalog', require('./routes/catalog'));
app.use('/api/lookup', require('./routes/lookup'));
app.use('/api/lifecycle', require('./routes/lifecycle'));
app.use('/api/netmap/workbook', require('./routes/netmap-workbook'));
app.use('/api/netmap', require('./routes/netmap'));
app.use('/api/ot-reports', require('./routes/ot-reports'));
app.use('/api/ot-activity', require('./routes/ot-activity'));
app.use('/api/inbox', require('./routes/inbox'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/activity', require('./routes/activity'));
app.use('/api/confirm-forms', require('./routes/confirm').forms);
app.use('/api/confirm', require('./routes/confirm').admin);
app.use('/api/my-devices', require('./routes/confirm').pub);   // public: staff confirm their devices with a personal link
app.use('/api/hr-review/public', require('./routes/hr-review').pub);   // public: HR ticks who no longer works here (shared link)
app.use('/api/hr-review', require('./routes/hr-review').admin);       // IT: share links, HR's answers → No Hayat Member
app.use('/api/media', require('./routes/media').admin);   // 🎬 videos (IT)
app.use(require('./routes/media').pub);   // public: /v/<token> watch page, /media/<token>.mp4 / .jpg — no login (the link is the key)

// Public files that must load before login (login page + shared CSS/JS)
const PUBLIC_FILES = ['/login.html', '/css/style.css', '/css/report-fonts.css', '/js/auth.js', '/js/login.js', '/favicon.ico',
  '/img/favicon.png', '/img/hayat-mark.png', '/img/hayat-logo.png',
  '/my-devices.html', '/js/my-devices.js',
  '/hr-review.html', '/js/hr-review.js',   // HR review link (no login; the link's secret is the key)
  '/mfa-setup.html', '/js/mfa-setup.js'];   // two-step login setup (required before any other page)   // "My devices": opened from the personal link, no login

// Which build is running (Render sets RENDER_GIT_COMMIT; the Ubuntu server's deploy/update.sh sets APP_COMMIT) — to check a deploy really went live.
app.get('/api/version', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ commit: (process.env.RENDER_GIT_COMMIT || process.env.APP_COMMIT || '').slice(0, 7) || 'local', started: STARTED });
});
const STARTED = new Date().toISOString();

app.get('/alerts.html', (req, res) => res.redirect(301, '/inbox.html'));   // Needs Attention → Inbox (phase 2)

// Gate the HTML pages: anyone not logged in is redirected to /login.html
app.use(async (req, res, next) => {
  try {
    if (req.path.startsWith('/api')) return next();
    if (PUBLIC_FILES.includes(req.path)) return next();
    if (/^\/fonts\/report\/[\w.-]+\.woff2$/.test(req.path)) return next();   // app fonts (open licence) — the login page uses them too

    const user = await getUserFromRequest(req);
    if (!user) {
      if (req.mfaSetupPending && req.method === 'GET' && req.accepts('html')) return res.redirect('/mfa-setup.html');
      if (req.method === 'GET' && req.accepts('html')) return res.redirect('/login.html');
      return res.status(401).json({ error: 'Not authenticated' });
    }
    next();
  } catch (e) { next(e); }
});

// QR decoder for the phone scanner (iPhone browsers have no built-in BarcodeDetector).
app.get('/vendor/jsQR.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(__dirname, 'node_modules', 'jsqr', 'dist', 'jsQR.js'));
});

// .docx reader for the Network map import (the implementation document is read in the browser).
app.get('/vendor/jszip.min.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(__dirname, 'node_modules', 'jszip', 'dist', 'jszip.min.js'));
});

// .xlsx reader for the Network map "Factory Info" workbook import (read in the browser, not uploaded).
app.get('/vendor/xlsx.full.min.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(__dirname, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js'));
});

// Static files (served after the gate above)
// Pages, scripts and styles change with every deploy: browsers / Cloudflare must check for a newer copy.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, file) => {
    if (/\.(html|js|css|json)$/i.test(file)) {
      // no-store: never keep a copy (browser or CDN) — pages are behind the login and change with every deploy.
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('CDN-Cache-Control', 'no-store');
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    } else if (/\.woff2$/i.test(file)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000');   // fonts never change: keep them 30 days
    }
  },
}));

// Fallback for any other GET → index.html (already gated above)
app.get(/^(?!\/api).*$/, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'The upload is too large (or you are not logged in).' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request data' });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

// Initialise the database (schema + seed), then start listening.
init()
  .then(() => {
    // Once after an update: link the map, racks and Server Inventory together (CCTV switches, records, cameras, uplinks).
    setTimeout(() => require('./routes/netmap').autoLink()
      .then(r => { if (r) console.log('[link-check] done:', r.steps.map(x => `${x.key} ${x.done}/${x.found}`).join(', ')); })
      .catch(e => console.error('[link-check] failed:', e.message)), 3000);
    app.listen(PORT, () => {
      console.log(`\n  Asset Management running at http://localhost:${PORT}\n`);
    });
    require('./lib/housekeeping').startHousekeeping();   // daily: expired sessions, old notifications, optimize
  })
  .catch((err) => {
    console.error('Failed to initialise database:', err);
    process.exit(1);
  });

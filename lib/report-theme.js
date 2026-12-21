/* One look for every report file (PDF, Excel, interactive HTML) — the app's warm design and the Hayat logo.
   Colours follow the KPI Report: ink on white, soft lines, muted greens / ambers / reds instead of bright ones.
   Report builders still name their colours with the old bright hex codes; hex() maps them onto this palette, so a
   new report only has to pick a colour and it comes out in the house style. */
const path = require('path');
const fs = require('fs');
const APP = require('./brand');

const ink = '#1f1e1d', muted = '#73716c', line = '#e6e3da', track = '#f1efe8', panel = '#f6f5f0', paper = '#faf9f5';
const blue = '#2b5fd9', green = '#3d8a4a', amber = '#c99a2e', red = '#c4554d', purple = '#7c5cc4', teal = '#2f8f8a',
  pink = '#c2577f', lime = '#6a8f2e', orange = '#d0742c', slate = '#6b6862', sky = '#3f7f9a', bronze = '#a07a2a', grey = '#b9b5ab';

// Old bright colour (as used in the report builders, without #) → house colour.
const MAP = {
  '1A56DB': blue, '2563EB': blue, '0369A1': sky, '16A34A': green, '65A30D': lime, '0D9488': teal, '0F766E': teal, '0891B2': sky,
  'D97706': amber, 'F59E0B': amber, 'A16207': bronze, 'EA580C': orange, 'DC2626': red, 'BE123C': red, 'DB2777': pink,
  '7C3AED': purple, '9333EA': purple, '475569': slate, '94A3B8': grey, 'CBD5E1': '#d6d3cb',
};
const hex = (c) => { const k = String(c || '').replace('#', '').toUpperCase(); return MAP[k] || ('#' + k); };

const logoPath = path.join(__dirname, '..', 'public', 'img', 'hayat-mark.png');
let logoB64 = '';
try { logoB64 = fs.readFileSync(logoPath).toString('base64'); } catch { /* no logo file */ }

module.exports = {
  ink, muted, line, track, panel, paper, accent: blue,
  palette: [blue, green, amber, red, purple, teal, pink, lime, orange, slate, sky, bronze],
  kpi: { blue, green, amber, red, purple, grey: slate, teal },
  hex, logoPath, logoB64,
  owner: 'Dashboard owner: Vietnam Ecom Team - Hayat',
  app: APP,
};

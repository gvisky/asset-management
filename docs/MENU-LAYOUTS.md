# Menu layouts and brand — Hayat IT Hub

_Added 21 Dec 2026. Branch `feature/menu-layouts`._

The app now has **two menu layouts**. People pick one in the avatar menu, and the
team can keep developing both and decide later which one stays.

| | Layout B — **Side menu** (`float`) | Layout C — **Top bar** (`top`) |
|---|---|---|
| Look | Light menu floating as a rounded white card on a soft green-grey page | Dark ink bar across the top; each area opens a wide panel |
| Colours | Forest green `#1F5F3F` (selected page), ground `#EEF0EA`, sand-yellow logo dot | Ink `#1B1B3A`, coral `#F26B4F` |
| Best for | Daily work, many pages, quick scanning | Full-width tables (Assets, Network map), first-time users (panel shows one line per page) |
| Phones | Slide-in light menu + bottom bar (unchanged behaviour) | Same slide-in light menu + bottom bar |
| Minimize (Ctrl + B) | Yes, as before | Not needed (no sidebar on desktop) |

Default for everyone: **B (`float`)** — `DEFAULT_LAYOUT` in `public/js/shell.js`.

---

## 1. The rule that keeps the layouts independent

> **One menu list, two renderers. Layouts only change how the menu looks — never what it contains, who can open a page, or any data.**

```
public/js/shell.js
 ├─ items(f)          ← THE menu: [group, id, href, label, icon, show(f), also-active paths, 'tab'?]
 │                      (permissions = show(f); the server enforces the same rules in lib/access.js)
 ├─ GROUP / DESC      ← area colour + one-line description per page (shared)
 ├─ buildNav(u)       ← renders items() into the sidebar  (used by B on desktop, both on phones)
 │                      and stores the visible list in menuItems / menuActive
 └─ buildMegabar()    ← renders the SAME menuItems as the top bar + mega panels (C on desktop)

public/css/menu-layouts.css   ← all colours / geometry of both layouts, keyed on html[data-menu]
```

What this means in practice:

- **Adding, renaming, hiding or re-permissioning a page** → edit `items()` once. Both layouts follow.
- **Changing a layout's look** → edit only `menu-layouts.css` (and `buildMegabar()` markup for C). No page script, API or table is touched.
- **The layout choice is stored only in the browser** (`localStorage["hc-menu"]`). It is never sent to the server and never written to the database, so switching cannot change anyone's data, filters or permissions.
- Page scripts must **not** check the layout. If a page ever needs to know, read `ShellMenu.get()` — but prefer CSS.
- The old element ids stay: `.sidebar`, `.nav-link`, `#nav-alerts`, `.topbar`, `#user-chrome`, `.menu-toggle`, `#bb`. Code that looks for them (inbox counter, mobile toggle, topbar overflow) keeps working in both layouts.

## 2. How a person switches

- **Avatar menu → "Menu: top bar" / "Menu: side menu"** (shows the current one as a tag). The page reloads with the new layout.
- **For testing**: add `?menu=top` or `?menu=float` to any URL (also remembered).
- In code: `ShellMenu.get()`, `ShellMenu.set('top' | 'float')`, `ShellMenu.layouts`.

## 3. How to add a page (works for both layouts)

1. Create the page from an existing one (copy `kpi.html`): keep the `<aside class="sidebar">`, `.main-wrap`, `.topbar` skeleton and the stylesheet lines:
   ```html
   <link rel="stylesheet" href="/css/style.css?v=…">
   <link rel="stylesheet" href="/css/menu-layouts.css?v=20261221a">
   <link rel="icon" href="/img/favicon.svg" type="image/svg+xml">
   ```
   and the scripts `shell.js` → `auth.js` → `app.js` … at the end of `<body>`.
2. Add one line to `items(f)` in `shell.js`, e.g.
   `['Insights', 'nav-trends', '/trends.html', 'Trends', 'kpi', f.asset],`
   (add `'tab'` as 8th value if it should only be reached from a family of tabs — see `FAMILIES`).
3. Add a one-line description to `DESC` (`'nav-trends': 'Asset trends per month'`). It shows in the top-bar panel.
4. Mirror the rule on the server (`lib/access.js`) if the page has its own API.
5. Bump `shell.js?v=` in every page when `shell.js` changes (one `sed` line, see §7).

Nothing else is needed: the sidebar and the top-bar panel both pick the page up.

## 4. How to add a third layout later

1. Add its name to `LAYOUTS` in `shell.js`.
2. Write a renderer like `buildMegabar()` that reads `menuItems` / `menuActive` (never `items()` directly, so permissions stay in one place) and call it from `Shell.build`.
3. Put its look in `menu-layouts.css` under `html[data-menu="<name>"]`.
4. Teach `buildLayoutSwitch()` to offer it (today it toggles between two).

## 5. Brand: name, wording, logo

| Item | Value | Where it is set |
|---|---|---|
| Name | **Hayat IT Hub** (was "Hayat Communication Tools" / "Hayat IT") | `BRAND` in `public/js/shell.js` (menu), `lib/brand.js` (reports, Excel, HTML export, video page), `public/login.html`, page `<title>`s |
| Tagline | **Assets · People · Network** | same places |
| Logo mark | An **H** whose crossbar is a hub node, plus one orbit dot — "IT hub connecting assets, people and network" | inline in `shell.js` (`LOGO`, colours from CSS `--logo-bg` / `--logo-dot`), files in `public/img/` |

Logo files (`public/img/`):

- `logo-mark.svg` — forest green (layout B, login page)
- `logo-mark-coral.svg` — coral on ink (layout C)
- `logo-wordmark-forest.svg`, `logo-wordmark-coral.svg` — mark + name + tagline, for slides, email signatures and docs
- `favicon.svg` — browser tab icon (all pages)

To rename the app: change `BRAND` in `shell.js`, `lib/brand.js`, the `<h1>` in `login.html`, and run
`sed -i 's/ — Hayat IT Hub<\/title>/ — New Name<\/title>/' public/*.html`.

**Left unchanged on purpose:** `lib/custody-pdf.js` still writes "Signed electronically in Hayat Communication Tools" on e-signed custody PDFs — signed documents keep the wording they were signed with. Change it only if Legal / HR agree.

## 6. Files in this change

| File | Change |
|---|---|
| `public/js/shell.js` | `BRAND`, `LOGO`, layout state (`getLayout` / `setLayout` / `ShellMenu`), `GROUP` + `DESC`, area colour on group labels, `buildMegabar()` (layout C), `buildLayoutSwitch()` (avatar menu), inbox count on the top bar |
| `public/css/menu-layouts.css` | **new** — both layouts' colours and geometry |
| `public/*.html` (30 shell pages) | link `menu-layouts.css` + `favicon.svg`, `shell.js?v=20261221a`, titles "— Hayat IT Hub" |
| `public/login.html`, `public/mfa-setup.html` | new name, logo, light background |
| `public/img/*.svg` | **new** logo + favicon files |
| `lib/brand.js` | **new** — app name for generated files |
| `lib/report-pdf.js`, `lib/report-html.js`, `lib/report-excel.js`, `routes/media.js` | use `lib/brand.js` |
| `server.js` | favicon + logo readable before sign-in (login page) |
| `docs/MENU-LAYOUTS.md` | this guide |

## 7. Checklist before merging

- [ ] Open Assets, Network map, Budget, KPI Report in **both** layouts (`?menu=float`, `?menu=top`) — page buttons, filters and tables work the same.
- [ ] Phone width (≤ 768 px): hamburger opens the light menu, bottom bar works, top bar is hidden.
- [ ] Ctrl + B minimizes the side menu in B; hover opens it over the page.
- [ ] HR-only, OT and NET accounts: each sees only its own pages in both layouts (same `items()` rules).
- [ ] Inbox count shows on the side menu and inside the Home panel of the top bar.
- [ ] Print a page: no menu, no top bar.
- [ ] Add an entry to `public/data/app-updates.json` (done in this branch).
- [ ] After merge: `./update.sh` on svrweb02, then check https://asset.hayat.io.vn with the `test` account.

Bump script versions after editing `shell.js`:
```bash
sed -i 's#/js/shell.js?v=[0-9a-z]*#/js/shell.js?v=YYYYMMDDx#' public/*.html
```

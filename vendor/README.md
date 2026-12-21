# vendor/

`xlsx-0.20.3.tgz` — SheetJS Community Edition 0.20.3, the official build from
https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz (SheetJS no longer publishes fixed versions on npm;
the npm `xlsx@0.18.5` has known security issues: prototype pollution and ReDoS).

- sha256: `8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8`
- Used by `package.json` as `"xlsx": "file:vendor/xlsx-0.20.3.tgz"`; the Dockerfile copies this folder before `npm install`.
- The browser copy `public/js/vendor/xlsx.full.min.js` is `dist/xlsx.full.min.js` from the same file.

To update: download the new version from cdn.sheetjs.com/xlsx-<version>/xlsx-<version>.tgz, put it here,
change the file name in package.json, run `npm install`, copy `dist/xlsx.full.min.js` to public/js/vendor/,
and bump the `?v=` on the scripts that load it.

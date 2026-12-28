# JC’s Backing Track — PWA package

## Files
- `index.html` — the app
- `manifest.webmanifest` — install metadata and app icons
- `sw.js` — offline app-shell service worker
- `icon-*.png` — home-screen and install icons

## Deploy to GitHub Pages
1. Create or open your GitHub repository.
2. Upload **all files in this folder** to the same published root directory (not just `index.html`).
3. Enable GitHub Pages under **Settings → Pages** and publish from your chosen branch/folder.
4. Open the HTTPS GitHub Pages URL in Safari on iPhone or Chrome on Android.
5. On iPhone: Safari → Share → Add to Home Screen. On Android: browser menu → Install app / Add to Home screen.

## Offline behavior
Open the app once while online so the browser can cache the app shell. The service worker makes the app interface available on later launches without a connection. Cloud sign-in, synchronization, and other server/API operations still require internet. Song data and audio that the app already stores in browser local storage / IndexedDB remain on that device; browser storage can still be cleared by the user or operating system. Use the app’s backup/export feature for a separate backup.

## Updating
When changing the app, increment the cache name in `sw.js` (for example, `jcbt-shell-v2`) so devices fetch the new app shell.

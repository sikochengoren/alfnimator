# Changelog — Alfnimator v2026.12.20

## Rope (Lazy-Brush) Stabilizer & Low-Latency Rendering (2026-12-22)
- **Part A — Input-to-Ink Latency** (`public/js/engine/canvasEngine.js`):
  - Enabled `{ desynchronized: true }` on both screen-facing canvases (`displayCanvas` and `overlayCanvas`), keeping offscreen storage buffers standard.
  - Verified `requestAnimationFrame` render coalescing (`scheduleRender()`) and offscreen onion-skin composite caching (`onionCache`) during active strokes.
- **Part B — Rope Stabilizer Model** (`public/js/engine/canvasEngine.js`, `public/js/engine/brushes.js`, `public/index.html`, `public/js/app.js`, `public/js/i18n.js`):
  - Replaced the single EMA/streamline stabilizer with a Krita/FireAlpaca-style bounded **rope (lazy-brush)** model (`advanceRope` + density-independent per-step `smoothRopePoint`) combined with incremental arc-length spatial resampling (`strokeStepPx`).
  - Replaced the single Stabilizer slider with per-brush **Rope Length** (`Panjang Tali`, `0–24 px`, `0` = raw pointer) and **Smoothing** (`Kehalusan`, `0.1–1.0`) sliders, plus one-time migration from legacy `stabilizer` (`0–90`) saved in `localStorage`.
  - Lowered `perfect-freehand` `streamline` to a fixed `0.2` (leaving `smoothing` unchanged) to eliminate double-smoothing mushiness.
  - Added per-brush **Tapered Ends** (`Ujung Lancip`) ON/OFF toggle across all brushes.

---

## Brush Stabilizer Fix — Spatial Resampling & Calibration (2026-12-22)
- **Fix 1 — Incremental Spatial Resampling** (`public/js/engine/canvasEngine.js`): Kept `e.getCoalescedEvents()` for fast-stroke accuracy, and added O(1)-per-event cumulative distance resampling (`_resampleAccum >= strokeStepPx`) in `pointerdown` / `pointermove` / `pointerup`. Always appends the final raw pointer position on pen lift so live preview and committed stroke use the exact same `strokePoints` array with zero shift.
- **Fix 2 — Streamline Calibration** (`public/js/engine/brushes.js`): Recalibrated `streamline = Math.min(0.98, 0.30 + (opts.stabilizer / 100) * 0.68)` while keeping `smoothing` unchanged.
- **Fix 3 — Per-Brush Smoothing Step** (`public/js/engine/brushes.js`, `public/js/engine/canvasEngine.js`, `public/index.html`, `public/js/app.js`, `public/js/i18n.js`): Added per-brush `strokeStepPx` defaults (`pen: 4, pencil: 3, hardEdge: 3, crayon: 4, airbrush: 6, blur: 6, eraser: 4`) and a `1–10 px` **Smoothing Step** (`Langkah Penghalusan`) slider directly below Stabilizer in Brush Control.

---

## Crisp Pixel Zoom & Anime Hard-Edge Line Art (2026-12-22)

### Problem 1 — Crisp Pixel Zoom
- Added shared `getCrispContext(canvas, options)` and `resizeCanvas(canvas, w, h, options)` helpers in `public/js/engine/projectModel.js` and routed display, overlay, onion skin, clipping scratch, stroke preview, and thumbnail canvases through them so `imageSmoothingEnabled = false` is re-applied after every canvas resize.
- Added `#displayCanvas { image-rendering: pixelated; }` in `public/css/workspace.css`.
- Added zoom-conditional smoothing (`syncZoomSmoothing()`) in `public/js/engine/canvasEngine.js`:
  - `zoom >= 1.0`: `imageSmoothingEnabled = false`, `image-rendering: pixelated` (crisp hard pixels when zoomed in).
  - `zoom < 1.0`: `imageSmoothingEnabled = true`, `image-rendering: auto` (prevents downscale shimmer and dropped thin lines).

### Problem 2 — Hard-Edge Line Art & Bucket Fill Fringing Fix
- **New Brush: Hard Edge / Tepi Keras** (`public/js/engine/brushes.js`, `public/index.html`, `public/js/i18n.js`):
  - Added `aliasStroke(canvas, threshold, bounds)` restricted to each stroke's tight bounding box on an isolated stroke buffer (`rawStrokeBuffer`) before compositing onto the active layer, preserving earlier antialiased strokes (Airbrush, Crayon, Blur, Pen) untouched.
  - Added **Hard Edge Threshold** slider (`60–200`, default `128`) visible when Hard Edge is selected.
- **Hard Edge Eraser**: Added a **Hard Edge Eraser** toggle (`eraserHardEdge`) in Brush Control when Eraser is selected, running the same isolated binary threshold pass before `destination-out` compositing.
- **Bucket Tool Defaults & Presets**:
  - Updated default `bucketSettings.expand` from `1` to `2` (keeping `tolerance: 32`).
  - Added one-click **Anime** (`tolerance: 0, expand: 0`) and **Smooth / Halus** (`tolerance: 32, expand: 2`) preset buttons next to the bucket sliders.
- **Same-Layer Fill Hint**: Added a one-time dismissible PaperStyle hint banner (`localStorage`-persisted) when bucket-filling onto a layer that already contains line art, without altering where the fill lands.

---

## Electron Standalone Windows Desktop App (Bun → Node.js Port)

### Part A — Backend Ported from Bun to Pure Node.js (`server/index.js`)
- Replaced all Bun-only APIs (`Bun.serve`, `Bun.file`, `Bun.write`, `Bun.gzipSync`, `Bun.gunzipSync`) with standard Node.js built-ins (`node:http`, `node:fs`, `node:fs/promises`, `node:zlib`, `node:crypto`).
- **A1 / A2**: Server binds strictly to `127.0.0.1` on port `0` (OS-assigned free port) and never listens on `0.0.0.0` or LAN interfaces.
- **A3**: Reimplemented HTTP `Range` (`206 Partial Content`) media streaming in `serveMediaFile` using `fs.createReadStream(filePath, { start, end })` for smooth HTML5 video/audio seeking.
- **A4**: Preserved byte-for-byte compatible `.alf` format (`ALF1` magic + 12B IV + 16B authTag + gzipped AES-256-GCM payload), with comment above `ALF_KEY` clarifying obfuscation vs. cryptographic security.

### Part B — Electron Shell & Windows Identity (`main.js`, `preload.js`, `build/`)
- Created multi-size Windows icons (`build/icon.ico` and `build/alf-icon.ico` with 16/32/48/64/256 px entries).
- Configured `BrowserWindow` (`1440×900`, min `1024×640`, `show: false` until `ready-to-show`, then maximized with no white flash), `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, hidden menu bar (`Menu.setApplicationMenu(null)`), `F11` fullscreen, and dev-only `Ctrl+Shift+I`.
- Set Windows AppUserModelId (`com.alfajri.alfnimator`) and single-instance lock (`app.requestSingleInstanceLock`).
- Dynamic window title (`<project name> — Alfnimator`) synced from renderer via `contextBridge`.
- Packaged asset resolution handles both dev (`__dirname`) and packaged ASAR (`process.resourcesPath/app.asar`).

### Part C — Native OS Dialogs & Removed Filesystem Endpoints
- **C1**: Deleted `/api/fs/dirs` and `/api/fs/mkdir`.
- **C2 / C3**: Exposed native OS dialogs via `window.alfnimator` (`preload.js`):
  - Folder picker (`dialog.showOpenDialog` with `openDirectory` & `createDirectory`)
  - Open `.alf` picker (`dialog.showOpenDialog` with `.alf` filter)
  - Export MP4 / Share `.alf` save dialog (`dialog.showSaveDialog`)
  - Unsaved-changes confirmation on window close (`dialog.showMessageBox`)
- **C4**: `/api/config/projects-dir` validates that the target path exists and is a directory.

### Part D & E — `.alf` File Association & Windows Targets (`package.json`)
- Registered `.alf` file association (`Alfnimator Project`, `build/alf-icon.ico`) in `electron-builder`, handled both startup `process.argv` and `'second-instance'` launches.
- Built both Windows targets via `npm run build:win`:
  - `dist/Alfnimator-Setup-2026.12.20.exe` (90.66 MB — NSIS installer with `.alf` association, Start menu & desktop shortcuts, uninstaller)
  - `dist/Alfnimator-2026.12.20-portable.exe` (81.59 MB — single-file portable executable)
- Verified PE metadata (`ProductName: Alfnimator`, `ProductVersion: 2026.12.20.0`, `LegalCopyright: Copyright (c) 2026 Muhammad Alfajri Arraihan`) and `app.asar` completeness (0 missing assets).

### Part F — Canvas & Save Performance Fixes Retained
- **F1**: Cached offscreen onion skin composite (`this.onionCache`) in `public/js/engine/canvasEngine.js` (drops onion-skin-ON overhead from `2.7–4.4 ms` to `~0.1–0.2 ms` blit).
- **F2**: `requestAnimationFrame` render scheduling (`scheduleRender()`) capping composites to display refresh rate.
- **F3**: Coalesced pointer events (`getCoalescedEvents()`, `0.3 px` threshold) + `{ desynchronized: true }` low-latency display context.
- **F4**: Per-layer `dirty` flag + `_cachedDataUrl` in `public/js/engine/projectModel.js` avoiding redundant `toDataURL('image/png')` re-encodes on save.
- **F5**: Drift-free `requestAnimationFrame` + accumulator playback timer in `public/js/ui/timeline.js`.

# WarEra Battle Planner

Chrome extension (Manifest V3) that adds a **structured tactical planning overlay** on [WarEra](https://app.warera.io). Plans are geographic objects (arrows, lines, markers, notes) tied to **region topology** from the game’s map data—not freehand drawing. Data is stored locally in `chrome.storage.local`, with JSON export/import and a briefing-style screenshot flow.

## Features

- **Planning mode** with tools: select, attack/support/defense arrows, revolt and generic markers, region-anchored notes  
- **Layers**, visibility/lock, inspector, undo/redo (per active plan session)  
- **Topology** loaded from public `map.getMapData` (regions only; TopoJSON-style decode and point-in-polygon hit testing)  
- **Alignment** with the live map via an injected **page-world bridge** that uses MapLibre/deck.gl `project` / `unproject` when available, with cookie + DOM fallbacks  
- **Persistence**: multiple plans, autosave, optional share-oriented export  
- **Briefing capture**: temporarily hides selected WarEra UI chrome and captures the visible tab via the service worker  

## Architecture

| Piece | Role |
|--------|------|
| **Service worker** (`background.js`) | Handles `chrome.tabs.captureVisibleTab` when the content script requests a PNG. |
| **Content script** (`content.js`) | Runs in the isolated world on `app.warera.io`: mounts the SVG overlay, UI, storage, projection client, and `window` `message` listener for the bridge. |
| **Injected script** (`warera-map-bridge.js`) | Runs in the page **main** world (`web_accessible_resources`). Reads the live map viewport, posts viewport snapshots to the content script, and answers `project` / `unproject` / `projectBatch` requests. |
| **`WarEraMapProjection`** | Chooses render path: bridge batch results → reconstructed viewport math → cookie + `#main-window` fallback. |
| **`PlanStore`** | Single persisted document (schema v1), migrations, undo/redo. |

Execution contexts matter: only the bridge touches `window.maplibregl` / `deck`; the content script must not assume those globals exist.

## Tech stack

- TypeScript, Vite (three library builds: background, content+CSS, inject)  
- `@math.gl/web-mercator` for WebMercatorViewport fallbacks  
- Chrome APIs: `storage`, `activeTab`, `tabs.captureVisibleTab` (in the service worker), host permissions for WarEra app and API origins  

## Permissions

- **`storage`** — local plan data and preferences.  
- **`activeTab`** — allows capturing the active tab when the user runs briefing capture from the overlay (see Chrome docs if capture fails without a recent user gesture).  
- **Host permissions** — `https://app.warera.io/*` and `https://api2.warera.io/*` … `api5.warera.io/*` for map data and the app origin.  

The bridge script is loaded with a normal `<script src="chrome-extension://…">` tag from the content script, not `chrome.scripting`.  

## Development

### Prerequisites

- Node.js 18+ recommended  
- npm  

### Install

```bash
npm install
```

### Build

```bash
npm run build
```

Output goes to **`dist/`**: `manifest.json`, `background.js`, `content.js`, `content.css`, `warera-map-bridge.js`, and `icons/`. The build regenerates minimal placeholder PNGs under `public/icons/`; replace them before a public release.

### Typecheck

```bash
npm run typecheck
```

### Watch (content + background one-shot)

```bash
npm run watch
```

(Re-run full `npm run build` before loading when you change the inject bridge or manifest.)

### Load in Chrome

1. Open `chrome://extensions`  
2. Enable **Developer mode**  
3. **Load unpacked** → select the **`dist`** folder (not the repository root)  

## Repository layout

```
public/          manifest, icons (copied into dist/)
scripts/       write-icons.mjs, copy-public.mjs
src/
  api/         WarEra HTTP helpers
  app/         region index holder
  background/  service worker entry
  capture/     briefing capture + tab capture helper
  config/      constants, debug flags, build version string
  content/     content script bootstrap
  geometry/    topology decode, polygons, hit testing
  import/      plan import
  inject/      page-world map bridge
  input/       default hotkeys
  map/         projection, bridge client, cookie/DOM helpers
  model/       types, viewport payload types
  overlay/     SVG renderer, interactions, pick debug
  storage/     persisted shape, migration
  store/       PlanStore
  styles/      overlay + briefing CSS
  ui/          launcher + panel
vite.*.config.ts
```

## Workflow

1. Build → load `dist` unpacked.  
2. Open `https://app.warera.io` and use the **WBP** control to enter planning mode.  
3. Use **Reload map topology** if the index looks stale after a long session.  

Debug-only logging and visuals are controlled in `src/config/overlayDebug.ts` (all default to `false`). For a one-off topology outline and extra prefetch vertices, set `WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID` to a known `properties.regionId` while `WBP_OVERLAY_DEV_DEBUG` is `true`.

Default hotkeys are defined in `src/input/hotkeys.ts` and merge with stored overrides under `chrome.storage.local` (`wbp:hotkeys`).

## Troubleshooting

| Issue | Things to check |
|--------|------------------|
| Overlay misaligned | Bridge may be unavailable; check cookie freshness and `#main-window`. Enable projection debug flags sparingly. |
| Topology missing / empty | `map.getMapData` request failed (network, API change, or future auth). Console shows `[WBP] map.getMapData HTTP …`. |
| **Briefing screenshot** is null | `captureVisibleTab` often needs the tab to be “active” in the extension sense; try again after interacting with the page or extension UI. Consider whether your release needs the `tabs` permission. |
| Extension context invalidated | Reload the tab after reloading/updating the extension; storage helpers stop writing once context is gone. |

## Release checklist

- Replace placeholder icons in `public/icons/`.  
- Set `version` in `public/manifest.json` and keep `src/config/buildVersion.ts` in sync.  
- Turn off any local edits to `overlayDebug.ts` flags.  
- Run `npm run build` and zip **`dist/`** contents (or ship the folder) for sideloading or store submission.  
- Add a **LICENSE** file before publishing if you want others to reuse the code.  

## GitHub

Initialize git **inside this project directory** (not a parent home folder), then add remote and push:

```bash
git init
git add .
git status   # review
git commit -m "Initial commit: WarEra Battle Planner"
```

Create a new repository on GitHub, add it as `origin`, and `git push -u origin main`.

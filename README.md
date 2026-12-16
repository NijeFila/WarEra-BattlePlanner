# WarEra Battle Planner

[![CI](https://github.com/NijeFila/WarEra-BattlePlanner/actions/workflows/ci.yml/badge.svg)](https://github.com/NijeFila/WarEra-BattlePlanner/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A Chrome extension that lets you draw battle plans directly on the [WarEra](https://app.warera.io) world map.
Arrows, markers and notes snap to the game's regions, follow the map as you pan and zoom, and can be shared
with your team as a short code or saved as a clean briefing screenshot.

![The planner panel next to a plan drawn over Eastern Europe](docs/planner.webp)

## Features

- Attack and support arrows, defense lines, revolt markers, generic markers and free text notes.
- Region snapping: click anywhere inside a region and the object attaches to it. The panel shows region names,
  so a plan reads as "Masovia → Central Ukraine" instead of raw coordinates.
- The map stays usable while you plan. Drag to pan and scroll to zoom with any tool selected; only plain clicks
  place objects.
- Layers with visibility, locking and ordering, plus an object list for finding anything, including hidden objects.
- Undo and redo for every edit (a drag or a typing session counts as one step).
- Several plans side by side, saved in the browser and kept in sync across open WarEra tabs.
- Sharing through compressed share codes or `.wbp.json` files.
- Briefing screenshots that hide the game interface and add a title card with the plan name, time and legend.

![A briefing screenshot with title card and legend](docs/briefing.webp)

## Installation

The extension is not in the Chrome Web Store yet. Install it from a release build:

1. Download `warera-battle-planner-<version>.zip` from the
   [latest release](https://github.com/NijeFila/WarEra-BattlePlanner/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder (the one containing `manifest.json`).
4. Open or reload [app.warera.io](https://app.warera.io).

To build it yourself instead, see [Development](#development). Chrome 120 or newer is required.

## Usage

Open the planner with the **Planner** button in the top-left corner of the game, the Battle Planner button in
the browser toolbar, or <kbd>Shift</kbd>+<kbd>P</kbd>. When it opens for the first time on a page, it downloads
WarEra's public region map, which takes a moment.

Pick a tool and click the map:

| Tool    | Key | How to place                                            |
| ------- | --- | ------------------------------------------------------- |
| Select  | V   | Click an object to edit it; drag its handles to move it |
| Attack  | 1   | Click the attacking region, then the target             |
| Support | 2   | Click the supporting region, then the supported one     |
| Defense | 3   | Click the two regions the line connects                 |
| Revolt  | 4   | Click a region                                          |
| Marker  | 5   | Click a region                                          |
| Note    | 6   | Click anywhere; notes stay exactly where you put them   |

While a tool is active, the region under the cursor is named next to it. Press <kbd>Esc</kbd> to cancel a
half-drawn arrow; press it again to deselect, and once more to return to the select tool.

Selecting an object opens the inspector, where you can add a label (shown on the map), change its color, move
it to another layer, hide or lock it, and edit a note's text.

New objects go to the highlighted layer. With the default layers, each tool picks its matching layer
automatically (attacks go to "Primary Attacks", revolts to "Revolts", and so on). Click a layer name to make it
active, double-click it to rename it.

### Keyboard shortcuts

| Action                  | Shortcut                                                    |
| ----------------------- | ----------------------------------------------------------- |
| Open or close planner   | <kbd>Shift</kbd>+<kbd>P</kbd>                               |
| Hide or show the panel  | <kbd>Shift</kbd>+<kbd>H</kbd>                               |
| Tools                   | <kbd>V</kbd>, <kbd>1</kbd> to <kbd>6</kbd>                  |
| Cancel or deselect      | <kbd>Esc</kbd>                                              |
| Delete selected         | <kbd>Delete</kbd> or <kbd>Backspace</kbd>                   |
| Duplicate selected      | <kbd>Ctrl</kbd>+<kbd>D</kbd>                                |
| Undo / redo             | <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd> |
| Briefing screenshot     | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>               |
| Screenshot from browser | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>                |

On macOS, use <kbd>Cmd</kbd> in place of <kbd>Ctrl</kbd>. Shortcuts other than opening the planner and hiding
the panel only work while the planner is open, so the game keeps its own keys the rest of the time. Browser-level
shortcuts can be changed at `chrome://extensions/shortcuts`.

### Sharing plans

**Copy share code** puts a `WBP2.…` code on the clipboard. Anyone with the extension can paste it into the
import box to get their own copy of the plan. For large plans, **Download file** saves a `.wbp.json` file that
can be opened with **Open file…**. Imported plans are validated and always added as a new plan, so importing
never overwrites your work.

### Briefing screenshots

**Save screenshot** hides the planner controls and the game's interface, captures the tab and downloads a PNG.

Chrome only lets extensions capture a tab after you have used the extension through the browser itself. If the
screenshot fails with a permission message, click the Battle Planner button in the toolbar once (or press
<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>) and try again. The permission lasts until the tab is reloaded.

## Privacy

Plans stay in your browser (`chrome.storage.local`). The extension makes one kind of network request: it
downloads WarEra's public map data from `api2`–`api5.warera.io`, without cookies or account information. There
is no analytics or tracking. See [PRIVACY.md](PRIVACY.md) for details, including what each permission is for.

## How it works

Chrome runs the extension in three separate contexts:

| Context        | Source                            | Responsibility                                                                  |
| -------------- | --------------------------------- | ------------------------------------------------------------------------------- |
| Content script | `src/content/`, most of `src/`    | Planner UI, plan storage, overlay rendering and input handling on app.warera.io |
| Page bridge    | `src/inject/wareraMapBridge.ts`   | Runs in the page's own JavaScript world to read the live map camera             |
| Service worker | `src/background/serviceWorker.ts` | Toolbar button, keyboard command and tab capture                                |

Content scripts cannot see the page's JavaScript objects, so the bridge is injected into the page itself. It
finds the MapLibre map that WarEra renders with react-map-gl (through the React component tree), listens to its
`move` and `resize` events and posts the camera to the content script whenever it changes. The content script
rebuilds the same Web Mercator projection from that camera with `@math.gl/web-mercator`, which matches
MapLibre's `project()` exactly for everything in view. That keeps rendering and click handling synchronous, and
an idle map costs nothing.

Plans reference regions by WarEra's `regionId`. Region shapes and names come from the game's public
`map.getMapData` endpoint (a TopoJSON topology). Objects attach to the point where the game draws each region's
name, which is always inside the region; the polygon centroid is used only as a fallback because it can fall
outside concave regions.

## Development

Requires Node.js 22.12 or newer.

```bash
npm install
npm run build        # builds the extension into dist/
```

Load `dist/` with **Load unpacked** in `chrome://extensions`. After rebuilding, click the reload icon on the
extension card and reload the WarEra tab.

| Script              | What it does                                                 |
| ------------------- | ------------------------------------------------------------ |
| `npm run dev`       | Rebuilds on every change                                     |
| `npm run build`     | Production build into `dist/`                                |
| `npm run package`   | Build and zip into `release/` for distribution               |
| `npm test`          | Unit tests (Vitest)                                          |
| `npm run typecheck` | TypeScript type check                                        |
| `npm run lint`      | ESLint                                                       |
| `npm run format`    | Format with Prettier                                         |
| `npm run check`     | Everything CI runs: typecheck, lint, format check and tests  |
| `npm run icons`     | Regenerate `public/icons/` from `scripts/generate-icons.mjs` |

To see debug logging, run `localStorage.setItem('wbp:debug', '1')` in the DevTools console on app.warera.io
and reload the page.

### Project layout

```
src/
  api/          WarEra map data request
  background/   Service worker
  capture/      Briefing screenshots
  content/      Content script entry point and app controller
  geometry/     TopoJSON decoding, region index, point-in-polygon
  inject/       Page-world map bridge
  input/        Keyboard shortcuts
  map/          Camera messages and projection
  model/        Plan types, validation, import/export
  overlay/      SVG rendering and pointer handling
  store/        Plan store with undo/redo and persistence
  styles/       Overlay, panel and briefing styles
  ui/           Panel and launcher
  manifest.json Extension manifest (the build adds the version from package.json)
public/icons/   Extension icons
scripts/        Build, packaging and icon generation
test/           Unit tests
```

## Troubleshooting

**The planner says it is waiting for the map.** The bridge has not found the map yet. Make sure the world map is
visible, then reload the tab. If WarEra changed how it renders the map, please
[open an issue](https://github.com/NijeFila/WarEra-BattlePlanner/issues).

**Regions fail to load.** The WarEra API did not respond. The planner retries a few times; use **Retry** in the
panel once the game itself loads normally.

**Nothing is saved anymore.** If the extension was reloaded or updated while WarEra was open, the old page can no
longer reach it. Reload the tab.

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)

This is a fan-made tool. It is not affiliated with or endorsed by the developers of WarEra.

# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-16

### Fixed

- Plans were drawn in the wrong place and clicks picked the wrong regions. WarEra now renders its map with
  react-map-gl and no longer sets the `mapViewState` cookie, so the old camera detection fell back to a default
  camera. The bridge now reads the live MapLibre map through the React component tree.
- The map could not be panned or zoomed while a drawing tool was selected. Drags and the mouse wheel now reach the
  map; only plain clicks place objects.
- Undo also reverted tool changes and panel toggles, and every pointer move while dragging a handle created its
  own undo step. History now covers plan edits only, and a drag is a single step.
- <kbd>Shift</kbd>+<kbd>P</kbd> could close the planner but not open it, and hiding the UI with
  <kbd>Shift</kbd>+<kbd>H</kbd> while the planner was closed hid the launcher permanently.
- Briefing screenshots failed unless the toolbar button had been clicked first, without saying so. The toolbar
  button now opens the planner (which also grants the capture permission), <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>
  captures from anywhere, and a failed capture explains what to do. Capture now uses the tab's own window
  instead of the last focused one.
- Locking a layer had no effect. Objects on locked layers can no longer be edited, moved or deleted.
- Arrowheads ignored the arrow's color.
- A malformed import or stored plan could break the overlay. All plans are now validated and repaired when
  loaded, imported or pasted.
- Editing in two WarEra tabs at once silently overwrote one tab's changes. Tabs now pick up each other's saves.
- Deleting a plan happened without confirmation.
- Objects drawn near the antimeridian could appear on the wrong copy of the world, and clicks there found no
  region.

### Added

- Region names throughout the panel, and a label next to the cursor naming the region under it.
- Object list for every plan, including hidden objects.
- Labels on arrows and markers, multi-line notes and a color picker with presets.
- Active layer selection; with the default layers each tool picks its matching layer.
- Notes can be placed anywhere, including over water, and stay exactly where they were put.
- Briefing screenshots include a title card with the plan name, time and a legend.
- Compressed `WBP2` share codes (the older `WBP1` codes still import), plan import from files, and clear error
  messages for invalid input.
- Toolbar button and keyboard command, real extension icons, and a keyboard shortcut reference in the panel.
- Unit tests, ESLint, Prettier, CI and a release workflow that publishes the extension zip.

### Changed

- Objects attach to the point where the game draws a region's name instead of the polygon centroid, which lay
  outside 20 of WarEra's 726 regions.
- The extension does nothing on WarEra pages until the planner is first opened; before, it downloaded the region
  map and redrew the overlay on every animation frame even while closed.
- Redesigned panel with compact layer rows, inline status messages and keyboard hints.
- Debug output is controlled at runtime with `localStorage.setItem('wbp:debug', '1')` instead of build-time flags.
- The extension version is defined once, in `package.json`.

## [0.1.7] - 2026-04-06

First public version.

[0.2.0]: https://github.com/NijeFila/WarEra-BattlePlanner/compare/633d2c7...v0.2.0
[0.1.7]: https://github.com/NijeFila/WarEra-BattlePlanner/tree/633d2c7

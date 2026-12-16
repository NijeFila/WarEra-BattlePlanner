# Contributing

Thanks for helping improve the Battle Planner. This file covers how to set up the project, what a good change
looks like, and how releases are made.

## Setup

You need Node.js 22.12 or newer and a Chromium-based browser.

```bash
git clone https://github.com/NijeFila/WarEra-BattlePlanner.git
cd WarEra-BattlePlanner
npm install
npm run dev
```

`npm run dev` rebuilds `dist/` on every change. Load `dist/` once through **Load unpacked** in
`chrome://extensions`; after each rebuild, press the extension's reload button and reload the WarEra tab.

Enable debug logging with `localStorage.setItem('wbp:debug', '1')` in the DevTools console on app.warera.io.

## Before you open a pull request

Run the same checks as CI:

```bash
npm run check
```

That runs the type checker, ESLint, the Prettier check and the unit tests. `npm run format` fixes formatting.

Also try your change in the game. Unit tests cover the data model, storage, geometry, projection and input
handling, but the integration with WarEra's page can only be checked in a real browser. In the pull request,
describe what you tested there.

## Guidelines

- Keep pull requests focused on one change. Unrelated refactors are easier to review separately.
- Add or update tests for behavior changes. Tests live in `test/` and run in Node, or in jsdom when a file starts
  with `// @vitest-environment jsdom`.
- Anything read from storage, files or share codes goes through `sanitizePlan` (`src/model/sanitize.ts`). Never
  render or persist unvalidated data.
- The page bridge (`src/inject/`) runs inside WarEra's own page. Keep it small, never let it throw into the
  page, and only send plain data across `postMessage`.
- Changing the stored data layout means bumping `STORAGE_SCHEMA_VERSION` in `src/store/planStore.ts` and reading
  the old layout. Changing the export format means bumping `PLAN_EXPORT_VERSION` in `src/model/planIo.ts`.
- Write commit messages in the imperative mood ("Fix arrow alignment after resize"), with a short summary line
  and, when useful, a body explaining why.

## Reporting bugs

Please include your browser version, the extension version (shown at the bottom of the panel), what you did,
what you expected and what happened. A screenshot and any `[WBP]` lines from the DevTools console help a lot.

## Releases

1. Update the version in `package.json` (the manifest takes it from there) and add a section to
   `CHANGELOG.md`.
2. Commit, then tag the commit: `git tag v0.3.0 && git push --tags`.
3. The release workflow checks that the tag matches `package.json`, runs the tests, builds the zip and attaches
   it to a GitHub release.

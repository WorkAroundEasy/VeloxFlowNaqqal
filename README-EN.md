العربية: [README.md](README.md)

# Naqqal (Velox Flow) — v1.3.0

A portable Windows program (a single exe, no installation) for copying and moving files and folders, built with Tauri 2 + Rust.
The UI supports 7 languages (Arabic, English, Français, Español, Deutsch, Русский, 简体中文), with dark and light themes.

**Current version: v1.3.0** — shown in the About window and in the file properties.

**Download:** [latest release](https://github.com/WorkAroundEasy/VeloxFlowNaqqal/releases/latest)

## Running it

1. Download `velox-flow.exe` from the [Releases page](https://github.com/WorkAroundEasy/VeloxFlowNaqqal/releases/latest) (7,713,280 bytes; its SHA-256 is in the release notes).
2. Run it from anywhere (a normal folder or a flash drive) — no installation needed.
3. The only requirement: WebView2 Runtime (already present on up-to-date Windows 10/11; if missing, Microsoft's message includes a download link).
4. First try: "Files" → pick 2–3 files → choose the destination → "Copy" → "Start Transfer".
5. The exe is not code-signed, so Windows may show a SmartScreen warning on first run: click **More info** → **Run anyway**.

## What is in this version

**New since v0.3.1:** free-space check and shortfall window, saved lists (.velox), after-completion actions, transfer report (HTML/CSV/auto-save/retry failed), transfer history, exclude and include filters, CRC32/SHA-256 verification, speed limit, safe flush, the full Settings window (7 languages), compact mode with pin-on-top, system tray, Windows right-click integration and .velox file association, run at startup, and Ctrl+V interception.

### Basics

- Pick files and folders, full folder tree, and an optional flat list.
- Columns: Name / Source Path / Destination / Size / Modified Date; click any header to sort, drag column borders to resize, and reorder by dragging the handle in flat view.
- Three modes: **Copy**, **Move** (instant on the same drive, or copy + verify + delete source across drives), and **Folders Only** (folder structure without files).
- Total progress + per-file progress, live speed and average speed, ETA, elapsed time, pause / resume / cancel.
- Compact mode with always-on-top, returning to the full window at its previous position and size.
- Long paths (over 260 characters), preserving file dates and attributes.
- Empty folders are created at the destination, and each folder row shows the size of its whole subtree.

### Drag and drop and adding items

- Drag files or folders from Windows and drop them inside the program — they are added to the list (add, not replace).
- Dropping during a running transfer puts them in the queue to start after the current operation finishes.
- Every drop shows the destination window: the row's destination (if dropped on a row) / current destination / choose a new destination / cancel.
- Windows Explorer right-click command: "Transfer with Naqqal (Velox Flow)" for files and folders.
- Ctrl+V interception in Windows (Replace Copier) from Settings: starts the transfer automatically in the right mode (copy/move).
- Add files during a transfer, and edit the list, order and destination while paused.

### Destination and space

- Free-space badge at the destination, and manual editing of the destination path (double-click the field).
- Free-space check before starting for each drive; when space is not enough a window shows Required / Available / Shortfall with:
  - "Select what fits the space" (unchecks items that will not fit)
  - "Change destination"
  - "Continue anyway"
  - "Cancel"
- Custom destination for some rows from the right-click menu: "Change destination for selected..." and "Reset to default destination".

### Policies and control

- Conflict policy: Ask (with size and date comparison) / Overwrite / Rename / Skip.
- Conflict window: Overwrite (or **Merge folder** for a folder conflict) / Rename / Skip / Pause to edit / Cancel, with "Apply this decision to the rest".
- Error policy: Ask / Retry (3×) / Move to end / Skip / Abort.
- Error window: Retry / Move to end / Skip / Pause to edit / Abort, with "Apply this decision to the remaining errors".
- Speed limit: Unlimited / 5 / 10 / 25 / 50 / 100 / 250 MB/s.
- Checksum verification: Off / CRC32 / SHA-256.
- Safe flush to disk after every file (for flash drives).

### List, filters and shortcuts

- Instant search, view filter (All / Checked only / Unchecked only), Auto-Follow, tree/flat view toggle.
- Right-click menu: copy source/destination path, change/reset destination, check/uncheck, remove from list, and expand/collapse the tree.
- Exclude and include filters (support `*` and `?`), with quick buttons (node_modules, .git, target, dist, *.tmp, *.log, Thumbs.db, desktop.ini) and an "Apply to list" button.
- Keyboard shortcuts: Ctrl+A, Space, Delete, arrows, Home/End, Shift+arrows, Enter/Esc, Ctrl/Shift+click.

### Saved lists

- Save the current list (checked items + destination + mode + policies) to a `.velox` file.
- Open a saved list: replace or merge with the current list, and choose the saved destination, the current destination, or a new destination.
- Associate `.velox` files with the program from Windows integration.

### Completion, reports and history

- "Transfer complete!" screen: item count, size, average speed, duration, a note for skips/conflicts/errors, an always-show option, and buttons: View Report / OK / Done & clear list / Done & close.
- A soft completion chime (with a Test button).
- "After Complete" action: Nothing / Run a list (.velox) / Open a specific file / Lock screen / Sleep / Shut down (5s).
- Transfer report: Transferred / Errors / Conflicts tabs, search and filter, tree view, retry failed only, open folder, open HTML, export HTML, export CSV.
- HTML report includes a summary, a speed-history chart (0%–100%), and the tables (first 3,000 items in HTML with a notice; CSV has everything).
- Auto-save report: Manual only / On errors or conflicts / Always after every transfer, with a custom report folder (default `AppData\Local\VeloxFlow\Logs`).
- Transfer history: date, mode, destination, size, average speed, status, conflict/error counts; search and filters, reload destination from history, open report, delete a row, clear history.

### Settings and Windows integration

- Interface language (7 languages), theme (dark/light), Speed Pulse bar, completion chime, Done screen, minimize to system tray on close, Ctrl+V interception, safe flush, Run at Startup, Windows right-click + open `.velox` files, report auto-save and report folder.
- System tray: a menu with "Open Naqqal — Velox Flow" and "Quit".
- Run at Startup copies the program to a fixed path in AppData: `%LOCALAPPDATA%\VeloxFlow\VeloxFlow.exe`.

## Source

The complete source for 1.3.0 is in this repository on `main` (from commit `3f1f8f4` onward).
Note: the `v1.3.0` tag itself was created before the source was added, so the source zip offered on that release page is still the 1.0.0 tree. The next release will carry its source at its own tag.

- `src/` — the frontend: plain HTML, CSS and JavaScript, no bundler and no build step.
- `src-tauri/` — the transfer engine in Rust (crate `fast_transfer_v2_lib`) on Tauri 2:
  - `transfer.rs` — the transfer loop, conflict and error policies, parallel copy, post-copy verification.
  - `fs_utils.rs` — free-space checks, long paths, checksums (CRC32/SHA-256), transfer history and reports.
  - `win_integration.rs` — Windows integration: Explorer context menu, run at startup, Ctrl+V interception.
  - `ipc.rs` — single instance and receiving paths from Windows.
  - `models.rs` — the types shared between Rust and the frontend.

## Building from source

The project is Tauri 2 + Rust. Building needs Rust stable, Microsoft C++ Build Tools and WebView2, then:

```
cargo tauri build
```

## Known limitations

- No resume after a cancel or a restart (pause and resume work during a run).
- The exe is not code-signed, so SmartScreen may warn on first run (see step 5 above).
- Requires the WebView2 runtime (present by default on Windows 11 and current Windows 10).
- One instance only: opening the app again forwards the files to the running copy.
- It never asks for administrator rights, so it cannot touch files or folders that need elevation.

## Notes

- Current version v1.3.0 (FileVersion and ProductVersion in the exe). Bumping a version: see `RELEASING.md`.
- Default reports in `%LOCALAPPDATA%\VeloxFlow\Logs`, and transfer history in `history.json`.
- Crashes are recorded in `crash.log`.
- The app is portable, but enabling Windows integration writes per-user keys in `HKCU` (context menu, `.velox` association, run at startup) and data in `%LOCALAPPDATA%\VeloxFlow`. Turning integration off in Settings removes the registry keys it added.
- No telemetry, no auto-update, no network requests from the app itself; the GitHub and Facebook links open in your browser when you click them.

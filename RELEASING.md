# Releasing Velox Flow

Notes for whoever cuts the next build, including future me.

## The version lives in one place

`src-tauri/Cargo.toml` → `[package] version` is the source of truth. It ends up in the exe's FileVersion and ProductVersion, and Tauri refuses to build when the config disagrees with the crate, so two copies have to match it exactly:

| File | Field | Why |
| --- | --- | --- |
| `src-tauri/Cargo.toml` | `[package] version` | the source of truth |
| `src-tauri/tauri.conf.json` | `version` | Tauri checks it against the crate |
| `package.json` | `version` | kept in step for the npm CLI |

Everything else is a copy, and has to be updated in the same commit:

- `src/index.html`, the About window: the line `v1.3.0 • WorkArounD`. It is hardcoded today, so it is the easiest one to forget.
- `README.md` and `README-EN.md`: the version in the title, in the "current version" line, and the byte count in the download step.
- The new release notes.

## Bump checklist

1. Bump the three version fields, the About line and both READMEs.
2. `cd src-tauri && cargo build --release`. Needs Rust 1.85 or newer (edition 2024) and the Microsoft C++ Build Tools. The portable exe lands at `src-tauri/target/release/velox-flow.exe`.
3. `cargo test` (10 unit tests in `fs_utils.rs` and `transfer.rs`).
4. Compute the size and the SHA-256 of that exe and put both in the release notes.
5. Commit, then tag **that commit** (see below).
6. Publish the release with the asset and its `.sha256` file.
7. Start the app once, open the About window, and check the version it shows matches the tag.

## Tag the source, not the README

The `v1.3.0` tag was created on a README-only commit, so the source zip GitHub offers on that release page is still the 1.0.0 tree. Tag the commit that contains the source for the build being shipped. Do not move or delete a published tag; ship the next version instead.

## Asset naming

- Asset: `VeloxFlow-<version>-x64.exe`, for example `VeloxFlow-1.3.1-x64.exe`. The version in the name is what lets someone tell two downloads apart months later.
- Also upload `VeloxFlow-<version>-x64.exe.sha256`, a one-line file with the hash and the file name, and keep the size and hash in the notes as well.
- `.github/workflows/build-windows.yml` builds on a tag push and uploads an artifact. Attach that artifact to the release instead of a hand-built exe, so the published file is the one the repo produced.

## Not done yet

- Both READMEs still say `cargo tauri build`, which needs the Tauri CLI installed. The path that works without npm is step 2 above.
- The workflow does not run `cargo test` and does not create or fill the release.
- `bundle.targets` is `all`, so a plain `cargo tauri build` also tries to produce MSI and NSIS installers. Use `--no-bundle` when only the portable exe is wanted.

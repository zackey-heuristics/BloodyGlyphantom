# BloodyGlyphantom Architecture, Profiling, and CI Engineering Log

## 1. Overview

**BloodyGlyphantom** (`bglyph`) is a bilingual (Japanese and English) native desktop GUI application and CLI tool written in **Blood (`v0.0.30`)** for collaboratively authoring static OpenType fonts (`.ttf` and `.woff2`) that react to specific literal words or phrases inside standard text-shaping engines.

All runtime matching and rendering on the end-user / player side happens purely inside standard OpenType shaping engines (Core Text, HarfBuzz, DirectWrite, browser engines) via OpenType `GSUB` and `glyf` tables, requiring no custom viewer, script, network access, or runtime configuration.

---

## 2. Toolchain and Verified Blood `0.0.30` Capabilities

Surveyed against pinned `blood 0.0.30 (#76630ce8, store vintage #0a10e4f8)` across `macos-arm64`, `linux-x86_64`, and `windows-x86_64`:

- **`std`**:
  - `std.os` / `std.sys`: CLI parsing, atomic file replacement (`Fs.write_atomic`), advisory file locking (`Fs.lock_path`), process execution (`Process.run`), monotonic nanosecond profiling (`std.perf.now_ns()`), and `std.r#test.TempDir`.
  - `std.tasks` & `std.sync`: Structured multi-core OS threads (`PoolTasks`, `scope`, `fork`), linear atomic-refcounted `Shared<Mutex<T>>`, bounded `Channel<T>` / `Sink<T>`, and `std.VecDeque<T>`.
  - `std.hash.blake3`: Used for deterministic content revision identifiers (`rev1_<hex>`) and incremental asset cache invalidation over canonical project configuration and referenced asset bytes.
  - `std.Tape`: Property-based testing and fuzzing (`blood test --fuzz`).
- **First-party Blood packages (`v0.0.30`)**:
  - `brotli` (`0.1.0`, pure Blood): Used by our native Blood W3C WOFF 2.0 encoder and decoder.
  - `image` (`0.1.0`, pure Blood): Used to decode PNG and JPEG assets, composite alpha over white (`image.flatten_rgba`), Lanczos-resize (`image.resize`), and encode preview PNGs (`image.png_encode`).
  - `ui`, `ui.app` (`0.1.0`): GPU-accelerated native desktop windowing (Metal on macOS, Wayland/X11 + `wgpu-native` v29 on Linux, Win32/D3D12/DirectWrite on Windows), IME-safe `TextField`, GPU texture upload (`upload_image` / `replace_image`), thread-safe inbox wakeups (`blood_ui_post_event`), and headless scene stepping (`ui.Scene.step_with`). Native OS file and folder dialogs are implemented directly in our local package FFI (`csrc/bglyph_dialogs_mac.m` AppKit `NSOpenPanel`/`NSSavePanel` on macOS, `csrc/bglyph_platform.c` Win32 `IFileOpenDialog`/`IFileSaveDialog` on Windows, and `zenity` on Linux), avoiding an upstream Blood `0.0.30` external-package inline-assembly rejection when `<shlobj.h>` transitively pulls in Clang's builtin `<intrin.h>` on Windows.
  - `verify` (`0.1.0`, pure Blood): Property-based testing with shrinking (`verify.property`).

---

## 3. Cross-OS Font Shaping, Rasterization, and Verification Backends

Blood owns 100% of the domain model, schema & semantic validation, revision hashing, proposal/diff/conflict engine, trigger ordering, QR encoding, image binarization & contour merging, OpenType TTF/GSUB/WOFF2 compilation, pure-Blood TrueType `glyf` scanline rasterizer, CLI, and GUI. Thin native C bridges (`csrc/bglyph_platform.c`) and optional external verification tools are isolated cleanly per OS:

1. **macOS (`#ifdef __APPLE__` — Core Text & Core Graphics in-process)**:
   - Shapes and rasterizes generated TTF/WOFF2 bytes directly in memory (`CTFontManagerCreateFontDescriptorFromData`) without installing fonts into the OS.
   - Uses a 2-slot thread-local `CTFontDescriptorRef` cache keyed by `(byte_len, FNV-1a_64)` and thread-local RGBA staging (`bglyph_render_prepare_rgba` + `bglyph_render_read_rgba`) so Blood allocates the exact `width * height * 4` slice rather than zero-filling a fixed 16 MiB buffer on every preview render.
2. **Linux (`#elif defined(__linux__)` — FreeType + HarfBuzz in-process, with `hb-shape` + `glyf_raster` fallback)**:
   - When built with `libfreetype-dev` and `libharfbuzz-dev` (`__has_include(<hb.h>) && __has_include(<hb-ft.h>) && __has_include(<ft2build.h>)`), links `libharfbuzz` and `libfreetype` via ELF `.deplibs` (`optional=harfbuzz`, `optional=freetype` in `package.blood`) and performs full in-process OpenType shaping (`liga=1`/`0`) and anti-aliased FreeType bitmap rasterization.
   - On minimal headless Linux hosts without `libharfbuzz-dev`, falls back automatically to `hb-shape` + `src/glyf_raster.blood`.
3. **Windows (`_WIN32` — `hb-shape.exe` + Pure-Blood TrueType `glyf` Rasterizer `src/glyf_raster.blood`)**:
   - Detects OS locale via Win32 `GetUserDefaultLocaleName` (UTF-16 → UTF-8).
   - Resolves `hb-shape.exe` on `PATH` using `;` separator and `.exe`/`.cmd`/`.bat` extensions (`find_executable_on_path`).
   - Parses `hb-shape --no-glyph-names` glyph IDs and advances (`parse_hb_shape_stdout`) and rasterizes TrueType simple and composite quadratic Bézier outlines directly in pure Blood (`src/glyf_raster.blood`, 2×2 supersampled non-zero winding scanline rasterizer), enabling full `64..512 px` QR rendering and `quirc` decoding verification on Windows without Core Text.
   - `bglyph verify --json` explicitly distinguishes `inProcessPreview: true` (`coretext` / `freetype-harfbuzz`) from `inProcessPreview: false` (`hb-shape+glyf-raster`) and enforces non-vacuous `rulesVerifiedCount > 0` and `harfbuzzCheckedCount > 0`.

---

## 4. GUI Responsiveness Overhaul & Profiling Results

### 4.1 Measurement Methodology (`src/ui_bench.blood`)

- **Hardware & Binary:** Apple Silicon Mac (`Darwin arm64`), compiled with `blood build bglyph.ui_bench.main -o build/bglyph-ui-bench` (same optimization flags as release `blood build bglyph.main`).
- **Reproducible Datasets (`generate_benchmark_project`):**
  1. **5 rules (`Archive Seven`)**: `BIZUDGothic-Regular.ttf` (5.0 MB static CJK TTF) + `text`, `url`, `image` (`assets/plan.png`), and `qr` rules.
  2. **100 rules**: Same base font + 100 active mixed `text`, `url`, `image`, and `qr` rules + pending `.proposal.json`.
  3. **1,000 rules**: Same base font + 1,000 active mixed `text`, `url`, `image`, and `qr` rules + pending `.proposal.json`.
- **Timing Separation & Sample Size:**
  - Monotonic clock (`std.perf.now_ns()`). Cold iteration recorded separately; warm statistics (`p50`, `p95`, `max`, count of frames `> 16.7 ms`, `> 50 ms`, `> 100 ms`) computed over **`n = 32` warm iterations** per scenario.
  - Separates **UI Frame Latency** (`Event received → gui_update + non-blocking worker mailbox enqueue + invalidated ui.Scene.step_with(gui_draw)` layout and draw-command encoding) from **Live Preview Completion** (`Last edit → background PoolTasks worker TTF compile + Core Text RGBA rasterize → wakeup → result applied + scene step`).
  - Native onscreen window presentation and Metal texture upload were additionally verified via `./build/BloodyGlyphantom.app/Contents/MacOS/BloodyGlyphantom --smoke-first-frame` (`GUI_SMOKE_OK window=open preview_px=1472x81 ttf_builds=1 woff2_builds=0 renders=1`).

### 4.2 Root Bottlenecks Identified in Baseline (`BEFORE`)

1. **Synchronous WOFF2 Brotli compression on every edit (`~500–1,022 ms` per edit on UI thread):** `refresh_compiled_preview` called `compile_project_fonts`, running full WOFF2 Brotli compression even though live preview only ever uses TTF bytes.
2. **Synchronous disk I/O, base-font re-parsing, and PNG re-decoding on every edit:** `mark_project_edited` ran `validate_project` (re-reading and parsing the 5 MB base font and image assets) and `refresh_compiled_preview` immediately re-read and re-parsed everything a second time on the UI thread, plus `O(N^2)` trigger overlap scanning (`25.52 ms` on 1,000 rules).
3. **1,000-rule frame draw (`9.97 ms` per frame) & `O(N)` undo history cloning:** `draw_rules_column` realized all 1,000 row subtrees every frame, linearly scanned `s.diagnostics` per row (`O(N * D)`), lowercased strings every frame, rendered unbounded diagnostic callouts, and deep-cloned 49 `Project` snapshots on every edit once `undo_stack` hit 50 entries.
4. **Per-render 16.78 MiB RGBA zero-fill:** `render_coretext_rgba` allocated and zeroed a 16 MiB `Vec<u8>` on every preview render before copying out `~0.4 MiB`.

### 4.3 Architectural Fixes Implemented

1. **Zero WOFF2 in Live Preview (`compile_project_ttf_cached`):** Separated `compile_project_ttf` / `compile_project_ttf_cached` from `encode_woff2`. Live preview performs **`0` WOFF2 builds** across all operations; WOFF2 is encoded only during explicit Export / `bglyph build`.
2. **Incremental Content-Digest `CompileCache` & Zero-I/O UI Validation (`validate_project_light`):**
   - Base `.ttf` parsed tables, QR glyph outlines, and binarized PNG/JPEG outlines are cached by BLAKE3 content digest (immediately invalidating if an asset file is replaced in-place at the same path).
   - UI-thread edits run `validate_project_light` against cached `LightBaseSummary` (`cmap` + metrics) with an `O(N * L)` GID-prefix overlap index (`0.03 ms` on 5 rules, `0.31 ms` on 100 rules, `2.93 ms` on 1,000 rules; zero disk I/O).
3. **Persistent Background `PoolTasks` Worker & Single-Slot Coalescing Mailbox:**
   - `run_worker_loop` runs on a background OS thread (`PoolTasks`), holding `in-flight <= 1` and `pending_preview: Option<PreviewJob>` (`pending <= 1`, latest-wins) alongside a separate FIFO `pending_exports` queue (so preview cancellation never cancels explicit exports, and editing during export never mixes generations).
   - Worker completion wakes the native window runloop immediately via thread-safe `blood_ui_post_event(win_h, EV_TICK, ...)` with zero polling timers or artificial delay animations; GPU texture upload (`upload_image` / `replace_image`) executes strictly on the UI thread.
   - `apply_preview_result` checks `(project_epoch, rules_generation, request_id)` and discards stale or out-of-order completions; failed builds immediately clear `cached_ttf_bytes` and release the previous preview texture so stale images are never shown as current.
   - On window close, `runner.close()` dismisses the native window before signaling worker shutdown and joining, eliminating close-time join stalls.
4. **1,000-Rule Virtualized List, `O(1)` Diagnostic Map & `VecDeque` Undo History:**
   - `draw_rules_column` realizes at most `VISIBLE_RULE_ROWS = 20` rows with wheel/trackpad (`v.on_input`) and slider scrolling, `O(1)` `rule_diag_map` lookups, pre-filtered `filtered_rule_indices`, bounded diagnostic callouts, hidden-tab preview suppression in `< 1020 pt` compact mode, and `O(1)` `std.VecDeque` undo history.
5. **Zero-Reflow Instant Controls (`MotionPref.Instant` + `instant_segments`) & Zero-I/O Warm Base-Font Reuse:**
   - `gui_shell` sets `motion: ui.MotionPref.Instant` (eliminating `250 ms` `SNAP` pill slides, `200 ms` `SWIFT` old-field exit ghosts, and `400 ms` `REFLOW` FLIP layout slides) and replaces `ui.kit.segments` with `instant_segments`, which provides immediate hover/pressed contrast states and fires on primary Mouse-Down (`0 ms` press latency) while preserving per-rule draft values across `text ↔ url ↔ image ↔ qr` switches.
   - `CachedBaseFontEntry` caches `raw_bytes`, `ParsedBaseFont`, and `LightBaseSummary` in memory across rule edits within the same `project_epoch` (zero 5 MB disk reads, zero `parse_base_ttf` calls, zero 15,000-entry `cmap` clones per edit) and pre-warms default `assets/plan.png` (`threshold: 144`) and default QR outlines on worker idle.

### 4.4 Measured `BEFORE` vs `AFTER` Latency Comparison (`n = 32` Warm Iterations, Apple Silicon Mac)

#### Summary of Previously Blocking Operations (`UI Frame p50 / p95 / >100ms stalls`)

| Dataset & Operation | BEFORE UI Frame (`p50` / `p95` / `max`) | BEFORE `>100ms` Stalls | AFTER UI Frame (`p50` / `p95` / `max`) | AFTER `>100ms` (`>16.7ms`) Stalls | AFTER Async Preview Ready (`p50` / `p95`) | AFTER WOFF2 Builds |
|---|---:|---:|---:|---:|---:|---:|
| **5 rules** — Cold Open | `2718.13 ms` | 1 | **`4.90 ms`** | **0** (0) | `39.94 ms` | **0** |
| **5 rules** — Rule Text Edit (`4b`) | `518.62` / `726.47` / `813.19 ms` | 32 / 32 | **`0.07` / `0.09` / `0.09 ms`** | **0 / 32** (0) | **`2.14` / `2.88 ms`** | **0** |
| **5 rules** — OutputKind Switch (`4c`) | *(Mouse-Up + 400ms reflow + 3× 5MB I/O)* | — | **`0.09` / `0.12` / `0.26 ms`** | **0 / 32** (0) | **`1.93` / `3.82 ms`** | **0** |
| **5 rules** — Image Threshold Drag (`5a`) | `633.87` / `797.41` / `1073.82 ms` | 32 / 32 | **`0.08` / `0.10` / `0.17 ms`** | **0 / 32** (0) | **`1.42` / `1.70 ms`** | **0** |
| **5 rules** — Undo / Redo / Trial (`6`) | `499.75` / `718.66` / `794.79 ms` | 22 / 32 | **`0.07` / `0.08` / `0.09 ms`** | **0 / 32** (0) | **`1.28` / `1.32 ms`** | **0** |
| **100 rules** — Cold Open | `1979.11 ms` | 1 | **`4.14 ms`** | **0** (0) | `10.44 ms` | **0** |
| **100 rules** — Rule Text Edit (`4b`) | `595.21` / `725.27` / `781.37 ms` | 32 / 32 | **`0.44` / `0.47` / `0.48 ms`** | **0 / 32** (0) | **`2.90` / `3.46 ms`** | **0** |
| **100 rules** — OutputKind Switch (`4c`) | *(Mouse-Up + 400ms reflow + 3× 5MB I/O)* | — | **`0.45` / `0.49` / `0.50 ms`** | **0 / 32** (0) | **`2.68` / `2.96 ms`** | **0** |
| **100 rules** — Image Threshold Drag (`5a`) | `517.22` / `699.05` / `805.01 ms` | 32 / 32 | **`0.45` / `0.49` / `0.50 ms`** | **0 / 32** (0) | **`2.17` / `2.31 ms`** | **0** |
| **100 rules** — Undo / Redo / Trial (`6`) | `512.85` / `652.32` / `740.97 ms` | 32 / 32 | **`0.45` / `0.48` / `0.53 ms`** | **0 / 32** (0) | **`2.20` / `2.34 ms`** | **0** |
| **1,000 rules** — Cold Open (`gui_draw` `9.97` → `0.35 ms`) | `1832.15 ms` | 1 | **`8.37 ms`** | **0** (0) | `25.09 ms` | **0** |
| **1,000 rules** — Select Rule A→B→C (`1`) | `7.62` / `8.11` / `8.41 ms` | 0 / 32 | **`0.19` / `0.27` / `4.53 ms`** | **0 / 32** (0) | `0.62` / `0.82 ms` | **0** |
| **1,000 rules** — Compact Tab Switch (`2a`) | `0.21` / `5.95` / `6.61 ms` | 0 / 32 | **`0.03` / `0.16` / `0.17 ms`** | **0 / 32** (0) | — | **0** |
| **1,000 rules** — Resize Across 1020pt (`2b`) | `0.82` / `9.85` / `15.77 ms` | 0 / 32 | **`0.04` / `0.18` / `0.18 ms`** | **0 / 32** (0) | — | **0** |
| **1,000 rules** — Preview Toggles & Mode (`3`) | `8.35` / `10.01` / `10.73 ms` | 0 / 32 | **`0.20` / `0.21` / `0.21 ms`** | **0 / 32** (0) | `0.76` / `1.42 ms` | **0** |
| **1,000 rules** — Preview Text Typing (`4a`) | `7.72` / `8.49` / `9.27 ms` | 0 / 32 | **`0.20` / `0.21` / `0.21 ms`** | **0 / 32** (0) | `0.60` / `0.66 ms` | **0** |
| **1,000 rules** — Rule Text Edit (`4b`) | `662.07` / `722.62` / `805.67 ms` | 32 / 32 | **`3.04` / `3.22` / `3.27 ms`** | **0 / 32** (0) | **`9.89` / `10.20 ms`** | **0** |
| **1,000 rules** — OutputKind Switch (`4c`) | *(Mouse-Up + 400ms reflow + 3× 5MB I/O)* | — | **`3.04` / `3.18` / `3.20 ms`** | **0 / 32** (0) | **`9.83` / `10.18 ms`** | **0** |
| **1,000 rules** — Image Threshold Drag (`5a`) | `673.89` / `790.67` / `795.97 ms` | 32 / 32 | **`3.18` / `3.23` / `3.32 ms`** | **0 / 32** (0) | **`9.36` / `9.60 ms`** | **0** |
| **1,000 rules** — Burst 32× Threshold Drag (`5a*`) | *(blocked ~21.5 s total)* | 32 / 32 | **`3.31` / `3.57` / `3.59 ms`** | **0 / 32** (0) | `8.88 ms` tail (`17` TTF, `16` coalesced) | **0** |
| **1,000 rules** — Preview Size Drag (`5b`) | `7.82` / `8.49` / `8.72 ms` | 0 / 32 | **`0.20` / `0.21` / `0.24 ms`** | **0 / 32** (0) | `0.57` / `0.60 ms` | **0** |
| **1,000 rules** — Rule Search Filter (`5c`) | `5.84` / `6.12` / `6.31 ms` | 0 / 32 | **`0.19` / `0.21` / `0.21 ms`** | **0 / 32** (0) | — | **0** |
| **1,000 rules** — Virtualized List Scroll (`5d`) | *(unvirtualized 1,000 nodes)* | — | **`0.19` / `0.19` / `0.20 ms`** | **0 / 32** (0) | — | **0** |
| **1,000 rules** — Undo / Redo / Trial (`6`) | `649.03` / `755.20` / `840.31 ms` | 32 / 32 | **`3.15` / `3.26` / `3.27 ms`** | **0 / 32** (0) | **`9.36` / `9.77 ms`** | **0** |

**Residual latency analysis:**
- Every single UI operation across 5, 100, and 1,000 rules easily meets the `p95 <= 50 ms` target—in fact, **100% of UI frames stay below `5.10 ms` (`< 16.7 ms` 60 Hz budget, `0` stalls `> 100 ms`)**.
- On 1,000 rules, the remaining `~3.2 ms` UI-thread cost on rule edits comes from `push_undo_snapshot` cloning the 1,000-rule `Vec<Rule>` (`~0.3 ms`) plus synchronous zero-I/O `validate_project_light` across all 1,000 triggers (`~2.9 ms`), keeping inline diagnostic badges instant on every keystroke while still leaving `> 13 ms` of headroom per 60 Hz frame.

---

### 4.5 Autosave and Drafts (`src/autosave.blood`)

- **When:** every edit restarts a wait of one second (`WAIT_MS`). Then the worker thread writes the project, before any other job. The UI thread only copies it (about `0.3 ms` with 1,000 words). One write runs at a time.
- **Projects with a file:** the write goes through `save_project_locked` with the last known revision. If the file was changed from outside, it stays as it is and the conflict bar appears. A file that was moved or deleted is not created again; the status line says so once and the next attempt follows after 15 seconds.
- **Saving by hand during a write:** a `ticket` marks each write, and its report is ignored once something newer happened. If the file already holds what the worker has just written, saving by hand goes on from there instead of reporting a conflict.
- **Projects without a file:** the draft is `unsaved/project.json` in the settings folder. Each window holds a lock on its folder (`unsaved/`, `unsaved-2/` and so on), which the system releases even after a crash. A start without a project opens the first readable draft that no window holds. Folders with an unreadable draft, for example one from a newer version, are passed over.
- **End of a draft:** saving, discarding or switching autosave off removes `project.json`. The files in `assets/` stay.

## 5. OpenType Compilation & Empirical Browser Shaping Design

- **Non-destructive GID append & single-pass `GSUB` (`Lookup A` Type 4 Ligature → `Lookup B` Type 1 Single → `Lookup C` Type 2/1 Expansion):** Preserves all base font GIDs `0..origNumGlyphs - 1`, `cmap`, `GPOS`, `GDEF`, `vmtx`/`vhea`, and existing `GSUB` lookups (via `LookupType 7` 32-bit extension wrappers), guaranteeing longest-match-first priority and zero recursive re-firing.
- **Scripts added to `GSUB`:** the words must react under `DFLT`, `hani`, `kana`, and `latn`, so missing scripts are added. A shaper that does not find a script uses `DFLT`, then `latn`, and an added script hides that way out. It therefore starts with a copy of those default features; otherwise the text would lose the base font's own ligatures and vertical forms.
- **Seamless QR & Image Contours:** 4-module quiet zone projected onto shared pre-rounded integer font coordinates (`grid_x`, `grid_y`) with horizontal + vertical rectangle merging, eliminating subpixel seam gaps.
- **Several fonts in one (`src/font_mix.blood`, schema v6):**
  - **By group (`font.parts`):** the mixed font is made first and then takes the place of the base font, so planning, drawing, preview, and `verify` see one ordinary font. Wanted glyphs are appended as plain outlines in the units of the base font, composites resolved and hints dropped. `cmap` is written anew (formats 4 and 12, format 14 kept). Because the new glyph IDs do not occur in the base font's `GSUB`/`GPOS`, its ligatures and kerning leave them alone.
  - **Unused outlines:** a base glyph that no character, variation sequence, `GSUB` output, or used composite leads to any more loses its outline but keeps its number. If a table cannot be read for certain, nothing is removed.
  - **By word (`outputFont`):** the planner gets a small font in base units with just the characters of that output, taken from the project's font where the other one lacks them. The base font itself does not change.
  - **Cache:** the mixed font is kept with the digests of its sources and settings, and other fonts stay parsed, so editing words does not mix again. A project without either setting takes the same path as before.
- **Licenses of the fonts (`src/font_license.blood`, schema v6 when something was decided):**
  - **Facts and decisions apart:** what the fonts and the files around them say (`LicenseFacts`) is read by the preview worker; what was decided is in `font.licenses`. The screens combine the two, so choosing or undoing needs no disk access and no new build. The export reads the facts itself.
  - **Not somebody else's license:** a file for a whole folder is ignored if its copyright notices share no telling word with that of the font. In the folder of the base font, a file that names nobody counts for the base font only. Beside a font that is being imported, `LICENSE` and `LICENSE.txt` have to name the font.
  - **Export:** a chosen file is refused if it is a link, lies outside the project, or has another ending than a text, so that a project from somebody else cannot slip a private file into the export folder. Equal licenses are written once.
- **Chromium/Blink `UScriptCode` Han-vs-Kana Segmentation (`KANJI_KANA_BLINK_RUN_HINT`):** Surfaced automatically during `validate` so authors targeting Chromium web browsers alongside Safari/Core Text can choose single-script triggers.

---

## 6. 3-OS GitHub Actions CI Architecture (`.github/workflows/ci.yml`)

- **Matrix:** Parallel `macos-15` (`arm64`), `ubuntu-24.04` (`x86_64`), and `windows-2025` (`x86_64`) jobs with `fail-fast: false`, `permissions: contents: read`, 30-minute timeouts, and per-OS concurrency groups (`${{ github.workflow }}-${{ matrix.artifact_id }}-${{ github.event.pull_request.number || github.ref }}`).
- **Toolchain Integrity:** Downloads official `v0.0.30` archives from `anomalyco/blood` and verifies exact SHA-256 digests before execution via official `install.sh` / `install.ps1` (preserving sealed `std-store` read-only attributes and `.blood-proof-mtimes`).
- **Host-Flavor Path Resolution (`std.path.host_flavor()`):** All host filesystem parent, join, normalize, and portable-relative operations (`bglyph.model.host_parent`, `host_join`, `project_dir_of`, `resolve_asset_path`, `portable_relative_path`) explicitly honor `PathFlavor.Windows` backslashes and drive prefixes on Windows alongside `PathFlavor.Posix` on macOS and Linux, verified end-to-end in paths containing spaces and Japanese characters (`検証 空白`).
- **No font in the repository or the releases:** people choose their own base font. `scripts/fetch_example_font.py` downloads the font of the tests, the benchmark, and `examples/` from one fixed commit of the Google Fonts repository and checks its SHA-256. CI runs it first, and packaging fails if a font ends up in a release archive.
- **End-to-End Verification (`scripts/ci_verify_unix.sh`, `scripts/ci_verify_windows.ps1`):**
  1. `blood check`, `blood lint`, `blood test` (20 suites including PBT, fuzzing, instant Mouse-Down output-kind switching & draft preservation, out-of-order async worker completion without `sleep`, `0` TTF rebuilds on preview-only actions, and `0` WOFF2 builds across live preview).
  2. Native binary & `.app` build + isolated E2E CLI & JSON contract verification in paths containing spaces and Japanese characters (`検証 空白`), including `propose → diff → apply --dry-run → apply`, stale revision & attachment asset conflicts (exit code `4`), `BGAT` v1 font-only attachment extraction across `.ttf` and `.woff2`, `--lang en` vs `--lang ja` byte-identical output, and `quirc` QR decoding of `第七倉庫` → `https://example.com/archive/7`.
  3. Bounded 25s native GUI first-frame launch check (`--smoke-first-frame`) + UI benchmark snapshot + external out-of-repo extraction & re-execution of packaged `.tar.gz` / `.zip` release artifacts.

---

## 7. Embedded Font File Attachments (`BGAT` v1) Specification & Architecture

### 7.1 Design Goals & Threat / Privacy Boundaries

- **Single-font self-containment:** Deliver multiple arbitrary binary files inside a single `.ttf` or `.woff2` file so a recipient with only that font file—and zero access to `project.json`, source assets, external sidecar indexes, OS font installation, or network—can list, verify, and extract exact original byte sequences.
- **Openly readable, non-executing archive table:** Attachments are explicit distribution data, not hidden steganography or encrypted secrets. Rule triggers remain narrative clues rather than passwords; `bglyph` performs no auto-play, auto-execution, arbitrary media preview, nested archive auto-expansion, or network transmission.
- **Zero metadata leakage:** The embedded index stores strictly `id`, `name`, `offset`, `length`, and `sha256`. Timestamps, host absolute paths, project-relative paths (`assets/attachments/...`), usernames, rule triggers, and proposal histories are excluded.

### 7.2 `BGAT` v1 Binary Table Layout (`src/attachments.blood`)

`BGAT` is a custom private OpenType SFNT table tag (`0x42 0x47 0x41 0x54`). Prototype audio tags (`BGSA` / `BGSX`) are treated as distinct, unrelated tables and are preserved verbatim without reinterpretation or overwrite.

| Offset | Type | Value / Description |
|---|---|---|
| `0..4` | `[u8; 4]` | ASCII magic `"BGAT"` (`0x42, 0x47, 0x41, 0x54`) |
| `4..6` | `uint16` BE | Format version `1` (`0x0001`). Unknown versions fail closed (`UNSUPPORTED_BGAT_VERSION`) and are never silently overwritten. |
| `6..8` | `uint16` BE | Reserved `0` (`0x0000`). Non-zero values are rejected (`CORRUPT_BGAT_TABLE`). |
| `8..12` | `uint32` BE | `index_len`: byte length of the UTF-8 JSON index immediately following byte `12`. |
| `12 .. 12 + index_len` | UTF-8 JSON | Canonical compact JSON object: `{"entries":[{"id":"...","name":"...","offset":0,"length":0,"sha256":"..."}]}` |
| `12 + index_len .. end` | Raw bytes | Concatenated raw file payloads in exact `entries` order with **zero inter-entry padding**. |

**Canonical Determinism Invariants:**
1. Entries are sorted strictly in ascending ASCII byte order of `id` (`[A-Za-z0-9._-]{1,64}`, starting with `[A-Za-z0-9]`).
2. JSON object keys are emitted in fixed order (`"entries"`, then `"id"`, `"name"`, `"offset"`, `"length"`, `"sha256"`), producing byte-identical `BGAT`, `.ttf`, and `.woff2` outputs across repeated runs and across `--lang en` / `--lang ja`.
3. `offset` (`u64`) is 0-based relative to `data_start = 12 + index_len`, and `entries[i].offset == sum_{k < i} entries[k].length` (contiguous, non-overlapping, gapless, with `data_start + total_length == table_byte_length`—truncated payloads and trailing garbage bytes are both rejected). Empty files have `length: 0` and `sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"`.
4. `sha256` is the 64-character lowercase hexadecimal digest computed via `std.crypto.sha256`.

### 7.3 SFNT, WOFF 2.0, `DSIG`, and Shared Export Core

1. **Non-Recompiling Standalone Container Surgery (`rebuild_container_with_attachments`):**
   - Standalone `add`, `replace`, and `remove` parse the SFNT table directory (or decode WOFF 2.0 custom/known 63-tag table directory via `src/woff2.blood` using `decode_woff2_to_ttf_with_limits`) into `Vec<RawTable>` without touching or recompiling `glyf`, `loca`, `cmap`, or `GSUB`.
   - **Digital signature (`DSIG`) handling:** Modifying any SFNT table invalidates cryptographic signatures under the OpenType `DSIG` specification. Rather than leaving a broken `DSIG` table claiming validity, `bglyph` strips `DSIG` when modifying a signed font and emits an explicit `DSIG_STRIPPED` diagnostic.
   - **Zero-attachment cleanup:** Removing the last remaining attachment omits the `BGAT` table completely from the rebuilt SFNT / WOFF2 directory (`hasBgatTable: false`).
   - `assemble_sfnt` sorts all SFNT directory entries by 4-byte tag, pads table bodies to 4-byte boundaries with zeroes, updates per-table checksums, and recomputes `head.checkSumAdjustment` (`0xB1B0AFBA - whole_font_checksum`).
2. **Single Shared Project Export Core (`export_project_distribution` / `export_project_distribution_cached`):**
   - Connects both `cmd_build` (`--format ttf`, `--format woff2`, `--format ttf,woff2`) and GUI `execute_export_job`.
   - Compiles the derived `.ttf` once, embeds `BGAT` into that `.ttf` once, encodes `.woff2` directly from the attachment-bearing `.ttf`, emits base-font attribution notices (with a neutral per-attachment rights clause), and **reloads every written `.ttf`/`.woff2` from disk** (`verify_written_font_attachments_on_disk`) to verify all attachment IDs, stored names, lengths, and SHA-256 digests before returning success.
   - Pre-existing `BGAT` tables in a project's `font.base` are explicitly diagnosed (`BASE_FONT_HAS_ATTACHMENTS`) to prevent accidental redistribution or silent erasure.

### 7.4 Untrusted Input Limits, Filename Safety, and Two-Phase Atomic Extraction

All incoming fonts and `BGAT` indexes are treated as untrusted:

| Guarded Resource | Default Ceiling | Environment Override | Rationale |
|---|---:|---|---|
| Max SFNT table count | `256` | `BGLYPH_MAX_SFNT_TABLES` | Prevents malformed directory allocation amplification while comfortably exceeding real OpenType fonts (`~15–40` tables). |
| Max attachments per font | `256` | `BGLYPH_MAX_ATTACHMENTS` | Bounds index parsing, UI list state, and file-descriptor staging during extraction. |
| Max `BGAT` JSON index bytes | `1 MiB` (`1,048,576`) | `BGLYPH_MAX_BGAT_INDEX_BYTES` | Bounds JSON parser memory before reading any payload slices (`256` entries take `< 50 KiB`). |
| Max single attachment bytes | `64 MiB` (`67,108,864`) | `BGLYPH_MAX_SINGLE_ATTACHMENT_BYTES` | Supports multi-minute WAV audio, high-res PDFs, and binary archives while rejecting multi-gigabyte zip-bomb style allocations. |
| Max total attachment bytes | `256 MiB` (`268,435,456`) | `BGLYPH_MAX_TOTAL_ATTACHMENT_BYTES` |Checked with overflow-safe `u64` arithmetic across all entries prior to extraction or rebuild. |
| Max WOFF2 decompressed bytes | `512 MiB` (`536,870,912`) | `BGLYPH_MAX_WOFF2_DECOMPRESSED_BYTES` | Enforced against the checked sum of WOFF2 `orig_length` values *before* Brotli decompression (`decode_woff2_to_ttf_with_limits`). |

- **Duplicate JSON key & structural rejection:** Custom scan rejects duplicate object keys inside `BGAT` JSON (e.g. two `"sha256"` or `"length"` fields in one entry), negative or overflowing integers, duplicate `id`s, out-of-bounds slices, overlapping offsets, and non-zero reserved header bits.
- **Cross-platform stored filename & collision folding:** Stored names must be single path segments (`1..255` UTF-8 bytes) free of `/`, `\`, `..`, drive prefixes, NTFS `:` alternate data streams, control chars (`<= 0x1F`, `0x7F`), Windows wildcards (`<>:"|?*`), trailing spaces/dots, and Windows reserved device stems (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, `COM¹²³`, `LPT¹²³`, with or without extensions). Collision detection canonicalizes ASCII/fullwidth case and Japanese Dakuten/Handakuten, Latin accented, and Hangul Jamo NFC/NFD sequences so two entries cannot collide on macOS APFS/HFS+ or Windows NTFS.
- **Two-phase same-filesystem extraction (`extract_font_attachments_with_cancel_fn`):**
  1. Verifies every ancestor and target of `--out-dir` via `lstat` / `GetFileAttributesW` (`bglyph_path_is_symlink_or_reparse`), refusing symlink or Windows junction/reparse traversal, and pre-checks all target filenames for collisions.
  2. Stages each selected payload into an exclusive `OpenHow.CreateNew` `.bglyph_extract_<nonce>_<idx>.part` temporary file inside `--out-dir`, flushes, and re-reads the temporary file from disk to verify length and SHA-256.
  3. Commits each staged file to its final direct-child path via atomic non-overwriting hard link (`Fs.link_os`) + temp unlink (preventing TOCTOU overwrites if a file appeared after pre-check). On error or user cancellation, removes only the temporary files created by that invocation and sets `partial: true`, `ok: false` (`PARTIAL_EXTRACTION`) if earlier items had already been committed.

### 7.5 Preserving `BGAT` Across Third-Party Tools & Pre-Redistribution Verification

Third-party font subsetters and optimizers (such as `fontTools.subset` / `pyftsubset`) drop unrecognized private SFNT tables by default.
- When subsetting an attachment-bearing font with `fontTools`, explicitly preserve `BGAT`:
  ```sh
  pyftsubset ArchiveSeven.ttf --unicodes='*' --no-subset-tables+=BGAT --output-file=ArchiveSeven.subset.ttf
  # or keep all unrecognized tables:
  pyftsubset ArchiveSeven.ttf --unicodes='*' --passthrough-tables --output-file=ArchiveSeven.subset.ttf
  ```
- Always run cryptographic structure + digest verification on the exact final `.ttf` / `.woff2` artifact prior to redistribution:
  ```sh
  bglyph attachments verify ArchiveSeven.subset.ttf --json
  ```

### 7.6 Attachment UI Responsiveness Benchmark (`0` vs `12` vs `8 MiB` Attachments, `n = 32` Warm Iterations)

Measured on Apple Silicon Mac (`./build/bglyph-ui-bench`), separating interactive UI frame time from background worker completion:

| Scenario (25 Active Rules) | Select Rule UI (`p50` / `p95` / `max`) | Rule Typing UI (`p50` / `p95` / `max`) | Workspace Tab Switch UI (`p50` / `p95` / `max`) | Interactive Attachment I/O (`reads` / `sha256` / `woff2`) | Async Export UI Frame vs Worker Done | Standalone WOFF2 Open+Verify UI vs Worker | Standalone WOFF2 Extract All UI vs Worker |
|---|---:|---:|---:|---:|---:|---:|---:|
| **No Attachments (`0` files)** | `0.21` / `0.26` / `0.37 ms` | `0.27` / `0.28` / `0.31 ms` | `0.08` / `0.17` / `0.19 ms` | **`0` / `0` / `0`** | **`0.19 ms`** / `553.07 ms` | — | — |
| **Multiple Attachments (`12` files)** | `0.20` / `0.65` / `1.01 ms` | `0.28` / `0.30` / `0.32 ms` | `0.15` / `0.19` / `0.21 ms` | **`0` / `0` / `0`** | **`0.19 ms`** / `529.78 ms` | **`0.13 ms`** / `9.06 ms` | **`0.22 ms`** / `23.87 ms` |
| **Large Attachment (`3` files + `8 MiB` WAV)** | `0.19` / `0.21` / `0.25 ms` | `0.27` / `0.29` / `0.30 ms` | `0.13` / `0.19` / `0.22 ms` | **`0` / `0` / `0`** | **`0.20 ms`** / `557.88 ms` | **`0.12 ms`** / `13.42 ms` | **`0.16 ms`** / `33.81 ms` |

Across all three attachment profiles, **100% of interactive UI frames complete in `<= 1.01 ms` (`p95 <= 0.65 ms`, `0` frames `> 16.7 ms`, `0` stalls `> 100 ms`)** with **`0` attachment file reads, `0` SHA-256 calculations, and `0` WOFF2 builds** on the UI thread or live preview path, and `ProjectAttachment` metadata-only snapshots keep raw `Vec<u8>` payloads completely out of `undo_stack`.

---

## 8. Per-Attachment Optional Passphrase Protection (`BGAT` v2) Specification & Cryptography

### 8.1 Independence Principles & Version Selection Rules

- **Strict separation of display shaping and attachment decryption:**
  - OpenType display rules (`rules[].input`, `cmap`, `GSUB`, `glyf`) remain standard public font tables so text editors and browsers shape ligatures, diagrams, and QR codes with zero decryption, extraction, or runtime plugins.
  - `attachments[].ruleIds` is strictly an authoring-time editorial cross-reference. It is never used to infer, auto-fill, sync, or substitute passphrases; editing or deleting a rule never alters attachment protection, and toggling protection never alters glyph outlines or `GSUB`.
- **Independent `project.json` schema version vs `BGAT` table version:**
  - `project.json` remains `schemaVersion: 1` until any attachment sets `"protection": "passphrase"`, at which point `project.json` (and any `ChangeRequest` / `Proposal` touching protection) upgrades to `schemaVersion: 2`, where every attachment must explicitly declare `"protection": "none" | "passphrase"`. Legacy v1 parsers reject `schemaVersion: 2` (`UNSUPPORTED_SCHEMA_VERSION`) rather than ignoring unknown fields, and v2 parsers reject `"protection": "passphrase"` inside v1 files (`SCHEMA_V1_PROTECTION_FORBIDDEN`).
  - Output `BGAT` table version is determined purely from the exported attachments:
    - `0` attachments → omit `BGAT` table completely.
    - All attachments `"protection": "none"` → emit deterministic **`BGAT` v1** (`version = 1`), preserving exact v1 byte-identity even when exported from a `schemaVersion: 2` project.
    - `>= 1` attachment `"protection": "passphrase"` → emit **`BGAT` v2** (`version = 2`), which v1-only readers fail-closed reject (`UNSUPPORTED_BGAT_VERSION`).

### 8.2 `BGAT` v2 Table Layout, Encrypted `BGP2` Frame, and Canonical AAD

`BGAT` v2 retains the 12-byte SFNT header (`"BGAT"` + `uint16 BE version = 2` + `uint16 BE reserved = 0` + `uint32 BE index_len`), followed by a compact UTF-8 JSON index (`entries` sorted strictly by `id` ascending) and gapless concatenated entry payloads:

- **Unprotected entry (`"protection": "none"`, 6 keys):**
  ```json
  {"id":"item-03","protection":"none","name":"案内.txt","offset":0,"length":128,"sha256":"<64-lower-hex>"}
  ```
- **Protected entry (`"protection": "passphrase"`, 6 keys — no outer `name`, plaintext length, or `sha256`):**
  ```json
  {
    "id":"item-01",
    "protection":"passphrase",
    "offset":128,
    "length":8127,
    "kdf":{"alg":"argon2id13","ops":2,"memKib":65536,"parallelism":1,"saltHex":"<32-lower-hex>"},
    "aead":{"alg":"xchacha20poly1305_ietf","nonceHex":"<48-lower-hex>"}
  }
  ```

- **Inner `BGP2` encrypted plaintext frame (`src/crypto_ffi.blood`):**
  Each protected item packs its filename, length, SHA-256, and raw file bytes into a single frame before AEAD encryption:

  | Inner Offset | Type | Description |
  |---|---|---|
  | `0..4` | `[u8; 4]` | Magic `"BGP2"` (`0x42, 0x47, 0x50, 0x32`) |
  | `4..6` | `uint16` BE | `name_len` (`1..=255` UTF-8 bytes) |
  | `6 .. 6 + name_len` | UTF-8 | Stored single-segment filename (`name`) |
  | `+0 .. +8` | `uint64` BE | `plain_len` (exact byte length of `file_bytes`) |
  | `+8 .. +40` | `[u8; 32]` | Raw 32-byte SHA-256 digest of `file_bytes` |
  | `+40 .. end` | Raw bytes | Original `file_bytes` (`0..=max_single_bytes`) |

  XChaCha20-Poly1305 appends a 16-byte authentication tag (`ciphertext_len = 46 + name_len + plain_len + 16`; `MIN_CIPHERTEXT_BYTES = 63`, `MAX_CIPHERTEXT_OVERHEAD_BYTES = 317`). On decryption, the entire ciphertext + AAD is authenticated by Poly1305 *before* any inner bytes are parsed or exposed; inner `BGP2` magic, `name_len`, single-segment filename rules, `plain_len <= max_single_bytes`, and constant-time SHA-256 (`std.crypto.ct_eq`) are then verified.

- **Canonical AEAD Additional Authenticated Data (`encode_bgat_v2_aad`):**
  ```text
  "BGAT\x00\x02\x00\x01" (8B)
  || u16_be(id.len) || id
  || 0x01 (protection = "passphrase")
  || u16_be(kdf.alg.len) || kdf.alg || u32_be(kdf.ops) || u32_be(kdf.mem_kib) || u32_be(kdf.parallelism) || kdf.salt (16B)
  || u16_be(aead.alg.len) || aead.alg || aead.nonce (24B)
  ```
  `offset` and array position are deliberately excluded from AAD so standalone edits (`add`, `replace`, `protect`, `change-passphrase`, `unprotect`, `remove`) on one attachment relocate untouched protected siblings verbatim (`PreserveEncrypted`) without requiring their passphrases, while any tampering with an item's `id`, `protection`, KDF parameters, `salt`, `nonce`, or ciphertext fails authentication (`ATTACHMENT_AUTH_FAILED`).

### 8.3 Vendored `libsodium 1.0.20`, Cross-OS Linkage, and Pinned KDF Policy

- **Library & provenance:** Official `libsodium-1.0.20-stable.tar.gz` (`SHA-256 = ebb65ef6ca439333c2bb41a0c1990587288da07f6c7fd07cb3a18cc18d30ce19`, ISC License at `third_party/libsodium/LICENSE`, distributed in all 3 OS release archives at `licenses/libsodium-ISC-LICENSE.txt`).
- **Cross-OS static compilation (`package.blood` + `csrc/bglyph_crypto.c`):** Compiled directly into `bglyph` across macOS (`arm64`), Linux (`x86_64`), and Windows (`x86_64`, linking `-ladvapi32` for OS CSPRNG) with `SODIUM_STATIC=1`, `CONFIGURED=1`, `NATIVE_LITTLE_ENDIAN=1`, exposing a thin 6-function C FFI (`sodium_init`, `randombytes_buf`, `crypto_pwhash` with `crypto_pwhash_ALG_ARGON2ID13`, `crypto_aead_xchacha20poly1305_ietf_encrypt`, `crypto_aead_xchacha20poly1305_ietf_decrypt`, `sodium_memzero`).
- **Pinned KDF & AEAD parameters:**
  - Key derivation: `Argon2id` v1.3 (`crypto_pwhash_ALG_ARGON2ID13`) pinned explicitly to `ops = 2`, `mem_kib = 65536` (`64 MiB`), `parallelism = 1` (never relying on mutable library defaults), deriving a 32-byte AEAD key from `(NFC_UTF8_passphrase, fresh_16B_random_salt)`.
  - Encryption: `XChaCha20-Poly1305` IETF (`crypto_aead_xchacha20poly1305_ietf`) with a fresh 24-byte random `nonce` per encryption (`randombytes_buf`). Salts and nonces are never derived from attachment IDs, language flags, file hashes, or rule triggers.
- **Untrusted font KDF DoS bounds:** Before calling `crypto_pwhash` on an input font, `validate_untrusted_kdf_params` enforces `alg == "argon2id13"`, `parallelism == 1` (`UNSUPPORTED_KDF_PARAMS`), `1 <= ops <= max_ops` (default `6`, `BGLYPH_MAX_KDF_OPS`, hard cap `16`), and `8192 <= mem_kib <= max_mem_kib` (default `262144` [`256 MiB`], `BGLYPH_MAX_KDF_MEM_KIB`, hard cap `512 MiB` → `KDF_LIMIT_EXCEEDED`), and `csrc/bglyph_crypto.c` serializes Argon2id derivations behind a process-wide mutex (`max_concurrent_kdf = 1`).

### 8.4 Unicode NFC Passphrase Rules (`src/unicode_nfc.blood`)

All CLI (`std.sys.Tty.prompt_no_echo` and `--passphrases-stdin`) and GUI (`SecretPassphraseField`) inputs normalize UTF-8 passphrases to **Unicode Standard Annex #15 Normalization Form C (NFC)** via `src/unicode_nfc.blood` (pure-Blood tables generated from Unicode `16.0.0`, including canonical decomposition, canonical ordering by CCC, canonical composition, and algorithmic Hangul syllable composition):
- Composed and decomposed Japanese Dakuten/Handakuten sequences (e.g. macOS NFD `"か\u{3099}"` vs Windows/Linux NFC `"が"`) normalize to identical bytes across operating systems.
- Leading/trailing spaces, ASCII/fullwidth case, and fullwidth/halfwidth characters are preserved verbatim without folding.
- Empty strings (`EMPTY_PASSPHRASE`), invalid UTF-8 / NUL bytes (`INVALID_PASSPHRASE_UTF8`), and passphrases exceeding `1,024` UTF-8 bytes after NFC (`PASSPHRASE_TOO_LONG`) fail closed without truncation.

### 8.5 Secret Zeroization Design & Blood Runtime Memory Caveats

- **Dedicated secret containers:** `SecretBuf`, `PassphraseEntry`, and `PassphraseMap` intentionally omit `Show`, `Eq`, and `Json` implementations, use constant-time equality (`std.crypto.ct_eq`) for confirmation matching, and zeroize backing byte slices via `sodium_memzero` immediately after key derivation, modal cancellation, file switch, or worker shutdown.
- **Zero persistence & clipboard hygiene:** Recursive JSON scanning rejects secret key names (`passphrase`, `passphrases`, `password`, `secret`, `key`, `decryptionKey`, `encryptionKey`, etc.) anywhere in `project.json`, `ChangeRequest`, or `Proposal` (including `extra_json`) with `FORBIDDEN_SECRET_FIELD` without quoting secret values. In the GUI, `SecretPassphraseField` displays `"●"` bullets while intercepting `Cut` (`Cut -> Backspace`) so masked passphrases are never copied to the OS clipboard.
- **Documented runtime caveats:** Because Blood `0.0.30` `str` values and platform UI text events (`ui.FieldChange`, AppKit `NSTextInputClient`, Wayland/X11 text-input, Win32 IMM32/TSF IME composition buffers, and terminal stdin pipe reads) pass through standard heap allocations managed by the OS and Blood runtime before reaching `SecretBuf`, user-space `sodium_memzero` cannot guarantee erasure of transient copies held inside OS input-method servers, allocator free fragments from prior string growth, CPU registers/stack spills, or unencrypted OS swap/hibernation files.

### 8.6 `BGAT` v2 Protected UI Responsiveness & Async Argon2id Benchmark (`n = 32` Warm Iterations, Apple Silicon Mac)

Measured on Apple Silicon Mac (`./build/bglyph-ui-bench`, `25` active rules + mixed `BGAT` v2 project with protected `item-01` WAV [`1 MiB`], protected `item-02` PDF, and unprotected `item-03` TXT), strictly separating **UI Frame Latency** (`Event → gui_update + worker enqueue + ui.Scene.step_with(gui_draw)`) from **Background Worker Completion** (`Argon2id13 64 MiB ops=2` + `XChaCha20-Poly1305` + disk reload verification):

| `BGAT` v2 Scenario | UI Frame Latency (`p50` / `p95` / `max` or single enqueue) | Frames `> 16.7 ms` / `> 50 ms` / `> 100 ms` | UI-Thread Attachment I/O (`reads` / `sha256` / `crypto` / `woff2`) | Background Worker Completion |
|---|---:|---:|---:|---:|
| **`P1` Interactive Edits on Protected Project** (rule typing, tab/output switches, scroll, glyph preview) | **`0.24` / `0.51` / `0.94 ms`** | **`0` / `0` / `0`** | **`0` / `0` / `0` / `0`** | Live TTF preview only (`0` KDF/AEAD) |
| **`P2` Async `BGAT` v2 Export** (`2×` Argon2id13 encrypt + single `BGAT` v2 + TTF & WOFF2 disk reload & `4×` Argon2id13 decrypt-verify) | **`0.44 ms`** | **`0` / `0` / `0`** | **`0` / `0` / `0` / `0`** | `2040.23 ms` (`6×` 64 MiB Argon2id + WOFF2 Brotli) |
| **`P3` Standalone `BGAT` v2 WOFF2 Open** (opens immediately in `Locked` state, `0` KDF prompts) | **`0.28 ms`** | **`0` / `0` / `0`** | **`0` / `0` / `0` / `0`** | `15.57 ms` |
| **`P4` Standalone `BGAT` v2 WOFF2 Selective Extract `item-01`** (`1×` Argon2id13 64 MiB + AEAD auth + atomic commit; `item-02` untouched) | **`0.27 ms`** | **`0` / `0` / `0`** | **`0` / `0` / `0` / `0`** | **`83.15 ms`** |

- **UI responsiveness target achieved with wide margin:** Interactive editing on a passphrase-protected project runs at **`p95 = 0.51 ms`** (`<= 50 ms` target by ~98×, `0` frames `> 16.7 ms`, `0` stalls `> 100 ms`) with **`0` attachment disk reads, `0` SHA-256 hashes, `0` Argon2id/AEAD operations, and `0` WOFF2 builds** on the UI thread, while single-item Argon2id13 (`64 MiB, ops=2, parallelism=1`) decryption completes asynchronously on the background worker in **`~83 ms`** with a **`0.27 ms`** UI submit frame.
- **Zero-dependency client-side browser reference (`examples/browser-unlocker/`):** Because `BGAT` v1/v2 relies strictly on documented binary layouts and standard `Argon2id` v1.3 + `XChaCha20-Poly1305` IETF + `SHA-256`, `examples/browser-unlocker/bgat-unlocker.js` provides an independent, zero-CDN pure-JavaScript (Web Worker) reader/unlocker verified bit-for-bit against `bglyph`-built `.ttf` (`inspectFont`: `~1.2 ms`, `Argon2id` 64 MiB unlock: `~530 ms`) and `.woff2` (`inspectFont`: `~1.8 ms`, `Argon2id` 64 MiB unlock: `~520 ms`) artifacts so story creators can embed offline unlocking directly inside static web pages.

---

## 9. Multi-Segment Composition (`slices` / `overlay` / `reveal`, Schema v3 / v4)

### 9.1 Architecture & Schema v3 Versioning

To render a single source PNG/JPEG across multiple independent OpenType shaping runs (`最後 | の | 通報`, `旧市庁舎 | B2`, `■ | REC`) without external scripts, servers, or runtime viewers, `OutputSpec.Image` accepts an optional typed `composition: Option<ImageComposition>` in **`schemaVersion: 3`**:

- **Fail-closed backward compatibility:** Projects without `output.composition` stay `schemaVersion: 1` (or `2` when using `BGAT` v2 attachment protection). Any `output.composition` inside a v1 or v2 file is rejected (`SCHEMA_COMPOSITION_REQUIRES_V3`) so legacy parsers reject v3 projects (`UNSUPPORTED_SCHEMA_VERSION`) rather than ignoring `composition` and silently compiling standard single-run ligatures. Schema v3 inherits all v2 attachment protection rules, forbidden secret key checks (`"key"` is rejected; mode `③` is named `"reveal"`), and `revision` / `propose` / `diff` / `apply` / `undo` tracking.
- **Unified multi-glyph allocation (`plan_rules_unified` in `src/compiler.blood`):** Breaks the legacy 1-rule = 1-appended-GID assumption. Both CLI (`compile_project_ttf`) and GUI (`compile_project_ttf_cached`) execute the same segment planner, pre-computing exact auxiliary glyph counts, `GSUB` Lookup A/B/C rules, `hmtx` advances, `COLR` v0 layers, and segment-level conflict / equivalence-sharing checks (`SEGMENT_CONFLICT`, `DUPLICATE_SEGMENT_ROLE_IN_RULE`, `SEGMENT_SHARED`, `SINGLE_CHAR_SEGMENT_COLLATERAL`) across both normalized strings and `cmap`-mapped GID sequences.

### 9.2 Three Composition Modes & `COLR` v0 / `CPAL` v0 Non-Destructive Synthesis

1. **① Image slices (`slices`, $N \ge 2$ segments):**
   - Compiles the full binarized image outline once (`quiet_cells = 2`) in actual `unitsPerEm` coordinates, computes shared integer X cut boundaries once from cumulative positive `weights` (rejecting zero-width slices with `ZERO_WIDTH_SLICE`), clips contours across slice boundaries, and translates each slice to `[0 .. slice_w]` with positive `advance_width` summing to the full image width (`sum(slice_advances) == full_advance`).
2. **② Pattern overlay (`overlay`, $2$ segments):**
   - Expands a `grid_w × grid_h` binary mask (including 2-cell quiet border) into two `2*grid_w × 2*grid_h` visual-cryptography-style share planes where every `2×2` block paints **2 of 4** subcells (`50%` standalone coverage regardless of source brightness).
   - Selects Plane 0's 2-of-4 pattern deterministically via 32-bit LCG `s = (1664525 * s + 1013904223) mod 2^32` (updated once per pixel row-major) indexing `[3, 5, 6, 9, 10, 12][floor(6 * s / 2^32)]`; Plane 1 uses the identical mask (`50%` superimposed) or complement mask `mask ^ 0xF` (`100%` superimposed) according to `polarity` (`light-on-dark` vs `dark-on-light`).
   - Both planes carry positive `advance_width = max(upem, ceil(pat_w / 2))`, and Plane 1 shifts its contours left by `-plane0.advance_width` so two independent consecutive runs superimpose at the exact origin.
3. **③ In-glyph reveal (`reveal`, $N \ge 2$ segments):**
   - **Preceding segments ($0 \dots N-2$):** Preserve exact base-font outlines. When `advanceAdjustEm[i] != 0`, `AppendedGlyph.CloneBaseGlyphWithAdvance` clones the raw base `glyf` bytes of the segment's trailing glyph into a newly appended alternate GID with adjusted `hmtx` advance and maps the segment via `GSUB` `liga`—never mutating base `hmtx` entries in-place, so `liga=off` restores 100% original glyph shapes and widths. When `advanceAdjustEm[i] == 0` (e.g. `examples/04-etch.json`), no `GSUB` substitution is emitted for that segment (`action: "preserve"`).
   - **Final segment ($N-1$):** Expands via `GSUB` Lookup A/B → Lookup C (`Type 2` Multiple Substitution) into `[colr_base_gid, orig_final_gids...]`. `colr_base_gid` has **`advance_width = 0` and an empty `glyf` outline** (preventing black blotches on non-`COLR` renderers) and maps via **`COLR` v0 + `CPAL` v0** (`BGRA` fixed opaque palette entry) to `layer_gid` (`advance_width = 0`, unpadded stencil outline centered at `(round(centerEm[0] * upem) - sum_{i < N-1}(adjusted_seg_adv_i), round(centerEm[1] * upem))`).
   - **Existing color table handling (`src/ttf_core.blood`):** Existing `COLR` v0 + single-palette `CPAL` v0 tables are merged non-destructively (preserving sorted `BaseGlyphRecord` order and deduplicating `BGRA` palette colors); incompatible `COLR` v1 or multi-palette `CPAL` base fonts fail closed on `reveal` rules only (`INCOMPATIBLE_BASE_COLOR_TABLE`) with actionable guidance.

### 9.2.1 Four Outputs × Four Drawing Modes (Schema v4)

The output and the drawing mode are independent. `src/drawing.blood` turns every output into one drawing in font units, and the planner applies one mode to it. There is no code per combination.

| Output | Drawing | Cell grid for the overlay |
|---|---|---|
| `text`, `url` | Base-font outlines, set one by one with their own advance widths | Rasterized from the outlines |
| `image` | Traced contours of the thresholded picture | The thresholded picture |
| `qr` | Module matrix with a light margin of at least 4 modules | The module matrix itself |

- **Standard** bypasses this path, except for a text of several lines, so its output is byte-identical to earlier versions.
- **Several lines of text:** `GSUB` can only put glyphs next to each other, so a text with line breaks is one drawing in every mode. The first baseline is that of the trigger; the next ones follow below at the font's own line height (at least 1 em), and the advance is that of the widest line. In standard mode the drawing is cut between characters into glyphs of about 12 em. The font's `ascent`, `descent` and line gap stay as they are: raising them would move the lines of every document apart. That is why the page needs empty lines below the trigger, and why the distance is not wider than the font's own: with 1.1 em, one empty line was not enough at the default line spacing of a browser.
- **Slices** cut at shared integer coordinates. For a QR code the cuts are moved to module boundaries, so no module is split.
- **Overlay, `halftone`** is the 2-of-4 dot pattern of 9.2.
- **Overlay, `partition`** assigns every dark cell of a mask `M` to exactly one layer. The LCG `s = (1664525 * s + 1013904223) mod 2^32` advances once per dark cell in row-major order, and its top bit picks the layer. Therefore `A OR B == M` and `A AND B == 0`. Both layers use the same grid and the same origin. It is the only choice for QR codes, because a halftoned code has no solid modules to read.
- **Reveal** paints the drawing as the `COLR` v0 stencil. For a QR code the stencil is the *light* cells, so the black character behind it supplies the dark ones; coverage and contrast are measured and reported.
- **Limits:** FreeType refuses glyphs with 4,095 or more contours, which used to make a detailed picture disappear on Linux only. Contours that touch are joined, and a drawing that still exceeds the limit is an error (`DRAWING_TOO_COMPLEX`) on every OS.
- **Versioning:** only text, URL, or QR code with a `composition`, or an explicit `algorithm`, needs `schemaVersion: 4`. Older projects keep their version until then, and v4 content is never written as v3.
- **Several words per rule:** `alsoInputs` holds the words after the first and needs `schemaVersion: 5`. The planner turns each word into a one-word rule and plans them one after the other. Equal drawings share their glyphs, so the output is stored once. A `GSUB` ligature does not know which word it is in, so within a rule a part must have one role, and because the longest match wins, no part may begin what another word continues with; both are `SEGMENT_CONFLICT`. Words without `segments` are split by `suggest_segments_beside`, short words first because they can be split in few ways. When not all words can go together, it keeps the clashes to a minimum, so one unusable word does not spoil the others. **Suggest** in the GUI uses `suggest_splits_together`: it changes the selected word only if that is enough, and otherwise splits all words again. The answer is one of three: a change with a button, "already the recommended split", or "no split found". It is dropped as soon as the splits it was asked for change. A rule with one word takes the same path as before and gives the same bytes.
- **QR verification:** `verify` decodes from pixels of the finished TTF and the decoded WOFF2, joined and split, at 64 to 1024 px, and also tries incomplete inputs. The partition is a visual effect, not secret sharing: do not use it to protect data.

### 9.3 Cross-OS Multi-Run, `COLR` v0, and Bounded High-DPI Zoom Rendering

- **Independent-run cumulative rendering (`render_segments_zoom_any_rgba`):** Shapes each segment in a separate shaper invocation and draws onto one shared RGBA surface by advancing `pen_x` by each segment's shaped typographic advance—never painting opaque per-segment background rectangles or clipping negative left overhangs (`x_min < 0`).
- **`COLR` v0 + `CPAL` v0 across all 3 backends:**
  - **macOS (`csrc/bglyph_platform.c`):** Core Text `CTLineDraw` with `kCTForegroundColorFromContextAttributeName = kCFBooleanTrue` so normal glyphs honor `fg_rgb` while `COLR` v0 layers composite their `CPAL` palette color.
  - **Linux (`csrc/bglyph_platform.c`):** In-process `COLR` v0 / `CPAL` v0 parser over FreeType (`FT_Load_Glyph` per `LayerRecord`, compositing each layer's `CPAL` color or `0xFFFF` `fg_rgb`).
  - **Windows & pure-Blood fallback (`src/glyf_raster.blood`):** Native Blood `COLR` v0 / `CPAL` v0 binary parser (`parse_colr_cpal_v0`) + per-layer 2×2 supersampled scanline compositing (`blend_mask_over_rgba`), verified identically across TTF and decoded WOFF2.
- **Bounded High-DPI Vector Zoom (`<= 1024×1024` viewport up to `2560 px/em`):** Rather than rasterizing an entire multi-glyph canvas at `2560 px/em` (~94 MiB RGBA per render), all three backends translate `(pen0_x, base0_y)` directly into the bounded crop viewport (`w, h <= 1024`) and rasterize vector outlines at `2560 px/em`, keeping off-window segment origins (such as `"通報"` `~3952` units to the right of the cassette inside `"最"`) active without clipping.
- **No-stencil control font & disjoint prose probe (`src/verify_font.blood`):** `build_no_stencil_control_ttf` strips/restores synthesized `COLR`/`CPAL` while keeping adjusted `hmtx` advances intact, enabling exact pixel-diff measurement of the `COLR` v0 stencil alone; `build_disjoint_control_probe` avoids false `BASE_SHAPING_DRIFT` when a composition segment intentionally uses `"の"`, while keeping base-drift checks active on untouched characters.

### 9.4 Drawing Mode & High-DPI Zoom UI Responsiveness Benchmark (`n = 32` Warm Iterations, Apple Silicon Mac)

Measured via `./build/bglyph-ui-bench` (`build/ui-bench-latest.txt`); the slower of two runs is shown:

| Composition GUI Scenario | UI Frame (`p50` / `p95` / `max`) | Frames `> 16.7 ms` / `> 50 ms` / `> 100 ms` | TTF Rebuilds | WOFF2 Builds | Async Preview Completion (`p50` / `p95` / `max`) |
|---|---:|---:|---:|---:|---:|
| **`C1` Zoom Pan + Verification Background Switch** (reuses the cached TTF; main preview + `2560 px/em` crop) | `0.23` / `0.24` / `0.29 ms` | `0` / `0` / `0` | `0` | `0` | `0.44` / `0.45` / `0.46 ms` |
| **`C2` 32 Rapid Loupe Drags** (`centerEm`, latest wins) | `0.36` / `0.38` / `0.41 ms` | `0` / `0` / `0` | `7` | `0` | Coalesced |
| **`C3` Switching Outputs and Drawing Modes** (all 16 combinations of one word) | `0.37` / `0.42` / `0.51 ms` | `0` / `0` / `0` | `32` | `0` | `0.74` / `2.51` / `4.49 ms` |
| **`C4` 32 Rapid Width Drags on an Overlaid QR Code** (latest wins) | `0.37` / `0.69` / `0.97 ms` | `0` / `0` / `0` | `32` | `0` | Coalesced |

Compared with the version before the 16 combinations, on the same Mac and with both built from source: with 1,000 words, a frame after an edit went from 5.2 to 5.5 ms and the background preview from about 14.8 to 16.2 ms. With 25 words the preview takes 0.0 to 0.6 ms longer. The extra time goes into the "How it changes" pictures, which now exist for every output, and into measuring drawings that are taller than a line. Reading a QR code runs at the lowest priority in the background, one size at a time, and gives way to newer previews.

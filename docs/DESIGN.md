# BloodyGlyphantom Architecture and Implementation Log

## 1. Overview

**BloodyGlyphantom** (`bglyph`) is a bilingual (Japanese and English) desktop GUI application and CLI tool written in **Blood (`v0.0.26`)** for collaboratively authoring static OpenType fonts (`.ttf` and `.woff2`) that react to specific literal words or phrases inside standard text-shaping engines.

All runtime matching and rendering on the end-user / player side happens purely inside standard OpenType shaping engines (Core Text, HarfBuzz, browser engines) via OpenType `GSUB` and `glyf` tables, requiring no custom viewer, script, network access, or runtime configuration.

## 2. Toolchain and Verified Blood `0.0.26` Capabilities

Surveyed against installed `blood 0.0.26 (#26b18274, store vintage #33f2e756)` on `macos-arm64`:

- **`std`**:
  - `cli`: CLI specification and parsing (`std.os.args()`, structured flags/subcommands).
  - `std.json`: RFC 8259 strict parser (`Value`, `Cursor`) and deterministic writer (`Writer`).
  - `std.sys.Fs`: Atomic file replacement (`Fs.write_atomic`), advisory file locking (`Fs.lock_path`, `Fs.Lock`), directory and file I/O, and `std.sys.MemFs` / `std.r#test.TempDir` for hermetic testing.
  - `std.hash.blake3`: Used strictly for non-cryptographic deterministic content revision identifiers (`rev1_<hex>`) over canonical project configuration and referenced asset bytes.
  - `std.Tape`: Built-in property-based testing and fuzzing support (`blood test --fuzz`).
- **First-party Blood packages (`v0.0.26`)**:
  - `brotli` (`0.1.0`, pure Blood): Used by our native Blood WOFF 2.0 encoder and decoder.
  - `image` (`0.1.0`, pure Blood): Used to decode PNG and JPEG assets, composite alpha over white (`image.flatten_rgba`), Lanczos-resize while preserving aspect ratio (`image.resize`), and encode rendered preview PNGs (`image.png_encode`).
  - `ui`, `ui.app`, `ui.desktop` (`0.1.0`): Native GPU-accelerated desktop windowing, IME-safe `ui.TextField` / `SharedDocument` editing, `ui.Window.upload_image` / `replace_image` live font raster preview, native file dialogs, and headless GUI testing (`ui.Window.headless`).
  - `verify` (`0.1.0`, pure Blood): Property-based testing with shrinking (`verify.property`).
- **Difference between `dev` docs and `v0.0.26` release**:
  - `text.font` is present on upstream `dev` after `v0.0.26`, not in the `v0.0.26` package workspace. Accordingly, the entire static TrueType (`sfnt`) parser, validator, `cmap` Format 4/12/14 inspector, `GSUB` compiler and non-destructive table merger, `glyf`/`loca`/`hmtx`/`vmtx`/`hhea`/`maxp`/`head`/`name`/`OS/2`/`post` builder, ISO/IEC 18004 QR matrix & contour compiler, image binarizer & contour merger, and W3C WOFF 2.0 encoder/decoder (including Section 5.1 transformed `glyf`/`loca`) are implemented **directly in pure Blood**.

## 3. External / Native Bridge Justification

Blood owns the entire domain model, schema & semantic validation, revision hashing, proposal/diff/conflict engine, trigger ordering, QR encoding, image processing, contour generation, OpenType TTF/GSUB/WOFF2 compilation, CLI, and GUI. Thin native C bridges (`csrc/bglyph_platform.c`) and optional external verification tools are used strictly for independent shaping, rasterization, and QR decoding:

1. **macOS Core Text & Core Graphics (`csrc/bglyph_platform.c`, `#ifdef __APPLE__`)**:
   - Loads generated TTF/WOFF2 bytes directly in-process via `CTFontManagerCreateFontDescriptorFromData` without installing fonts into the OS.
   - Shapes UTF-8 text runs with `liga` enabled or disabled (`kCTLigatureAttributeName`) and returns exact post-shaping GIDs and glyph advances/positions.
   - Rasterizes shaped text at arbitrary pixel sizes (`64`, `128`, `256`, `512` px, or GUI preview sizes) into RGBA8 buffers for `bglyph preview`, `bglyph verify`, and live GUI preview.
   - On non-macOS platforms (`#else`), compiles cleanly with a portable fallback stub and delegates CLI shaping checks to HarfBuzz (`hb-shape`) when available.
2. **`quirc` (`third_party/quirc/`, ISC License)**:
   - Independent pure-C QR decoder linked in-process to decode rendered glyph bitmaps produced from generated fonts during `bglyph verify` and automated tests. Using `quirc` guarantees encoder/decoder independence (the QR encoder is pure Blood; the verifier's QR decoder is `quirc`) and works identically offline on macOS and Linux.
3. **Optional CLI Verifiers (`hb-shape`, `ots-sanitize`)**:
   - Detected and reported by `bglyph doctor`.
   - When present on `PATH`, `bglyph verify` additionally runs HarfBuzz shaping verification (both natural itemization and forced single-run `--unicodes` / `--script` checks) and OpenType Sanitizer (`ots-sanitize`) validation on generated `.ttf` and `.woff2` files.

## 4. OpenType Compilation Design

- **Non-destructive GID append**: Base font GIDs `0..origNumGlyphs - 1` are never renumbered or deleted, preserving all existing `cmap`, `GPOS` kerning/mark tables, `GDEF`, and existing `GSUB` lookups.
- **Single-pass non-refiring `GSUB` pipeline**:
  1. `Lookup A` (`Type 4` Ligature Substitution): Matches multi-glyph triggers (`len >= 2`), grouped by first GID and sorted strictly by descending component length so longer triggers at the same start position always win. Emits a dedicated intermediate/final GID `M_rule >= origNumGlyphs`.
  2. `Lookup B` (`Type 1` Single Substitution): Matches single-glyph triggers (`len == 1`) on base GIDs (`< origNumGlyphs`), emitting dedicated `M_rule >= origNumGlyphs`. Because `Lookup A` runs first and outputs `>= origNumGlyphs`, multi-char triggers starting with or containing a single-char trigger are never preempted, and `Lookup A` outputs never trigger `Lookup B`.
  3. `Lookup C` (`Type 2` Multiple Substitution for `>= 2` output glyphs, plus `Type 1` for `1`-glyph text/url outputs): Expands `M_rule` for `text` and `url` rules into base-font GIDs. Because `Lookup A` and `Lookup B` have already executed earlier in `LookupList` order, expanded text that contains or equals another trigger never re-fires.
  4. Existing base-font lookups are preserved without rewriting internal subtable offsets by wrapping our prepended lookups in 16-byte `LookupType 7` (`ExtensionSubstFormat1`, 32-bit `extensionOffset`) headers pointing to our new subtables appended after the untouched original `LookupList` slab, while shifting lookup indices cleanly across `FeatureList`, `FeatureVariations` (if v1.1), and Contextual/Chaining Contextual `SubstLookupRecord`s (diagnosing any incompatible structure rather than corrupting existing features). Our lookups are prepended to `liga` across `DFLT`, `latn`, `hani`, `kana`, and all existing `Script` / `LangSys` records. Both `hmtx`/`hhea` and vertical `vmtx`/`vhea` (when present, as in `BIZ UDGothic`) are updated non-destructively.
- **QR and Image Contours**:
  - QR matrices include a 4-module quiet zone on all four sides and project onto pre-rounded shared integer font grid lines (`grid_x[0..=N]`, `grid_y[0..=N]`) so adjacent modules share exact integer edges with zero seam gaps.
  - Horizontally contiguous dark runs are merged per row, and vertically adjacent rows with identical `[x0, x1]` intervals are merged into minimal disjoint clockwise TrueType rectangles.
- **License Preservation**:
  - Generated fonts retain base font `name` IDs `0` (Copyright), `13` (License Description), and `14` (License URL), update derivative family/full/unique/PostScript names, and copy accompanying license notices (`OFL.txt` / `FONT_LICENSE_NOTICE.txt`) to the output directory without applying BloodyGlyphantom's MIT license to generated fonts.

## 5. Empirical Browser Shaping Findings

Testing `ArchiveSeven.woff2` (`2,831,848` bytes, compressed from `4,671,240`-byte `ArchiveSeven.ttf`) on `examples/browser-test/index.html` across both **Apple WebKit (Safari engine)** and **Chromium (Blink + OTS + HarfBuzz)** revealed two important cross-engine OpenType behaviors now surfaced directly in diagnostics and documentation:

1. **Chromium/Blink `UScriptCode` Han-vs-Kana Segmentation (`KANJI_KANA_BLINK_RUN_HINT`)**:
   - macOS Core Text (and Safari/WebKit) keeps mixed Kanji + Kana phrases such as `あなたは誰ですか` in a single Japanese shaping run, so `GSUB` Type 4 + Type 2 fires in Core Text, Safari/WebKit, and single-run `hb-shape`.
   - Chromium/Blink's `RunSegmenter` partitions text by ICU `UScriptCode` before invoking HarfBuzz, splitting `あなたは` (`Hira`) | `誰` (`Hani`) | `ですか` (`Hira`) into three separate `hb_buffer_t` calls. Pure-Kanji triggers (`旧市庁舎`, `閲覧記録`, `旧庁舎平面図`, `第七倉庫`), pure-Kana triggers, and pure-Latin triggers (`warehouse`) fire identically in both Safari/WebKit and Chromium (including live typing inside `<textarea>`), and `quirc` decoded `https://example.com/archive/7` directly from both WebKit and Chromium screenshots.
2. **Large-Font-Size CJK Soft Line-Break Prevention**:
   - When multi-character CJK QR or image triggers are styled at large CSS sizes (`140px`–`220px`) inside narrow containers, browsers compute CJK line-break opportunities before `GSUB` reduces `N` glyphs to `1` glyph. Setting `white-space: nowrap` prevents premature line-wrapping inside the trigger run.

## 6. Implementation Phases & Verification Status

- [x] Phase 0: Toolchain (`blood 0.0.26`), API survey, OpenType `GSUB`/`glyf` table design, `BIZ UDGothic` & `quirc` vendoring.
- [x] Phase 1: Minimal synthetic static TTF generator in Blood (`cmap`, `glyf`, `loca`, `hmtx`, `hhea`, `maxp`, `head`, `name`, `OS/2`, `post`, `GSUB` Type 4/1/2), QR encoder + contour builder, Core Text shaping/rasterizing + `quirc` decode tests.
- [x] Phase 2: Existing static TTF reader/merger (`LookupType 7` Extension preservation + `vmtx`/`vhea` support), W3C WOFF 2.0 encoder & reloader (including Section 5.1 `glyf`/`loca` transform), PNG/JPEG image glyph compiler, bilingual localization (`en`/`ja`), JSON Schema & semantic diagnostics, `doctor` / `init` / `validate` / `build` / `preview` / `verify` CLI commands.
- [x] Phase 3: Human-AI collaborative workflow (`inspect`, deterministic content+asset `revision`, `propose` from file/stdin, `diff`, `--proposal` preview, atomic locked `apply` with `--only` and `--dry-run`, conflict detection exit code `4`, `undo`).
- [x] Phase 4: Native Blood desktop GUI (`ui` / `ui.app` / `ui.desktop`) connected directly to the shared Blood core, live Core Text rendered preview with font-compilation cache reuse, IME-safe `TextField` preedit handling, proposal review & selective trial-build/apply, external change conflict banner preserving unsaved edits, undo/redo, persistent user language setting outside `project.json`, macOS `BloodyGlyphantom.app` bundle builder.
- [x] Phase 5: Full regression test suite (`blood check`, `blood lint` with 0 warnings, `blood test` 16 test suites including `verify.property` PBT, `blood test --fuzz 200`, HarfBuzz `hb-shape` 15.2.0, Chromium OTS, WebKit `allowsContentJavaScript = false` & Chromium WOFF2+CSS browser verification with `quirc` screenshot QR decode), bilingual `README.md` / `README.ja.md`, `docs/AGENT_GUIDE.md`, final spec audit.

## 7. Remaining Future Enhancements (Out of v1 Scope)

- Optional `COLR`/`CPAL` multi-color image glyph output (v1 targets crisp monochrome `glyf` contours).
- OpenType-CFF (`OTTO` / `.otf`), `.ttc` collection unpacking, and vertical writing (`vert`/`vrt2`) substitution pipelines (v1 diagnoses these explicitly and targets horizontal static TrueType `.ttf`).
- Native Linux desktop CI execution (Linux portability guards `#ifdef __APPLE__` and `hb-shape` fallback are implemented in source, but only macOS arm64 has been executed directly in this workspace).

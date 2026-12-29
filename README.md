# BloodyGlyphantom (`bglyph`)

[日本語の説明書はこちら (README.ja.md)](./README.ja.md) | [AI Agent Proposal Guide (docs/AGENT_GUIDE.md)](./docs/AGENT_GUIDE.md) | [Architecture & Design Log (docs/DESIGN.md)](./docs/DESIGN.md)

**BloodyGlyphantom** (`bglyph`) is a bilingual (English and Japanese) desktop application and CLI written in **[Blood](https://blood-lang.org/)** for collaboratively authoring static OpenType fonts (`.ttf` and `.woff2`) that react to specific literal words or phrases.

When a player or reader installs or views a document set in a generated font, normal text renders identically to the base typeface. The moment a registered trigger phrase appears—either typed live or applied to an existing manuscript—the text-shaping engine itself transforms that run into replacement text, a visual URL, a binarized floor-plan or diagram (`glyf` contours compiled from PNG/JPEG), or a scannable QR code.

**Zero runtime dependencies on the player side:** matching and rendering happen entirely inside standard OpenType shaping engines (macOS Core Text, HarfBuzz, Safari/WebKit, Chromium/Blink, Firefox/Gecko). No custom app, JavaScript replacement script, network connection, LLM inference, external asset, or configuration file is needed or distributed to players.

---

## License Policy (Important Distinction)

- **BloodyGlyphantom Tool (`bglyph` source code and binaries):** Released under the **[MIT License](./LICENSE)** (`SPDX-License-Identifier: MIT`). Third-party bundled components retain their respective licenses (`third_party/quirc/LICENSE` under ISC; sample base font `assets/sample/BIZUDGothic-Regular.ttf` under SIL Open Font License 1.1 in `assets/sample/OFL.txt`).
- **Generated Fonts (`.ttf` and `.woff2`):** **Governed by the BASE FONT's license terms—NEVER automatically MIT-licensed.**
  - BloodyGlyphantom preserves the base font's embedded copyright (`name` ID 0), license description (`name` ID 13), and license URL (`name` ID 14) in both TTF and WOFF2 outputs, and attaches required license notices (`OFL.txt` / `FONT_LICENSE_NOTICE.txt`) to the export folder.
  - Before modifying, embedding, or redistributing a generated font, always verify that your base font permits modification and derivative redistribution (and follow any naming rules such as SIL OFL Reserved Font Names). If a base font's license terms are unclear, do **not** assume modification or redistribution is allowed—check the distributor's terms of use or bundled license files. Also verify that you hold rights to any embedded images and text.

---

## Specification & Technical Boundaries

- **Run-level literal substring matching:** OpenType `GSUB` operates within a single text-shaping run (contiguous characters sharing the same font, script itemization, direction, and style). It does not enforce whole-field exact matching or natural-language semantic understanding, and single triggers do not span across line breaks.
- **Underlying Unicode text is unchanged:** `GSUB` substitutes glyph IDs during display shaping only. Copy/paste, full-text search, accessibility screen readers, and DOM inspection still see the original Unicode characters.
- **URLs are visual glyph sequences only:** A `url` rule expands to visual glyphs of the URL string without fetching the network or creating a clickable hyperlink/redirect.
- **Not for secrets or access control:** Anyone with font inspection tools can examine `cmap`, `GSUB`, and `glyf` tables inside distributed `.ttf`/`.woff2` files. Never embed passwords, secret keys, or access-control tokens.

---

## Supported Environments

| Platform / Target | Status | Notes |
|---|---|---|
| macOS arm64 (Apple Silicon) | **Verified** | Full Blood `0.0.26` build, CLI, native GPU GUI (`pkg/ui`), in-process Core Text shaping & rasterization, `quirc` QR decoding, HarfBuzz `hb-shape`, Safari/WebKit (`WKWebView` with `allowsContentJavaScript = false`) & Chromium (`ArchiveSeven.woff2` passing Chromium OTS on zero-JS HTML/CSS page + `quirc` QR decode) verified. |
| Linux (`x86_64` / `aarch64`) | Source-portable design (Unverified in this environment) | Core font compiler, WOFF2 codec, QR encoder/`quirc` decoder, and model/CLI isolate macOS Core Text behind `#ifdef __APPLE__` and use `hb-shape` when Core Text is absent. Not marked verified until executed on a Linux host. |

### Supported Font Formats (v1)

- **Input base font:** Horizontal, standalone static TrueType (`.ttf` with `glyf` and `loca` tables).
- **Explicitly diagnosed as unsupported in v1:** Variable fonts (`fvar`/`gvar`), TrueType Collections (`.ttc`), OpenType-CFF/PostScript outlines (`OTTO`, `CFF `, `CFF2`), and WOFF/WOFF2 containers used as base inputs. Base font files are opened read-only and never modified.
- **Outputs:** Deterministic static `.ttf` and W3C-compliant `.woff2`, accompanied by base-font license notices (excluding `project.json`, manuscripts, proposals, or local paths).

---

## Prerequisites & Build Instructions

1. **Install the pinned Blood toolchain (`v0.0.26`):**
   ```sh
   curl -fsSL https://blood-lang.org/install.sh | sh -s -- --version 0.0.26
   export PATH="$HOME/.blood/bin:$PATH"
   blood --version
   ```
   Requires Xcode Command Line Tools (Clang 16+) on macOS.
2. **Optional verification utilities** (detected automatically by `bglyph doctor`):
   ```sh
   brew install harfbuzz
   ```
3. **Check, lint, test, and build `bglyph`:**
   ```sh
   blood check
   blood lint
   blood test
   blood build bglyph.main -o build/bglyph
   ```
4. **(macOS) Build standalone `BloodyGlyphantom.app` bundle:**
   ```sh
   ./scripts/bundle_macos_app.sh build
   open build/BloodyGlyphantom.app
   ```

---

## Quickest Start: Sample Project to Exported Fonts

### A. Via CLI (Human + AI Collaborative Flow)

```sh
./build/bglyph --lang en --help
./build/bglyph --lang ja --help
./build/bglyph doctor --json

# 1. Initialize the Archive Seven sample project (uses OFL BIZ UDGothic + generated floor plan)
./build/bglyph init archive
cd archive

# 2. Optionally open the desktop GUI in the background while working from the CLI
../build/bglyph gui project.json &

# 3. Inspect current project state and content-based revision hash
../build/bglyph inspect project.json --json
../build/bglyph --lang en validate project.json --json

# 4. Propose, diff, preview, dry-run, and apply changes (changes.example.json is pre-seeded by init)
../build/bglyph propose project.json --changes changes.example.json --out reply.proposal.json --json
../build/bglyph diff project.json --proposal reply.proposal.json --json
../build/bglyph preview project.json --proposal reply.proposal.json --text 'あなたは誰ですか' --out proposed.png
../build/bglyph apply project.json --proposal reply.proposal.json --dry-run --json
../build/bglyph apply project.json --proposal reply.proposal.json --json

# 5. Build TTF + WOFF2 and verify shaping + 64/128/256/512 px rendered QR decoding
../build/bglyph build project.json --format ttf,woff2 --out dist --json
../build/bglyph preview project.json --text '第七倉庫' --size 256 --out qr.png
../build/bglyph --lang ja verify project.json --out dist --json
```

### B. Via Desktop GUI (No Terminal Needed After Launch)

Launch `./build/bglyph gui` (or open `build/BloodyGlyphantom.app`):

1. **Top bar:** Create a **New Sample**, **Open...** an existing `project.json`, **Save** (`Cmd+S`), **Save As...** (`Cmd+Shift+S`), **Undo/Redo** (`Cmd+Z` / `Cmd+Shift+Z`), **Validate**, **Export TTF + WOFF2** (`Cmd+E`), or switch UI language between **English** and **日本語** (persisted in user settings outside the project without losing unsaved edits).
2. **Left pane:** Search rules, add (`Cmd+N`), duplicate, enable/disable, or delete rules, and see warning/error badges at a glance.
3. **Center pane:** Edit the literal trigger and rule output (`text`, `url`, `image` with file picker & binarization threshold slider `0..255`, or `qr` with payload & ECC `L`/`M`/`Q`/`H`), inspect & selectively trial-build/apply `*.proposal.json` items, and click any diagnostic card to jump straight to the affected rule.
4. **Right pane:** Test your font live via Core Text in-process rendering—switch between **Try Phrase** and **Paste Manuscript**, toggle `liga` on/off, adjust pixel size (`18..256 px`), switch light/dark background, or compare side-by-side against the unmodified base font.

### C. Browser Verification (Pure CSS + Local WOFF2, JavaScript Disabled)

Copy `dist/ArchiveSeven.woff2` into `examples/browser-test/ArchiveSeven.woff2` and open `examples/browser-test/index.html` in Safari or Chromium/Chrome—even with JavaScript completely disabled, both static paragraphs and the editable `<textarea>` react purely through `@font-face` OpenType shaping.

---

## CLI Exit Codes & `--json` Contract

When `--json` is passed, `stdout` contains **only** valid JSON (`ok`, `command`, `exitCode`, `revision`, `diagnostics`, `artifacts`, `data`), while logs go to `stderr`. Command names, option flags, JSON keys, diagnostic codes, and exit codes are identical regardless of `--lang en` or `--lang ja`.

| Exit Code | Meaning |
|---|---|
| `0` | Success |
| `2` | Invalid input, JSON Schema violation, or rule/font validation error |
| `3` | Missing required host dependency |
| `4` | Revision conflict (`baseRevision` mismatch or concurrent external edit) |
| `5` | Font compilation, rendering, or post-build verification failure |

---

## Known Limitations

1. **Script run boundaries (CJK + Latin, and Kanji + Kana in Chromium/Blink):**
   - Triggers mixing CJK and ASCII/spaces (e.g. `管理番号A-031`) fire when shaped as a single run, but browsers and rich-text editors split CJK and Latin scripts into separate runs. `bglyph validate` warns (`MIXED_SCRIPT_RUN_WARNING`) and suggests single-script alternatives (e.g. `管理番号Ａー０３１`).
   - Triggers mixing Kanji and Kana (e.g. `あなたは誰ですか`) shape as a single Japanese run in macOS Core Text, Safari/WebKit, and single-run HarfBuzz, whereas Chromium/Blink's `RunSegmenter` (`UScriptCode`) splits Han (`誰`) and Hiragana (`あなたは`, `ですか`) into separate runs. `bglyph validate` emits `KANJI_KANA_BLINK_RUN_HINT` so authors targeting Chromium web browsers can prefer all-Kanji (`旧市庁舎`, `第七倉庫`) or all-Kana (`あなたはだれですか`) triggers.
2. **Large-size CJK CSS wrapping:** When displaying multi-character CJK QR or image triggers at very large CSS sizes (e.g. `140px`–`256px`) inside narrow containers, apply `white-space: nowrap` (as shown in `examples/browser-test/index.html`) so CJK line-breaking does not split the trigger across two lines prior to `GSUB` shaping.
3. **QR minimum display size:** High-density QR payloads require enough rendered pixels per module. `bglyph verify` tests every QR rule from the actual generated font at `64`, `128`, `256`, and `512 px` with `quirc` on black-on-white rendering and reports the measured minimum recommended pixel size (typically `>= 128 px` for URL payloads at ECC `M`).
4. **Normalization & case:** Triggers match literal codepoint/glyph sequences; case (`warehouse` vs `Warehouse`), width, kana script, and NFC/NFD forms are never conflated implicitly. Add explicit separate rules when multiple spellings should react.

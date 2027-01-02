<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./BloodyGlyphantom-Logo-Kit/BloodyGlyphantom-Dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./BloodyGlyphantom-Logo-Kit/BloodyGlyphantom.svg">
    <img alt="BloodyGlyphantom" src="./BloodyGlyphantom-Logo-Kit/BloodyGlyphantom.svg" width="640">
  </picture>
</p>

[日本語の説明書はこちら (README.ja.md)](./README.ja.md) | [Story & ARG Web Embedding Manual (docs/STORY_EMBEDDING_GUIDE.md)](./docs/STORY_EMBEDDING_GUIDE.md) | [AI Agent Proposal Guide (docs/AGENT_GUIDE.md)](./docs/AGENT_GUIDE.md) | [Architecture & Profiling Log (docs/DESIGN.md)](./docs/DESIGN.md)

**BloodyGlyphantom** (`bglyph`) is a bilingual (English and Japanese) native desktop application and CLI written in **[Blood](https://blood-lang.org/)** for collaboratively authoring static OpenType fonts (`.ttf` and `.woff2`) that react to specific literal words or phrases.

When a player or reader installs or views a document set in a generated font, normal text renders identically to the base typeface. The moment a registered trigger phrase appears—either typed live or applied to an existing manuscript—the text-shaping engine itself transforms that run into replacement text, a visual URL, a binarized floor-plan or diagram (`glyf` contours compiled from PNG/JPEG), or a scannable QR code.

**Zero runtime dependencies on the player side:** matching and rendering happen entirely inside standard OpenType shaping engines (macOS Core Text, HarfBuzz, Safari/WebKit, Chromium/Blink, Firefox/Gecko, DirectWrite). No custom app, JavaScript replacement script, network connection, LLM inference, external asset, or configuration file is needed or distributed to players.

---

## License Policy (Important Distinction)

- **BloodyGlyphantom Tool (`bglyph` source code and binaries):** Released under the **[zlib License](./LICENSE)** (`SPDX-License-Identifier: Zlib`). Third-party bundled components retain their respective licenses (`third_party/libsodium/LICENSE` for `libsodium 1.0.20` under ISC; `third_party/quirc/LICENSE` under ISC). **No font is included:** you choose the font to build on.
- **Name and logo:** **Not covered by the zlib License.** You may show them in their original form to write about or link to the app. A modified version that you distribute needs a different name and logo. See the [terms for the name and logo](./BloodyGlyphantom-Logo-Kit/LOGO-TERMS.md).
- **Generated Fonts (`.ttf` and `.woff2`):** **Governed by the BASE FONT's license terms—NEVER automatically zlib-licensed.**
  - BloodyGlyphantom preserves the base font's embedded copyright (`name` ID 0), license description (`name` ID 13), and license URL (`name` ID 14) in both TTF and WOFF2 outputs, and adds the license files (such as `OFL.txt`) and a list of the fonts used (`FONT_LICENSE_NOTICE.txt`) to the export folder. When no license can be found it says so, because it cannot add one (see [Licenses of the fonts](#licenses-of-the-fonts-fontlicenses)).
  - When several fonts are combined, **the terms of every font used apply.** The copyright notices of the added fonts also go into the generated font. Their licenses do not: they are in the files added to the export folder.
  - Before modifying, embedding, or redistributing a generated font, always verify that your base font permits modification and derivative redistribution (and follow any naming rules such as SIL OFL Reserved Font Names). If a base font's license terms are unclear, do **not** assume modification or redistribution is allowed—check the distributor's terms of use or bundled license files. Also verify that you hold rights to any embedded images and text.
- **Embedded File Attachments (`BGAT` table):** **Governed by each attached file's own copyright, license, and usage terms.**
  - Attaching an audio recording, PDF, image, or binary file inside a font does **not** re-license that file under BloodyGlyphantom's zlib License or under the base font's license. Always verify redistribution rights for every attached file independently.

---

## Specification & Technical Boundaries

- **Run-level literal substring matching:** OpenType `GSUB` operates within a single text-shaping run (contiguous characters sharing the same font, script itemization, direction, and style). It does not enforce whole-field exact matching or natural-language semantic understanding, and single triggers do not span across line breaks.
- **Underlying Unicode text is unchanged:** `GSUB` substitutes glyph IDs during display shaping only. Copy/paste, full-text search, accessibility screen readers, and DOM inspection still see the original Unicode characters.
- **URLs are visual glyph sequences only:** A `url` rule expands to visual glyphs of the URL string without fetching the network or creating a clickable hyperlink/redirect.
- **Display triggers and decryption passphrases are completely independent:**
  - OpenType `rules[].input` triggers control visual glyph shaping only (`cmap`/`GSUB`/`glyf` remain public inside the font so standard text editors can render ligatures with zero decryption, extraction, or playback), and `attachments[].ruleIds` is strictly an authoring-time editorial association—never used to auto-fill, infer, sync, or substitute passphrases.
  - Attachments with `"protection": "none"` (`BGAT` v1 when all attachments are unprotected) are openly readable without a passphrase.
  - Attachments with `"protection": "passphrase"` (`BGAT` v2) independently authenticate and encrypt each protected item's stored filename, plaintext length, original SHA-256, and file bytes using `libsodium 1.0.20` (`Argon2id13` key derivation + `XChaCha20-Poly1305` AEAD).
  - **Scope & practical security boundaries:** Protection applies to embedded payloads inside distributed `.ttf`/`.woff2` files—**source assets and `project.json` inside your working project folder remain plaintext**. Public table metadata (`id`, item count, ciphertext length, public KDF/AEAD parameters, and display rule triggers) remains visible; use neutral IDs such as `item-01` and never write secret answers into attachment IDs or display triggers. `BGAT` v2 authenticates individual protected entries rather than preventing attachment removal or whole-font modification. Short words or clues easily guessed from a work have limited brute-force strength, and **forgotten passphrases cannot be recovered** from distributed fonts.

---

## Supported Environments & Verification Scope

Continuous integration (`.github/workflows/ci.yml`) builds and verifies `bglyph` natively across all three desktop operating systems on pinned **Blood `0.0.30`**:

| Platform / Target | CI Runner | Verified Scope | Notes |
|---|---|---|---|
| **macOS ARM64** (Apple Silicon) | `macos-15` | `blood check/lint/test`, CLI E2E, GUI state & async worker coalescing tests, native Cocoa/Metal `.app` + CLI build, onscreen `--smoke-first-frame` GPU window launch, in-process **Core Text** shaping & rasterization, `hb-shape`, `quirc` QR decoding (`64..512 px`), Safari/WebKit & Chromium WOFF2+CSS verification. | Full local + CI verification, including onscreen GPU first-frame launch (`--smoke-first-frame`) and `BloodyGlyphantom.app`. |
| **Linux x86_64** | `ubuntu-24.04` | `blood check/lint/test`, CLI E2E, GUI state & async worker tests, native Wayland/X11 + `wgpu-native` v29 binary link, Xvfb/Lavapipe `--smoke-first-frame` window launch & preview texture upload, in-process **FreeType + HarfBuzz** shaping & rasterization, `hb-shape` CLI check, `quirc` QR decoding (`64..512 px`). | Live human Japanese OS IME candidate-window composition is not exercised in headless CI. |
| **Windows x64** | `windows-2025` | `blood check/lint/test`, CLI E2E (including UTF-8 paths with spaces and Japanese characters), GUI state & async worker tests, native Win32/D3D12/DirectWrite `bglyph.exe` link (zero external DLLs), Win32/D3D12 WARP `--smoke-first-frame` window launch & preview texture upload, external **`hb-shape.exe`** + pure-Blood TrueType `glyf` outline rasterizer, `quirc` QR decoding (`64..512 px`). | Blood `0.0.30` Windows target is experimental; font preview rasterization uses `hb-shape.exe` on `PATH` + pure-Blood `glyf` scanline rasterization (`inProcessPreview: false`). |

### Supported Font Formats (v1)

- **Input base font:** Horizontal, standalone static TrueType (`.ttf` with `glyf` and `loca` tables).
- **Fonts to combine:** Fonts used for a group of characters or for one word must be of the same kind.
- **Explicitly diagnosed as unsupported in v1:** Variable fonts (`fvar`/`gvar`), TrueType Collections (`.ttc`), OpenType-CFF/PostScript outlines (`OTTO`, `CFF `, `CFF2`), and WOFF/WOFF2 containers used as base inputs. Base font files are opened read-only and never modified.
- **Outputs:** Deterministic static `.ttf` and W3C-compliant `.woff2`, accompanied by base-font license notices (excluding `project.json`, manuscripts, proposals, or local paths).

---

## GitHub Actions CI & Prebuilt Artifacts

### Triggering GitHub Actions

The workflow at [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs automatically on:
- Every `push` to `main`
- Every `pull_request` targeting `main`
- Manual **`workflow_dispatch`** from the repository's **Actions → CI → Run workflow** button on GitHub

Each OS job downloads the official Blood `0.0.30` release archive, verifies its SHA-256 checksum, runs `blood check`, `blood lint`, `blood test`, builds the native binary, runs isolated CLI & JSON contract verification (including proposal revision conflicts and `quirc` QR decoding of `第七倉庫`), extracts the packaged artifact outside the repository to re-verify standalone execution, and uploads OS/CPU-specific release archives:

- `bglyph-macos-arm64` → contains `bglyph-macos-arm64.tar.gz` (`bglyph` CLI + `BloodyGlyphantom.app` + sample assets + licenses)
- `bglyph-linux-x86_64` → contains `bglyph-linux-x86_64.tar.gz` (`bglyph` CLI/GUI + `lib/libwgpu_native.so` + sample assets + licenses)
- `bglyph-windows-x86_64` → contains `bglyph-windows-x86_64.zip` (`bglyph.exe` + sample assets + licenses)

### Downloading, Extracting, and Running CI Artifacts

Note: GitHub's artifact download UI wraps uploaded files in an outer `.zip` container. Unpack the outer `.zip` first, then extract the inner archive on macOS/Linux so executable permissions (`+x`) are preserved:

#### macOS ARM64
```sh
unzip bglyph-macos-arm64.zip
tar -xzf bglyph-macos-arm64.tar.gz
cd bglyph-macos-arm64

# If macOS Gatekeeper quarantined the downloaded archive:
xattr -dr com.apple.quarantine ./bglyph ./BloodyGlyphantom.app 2>/dev/null || true

./bglyph --version
./bglyph init ./my-archive --font ./my-font.ttf   # the .ttf to build on
./bglyph build ./my-archive/project.json --out ./my-archive/dist
open ./BloodyGlyphantom.app
```

#### Linux x86_64
```sh
unzip bglyph-linux-x86_64.zip
tar -xzf bglyph-linux-x86_64.tar.gz
cd bglyph-linux-x86_64

export LD_LIBRARY_PATH="$PWD/lib:${LD_LIBRARY_PATH:-}"
./bglyph --version
./bglyph init ./my-archive --font ./my-font.ttf   # the .ttf to build on
./bglyph build ./my-archive/project.json --out ./my-archive/dist
./bglyph gui ./my-archive/project.json
```

#### Windows x64 (PowerShell 7)
```powershell
# Note: GitHub's artifact download gives bglyph-windows-x86_64.zip (containing bglyph-windows-x86_64.zip or extracted folder)
Expand-Archive -Path .\bglyph-windows-x86_64.zip -DestinationPath .\unpacked -Force
# If nested zip is present inside .\unpacked:
if (Test-Path .\unpacked\bglyph-windows-x86_64.zip) {
  Expand-Archive -Path .\unpacked\bglyph-windows-x86_64.zip -DestinationPath .\unpacked -Force
}
cd .\unpacked\bglyph-windows-x86_64

.\bglyph.exe --version
.\bglyph.exe init .\my-archive --font .\my-font.ttf   # the .ttf to build on
.\bglyph.exe build .\my-archive\project.json --out .\my-archive\dist
# Optional: place HarfBuzz hb-shape.exe on PATH for 'bglyph.exe verify' / 'preview'
.\bglyph.exe gui .\my-archive\project.json
```

---

## Building from Source

1. **Install the pinned Blood toolchain (`v0.0.30`):**
   - **macOS / Linux:**
     ```sh
     curl -fsSL https://blood-lang.org/install.sh | sh -s -- --version 0.0.30
     export PATH="$HOME/.blood/bin:$PATH"
     blood --version
     ```
     - **macOS:** Xcode Command Line Tools 16.3+ (`brew install harfbuzz` optional for extra CLI cross-checks).
     - **Linux (`ubuntu-24.04`):** Clang 19+ (`BLOOD_CC=clang-19`), `lld-19`, `libwayland-dev`, `libxkbcommon-dev`, `libxcb1-dev`, `libxcb-randr0-dev`, `libfreetype-dev`, `libharfbuzz-dev`, `libharfbuzz-bin`, `libfontconfig1-dev`, `libdbus-1-dev`, `libvulkan-dev`, and `wgpu-native` v29 installed under `/usr/local` (see `.github/workflows/ci.yml`).
   - **Windows x64:** Install `blood-0.0.30-windows-x86_64.zip` via the official `install.ps1` script (preserving sealed `std-store` read-only attributes and `.blood-proof-mtimes`), initialize Visual Studio 2022 `Enter-VsDevShell -Arch amd64` (MSVC x64 + Windows 11 SDK) and LLVM Clang 19+ at `C:\Program Files\LLVM\bin` (`BLOOD_WIN_DIRECT_LLD=1`), and place `hb-shape.exe` on `PATH` for shaping verification.
2. **Check, lint, test, and build `bglyph`:**
   ```sh
   python3 scripts/fetch_example_font.py   # gets the font of the tests and examples (once)
   blood check
   blood lint
   blood test
   blood build bglyph.main -o build/bglyph
   ```
   The tests, the benchmark and the projects in `examples/` use BIZ UDGothic, which is not part of this repository. The script downloads one fixed version from the Google Fonts repository into `examples/assets/`, which Git ignores, and checks its SHA-256.
3. **(macOS) Build standalone `BloodyGlyphantom.app` bundle:**
   ```sh
   ./scripts/bundle_macos_app.sh build
   open build/BloodyGlyphantom.app
   ```
4. **Run the UI responsiveness benchmark suite (`5`, `100`, and `1,000` rules):**
   ```sh
   blood build bglyph.ui_bench.main -o build/bglyph-ui-bench
   ./build/bglyph-ui-bench
   ```

---

## Quickest Start: Sample Project to Exported Fonts

### A. Via CLI (Human + AI Collaborative Flow)

```sh
./build/bglyph --lang en --help
./build/bglyph --lang ja --help
./build/bglyph doctor --json

# 1. Initialize the Archive Seven sample project (a copy of the chosen font + generated floor plan)
./build/bglyph init archive --font examples/assets/BIZUDGothic-Regular.ttf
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

### B. Via Desktop GUI (Instant Non-Blocking Live Preview)

Launch `./build/bglyph gui` (or open `build/BloodyGlyphantom.app`) and follow the four steps across the top. You can click any step at any time (`Cmd+1`–`Cmd+4`).

1. **Base Font:** Choose the `.ttf` to build on and name your font. No font is included; if you have none that works, this step links to free Japanese fonts that may be changed and passed on. You can enter words before choosing a font, but the preview and the export need one. **+ Add Font...** takes one group of characters, such as Latin letters or kana, **from another font**; **Adjust** sets their size and height. Each font shows which license is added for it. If none was found, choose one with **Choose a file...**, or check **Not needed (e.g. my own font)**. **New Project...**, **Save As...** (`Cmd+Shift+S`) and the **Autosave** switch are here too.
2. **Words:** Pick or add a word on the left (`Cmd+N`), choose what it turns into in the middle (**Text**, **URL**, **Image** or **QR**), and watch the result on the right as you edit. A line under the word tells you if it will not react in some environments. Any number of words can turn into the same thing: **type one and press Enter to make it a chip**, click a chip to change it, and press **×** to remove it. The preview and the splits follow the chip you select. A **Text** can have several lines: press Enter or **+ Add a line**. For Text and URL, **Typeface** gives the output of this word a font of its own. **More settings** holds the rule ID, QR error correction and proposal import; **Try other inputs** holds passages, similar words, the `liga` switch, custom backgrounds and the comparison with the original font.
3. **Hidden Files (optional):** Put any files inside the font, with or without a passphrase.
4. **Export:** Check the list, use **Fix →** to jump to anything that needs attention, then export (`Cmd+E`). You can keep editing while it runs.

The top bar has **Undo / Redo** (`Cmd+Z` / `Cmd+Shift+Z`), **Open...**, **Save** (`Cmd+S`), **Extract Hidden Files** (choose an exported font and take out the files hidden in it), the light/dark theme and the **EN / 日本語** switch. **Autosave** is on unless you switch it off in step 1:

- **A project that has a file** is saved about a second after your last change, also when you quit, open or create another one. Use **Undo** to go back. If another program changed the file in the meantime, nothing is overwritten and the app asks what to do.
- **A project that was never saved** is kept as a draft and is open again the next time you start the app, even after a crash. It stays a draft until you press **Save** and choose a place. Opening or creating another project asks whether to save it first.

With Autosave off, the app asks about unsaved changes whenever you quit, open or create a project.

The draft, and the pictures, fonts and hidden files added to it, are in `unsaved/` next to the settings file (on macOS `~/Library/Application Support/BloodyGlyphantom/unsaved/`; a second window uses `unsaved-2/`). Saving copies the files in use to the place you choose and removes the draft.

In windows narrower than 1020 pt, **Edit** and **Preview** become tabs.

The preview compiles the real font in the background (zero WOFF2 compression; only the latest request is kept while you type or drag), and lists of 1,000+ words stay smooth.


### C. Browser Verification (Pure CSS + Local WOFF2, JavaScript Disabled)

Copy `dist/ArchiveSeven.woff2` into `examples/browser-test/ArchiveSeven.woff2` and open `examples/browser-test/index.html` in Safari or Chromium/Chrome—even with JavaScript completely disabled, both static paragraphs and the editable `<textarea>` react purely through `@font-face` OpenType shaping.

---

## Outputs × Drawing Modes (4 × 4 = 16 Combinations, Schema v3 / v4)

**What appears** (text, URL, image, QR code) and **how it is drawn** (as is, split, overlay, hidden in text) are separate choices. All 16 combinations work with the font alone: no JavaScript, network access, or external images.

![All 16 combinations. Rows: text, URL, image, QR code. Columns: as is, split, overlay, hidden in text](./docs/images/output-modes.png)

| | As is (nothing to set) | Split (`slices`) | Overlay (`overlay`) | Hidden in text (`reveal`) |
|---|---|---|---|---|
| **Text (`text`)** | v1 | v4 | v4 | v4 |
| **URL (`url`)** | v1 | v4 | v4 | v4 |
| **Image (`image`)** | v1 | v3 | v3 (v4 with `algorithm`) | v3 |
| **QR code (`qr`)** | v1 | v4 | v4 | v4 |

v1 to v4 is the `schemaVersion` a combination needs. It is only raised when needed, so existing projects are read and saved in their own version. [`examples/06-all-sixteen.json`](./examples/06-all-sixteen.json) has all 16 in one font.

**Several words for the same output (`alsoInputs`)**

An output can have any number of words, and each of them shows the same thing. The output is stored in the font once (words that are split differently add their own pieces), so more words hardly make it larger.

```json
{
  "id": "city-hall",
  "enabled": true,
  "input": "旧市庁舎",
  "alsoInputs": [
    { "input": "市役所" },
    { "input": "本庁舎", "segments": ["本", "庁舎"] }
  ],
  "output": {
    "type": "qr",
    "value": "https://example.com/archive/7",
    "composition": { "mode": "slices", "segments": ["旧市", "庁舎"] }
  }
}
```

Further words go into `alsoInputs` and need `schemaVersion: 5`. Without `segments`, a split that goes together with the other words is chosen. **Hidden in text** needs a place (`centerEm`) for each word. A rule with one word keeps its format and version.

**Combining fonts (`font.parts`, `outputFont`)**

Characters of other fonts can be put into the base font. The result is one font.

```json
{
  "schemaVersion": 6,
  "font": {
    "family": "Archive Mix",
    "base": "assets/base.ttf",
    "parts": [
      { "characters": "latin", "font": "assets/hand.ttf", "scale": 1.1, "shiftEm": 0.02 },
      { "characters": "missing", "font": "assets/wide.ttf" }
    ]
  },
  "rules": [
    {
      "id": "city-hall",
      "enabled": true,
      "input": "旧市庁舎",
      "outputFont": "assets/hand-bold.ttf",
      "output": { "type": "text", "value": "地下二階を調べてください。" }
    }
  ]
}
```

- **By group of characters (`font.parts`):** `characters` is `latin` (letters and digits), `kana`, `kanji`, `symbols`, or `missing` (whatever the base font lacks). Each may be used once. Characters the added font does not have stay as they are in the base font.
- **By word (`outputFont`):** used only for the text or URL of that rule, not for images and QR codes. Characters it lacks are shown in the project's font.
- **Size and position:** `scale` is 0.5 to 2 (1 if left out), and `shiftEm` moves the characters up by -0.5 to 0.5 (0 if left out). Fonts with different units per em are brought to the same size.
- **Not carried over:** kerning, ligatures, and hinting of the added fonts.
- **One font comes out:** you can mix in a bold font, but the bold button of a word processor does not switch to it.

Using either needs `schemaVersion: 6`. Other projects keep their format and version.

#### Licenses of the fonts (`font.licenses`)

An export adds the license of every font used. It is looked for in this order:

1. **What was decided:** a chosen file, or that none is needed.
2. **A file beside the font:** `OFL.txt`, `LICENSE.txt`, `LICENSE`, or `FONT_LICENSE.txt`, or one of these with the name of the font in front (`hand-OFL.txt`). A file with the copyright notice of somebody else is not used.
3. **What the font says:** if it says that it is under the SIL OFL 1.1, the full text is added with the copyright notice of the font.

If there is nothing, the GUI shows a yellow note and the CLI a warning (`FONT_LICENSE_UNKNOWN`). You can export all the same. What you decide is stored in `project.json`, which then needs `schemaVersion: 6` too.

```json
"font": {
  "family": "Archive Mix",
  "base": "assets/BIZUDGothic-Regular.ttf",
  "licenses": [
    { "font": "assets/hand.ttf", "file": "assets/licenses/terms.txt" },
    { "font": "assets/my-own.ttf", "notNeeded": true }
  ]
}
```

- **Files:** `.txt`, `.md`, `.pdf`, or a file without an ending such as `LICENSE`, up to 10 MB and inside the project folder. The GUI copies the file you choose to `assets/licenses/`.
- **Names:** the license of the base font keeps its name. Those of other fonts get the name of the font in front.
- **Adding a license is not permission:** a font whose terms forbid changing or redistributing it cannot be shared this way either. `bglyph` does not judge that, so read the terms yourself.

**Two ways to share a drawing out between the overlay layers (`algorithm`)**

- **Dots (`halftone`):** the default for text, URLs, and images. Each layer alone is an even 50% pattern; together the difference in darkness shows the drawing.
- **Pieces (`partition`):** every dark cell goes to exactly one of the two layers. Together they are the original drawing. **QR codes always use this** and take no `polarity`, because a code made of dots cannot be read. Text, URLs, and images can use it too.

![An overlaid QR code. From left: 旧市庁舎 alone, B2 alone, 旧市庁舎B2, 旧市庁舎B3](./docs/images/qr-layers.png)

From left: `旧市庁舎` alone, `B2` alone, `旧市庁舎B2`, and `旧市庁舎B3`. Only `旧市庁舎B2` can be read.

```json
{
  "id": "qr-overlay",
  "enabled": true,
  "input": "旧市庁舎B2",
  "output": {
    "type": "qr",
    "value": "https://example.com/archive/7",
    "ecc": "M",
    "composition": { "mode": "overlay", "algorithm": "partition", "segments": ["旧市庁舎", "B2"], "seed": 217015, "widthEm": 1.0 }
  }
}
```

**Checking that codes can be read:** `verify` draws the finished TTF and WOFF2 at 64, 128, 256, 512, and 1024 px, both typed in one go and with each part drawn separately, and decodes the QR code from those pictures. It also tries each part alone, the parts in reverse, with a space between them, and with a similar word. If one overlay layer can be read alone, it suggests a `seed` that avoids that.

```sh
./build/bglyph build examples/06-all-sixteen.json --format ttf,woff2 --out dist/sixteen --json
./build/bglyph verify examples/06-all-sixteen.json --out dist/sixteen --json
python3 scripts/check_output_modes.py ./build/bglyph --pictures dist/pictures   # builds and verifies the 16 one by one
```

### Reacting Part by Part

Standard OpenType ligatures only fire when the entire trigger stays inside a single text-shaping run. When a browser or OS text editor splits runs at Kanji/Kana boundaries (`最後の通報` → `最後 | の | 通報`), CJK/Latin boundaries (`旧市庁舎B2` → `旧市庁舎 | B2`), or symbol/Latin boundaries (`■REC` → `■ | REC`), BloodyGlyphantom offers **four drawing modes**, compiled into standard static `.ttf` and `.woff2` fonts with **zero JavaScript or custom runtime**. The details below use an image as the example; text, URLs, and QR codes work the same way:

| GUI Label (Japanese / English) | `composition.mode` | Single Segment Alone | All Segments Together |
|---|---|---|---|
| **そのまま / As is** | *(omitted — default)* | Original base-font characters | Replaces the full trigger within one shaping run |
| **分割 / Split** | `"slices"` | Displays that segment's image slice | Adjacent slices join seamlessly into one image |
| **重ねる / Overlay** | `"overlay"` | Displays a 50%-coverage dot plane (`halftone`) or scattered pieces (`partition`) | Contrast reveals the drawing, or the pieces complete it |
| **文字に隠す / Hidden in text** | `"reveal"` | Preserves original glyph shape on target background (optional advance tweak) | Final segment projects a background-colored `COLR` v0 stencil onto an earlier glyph's dark stroke |

Sample projects for every mode are included in [`examples/`](./examples/):
- [`examples/01-slices.json`](./examples/01-slices.json) — `最後の通報` (`["最後", "の", "通報"]`, `weights: [34, 32, 34]`, cassette `assets/tape.png`)
- [`examples/02-overlay.json`](./examples/02-overlay.json) — `旧市庁舎B2` (`["旧市庁舎", "B2"]`, `seed: 217015`, `polarity: "light-on-dark"`, `widthEm: 1.875`, digits `assets/031.png`)
- [`examples/03-reveal.json`](./examples/03-reveal.json) — `最後の通報` (`["最後", "の", "通報"]`, `advanceAdjustEm: [-0.0625, -0.0625, 0]`, `centerEm: [0.9453125, 0.431640625]`, `widthEm: 0.046875`, `inkColor: "#FFFFFF"`)
- [`examples/04-etch.json`](./examples/04-etch.json) — `■REC` (`["■", "REC"]`, `advanceAdjustEm: [0, 0]`, zero-kerning large cassette etched inside `■`)
- [`examples/05-custom-keyhole.json`](./examples/05-custom-keyhole.json) — Custom user-asset project (`assets/keyhole.png`) combining `slices`, `overlay`, `reveal`, and a scannable `qr` rule in a single font.
- [`examples/06-all-sixteen.json`](./examples/06-all-sixteen.json) — All 16 combinations in one font (`schemaVersion: 4`).

### 1. Configuration Examples

Projects without `output.composition` remain `schemaVersion: 1` (or `2` when using attachment passphrase protection). Adding `output.composition` to an image upgrades `project.json` to `schemaVersion: 3`; adding it to text, a URL, or a QR code, or naming an `algorithm`, upgrades it to `schemaVersion: 4`; giving a rule several words (`alsoInputs`) upgrades it to `schemaVersion: 5` (retaining all v2 attachment protection rules while preventing older v1/v2 tools from silently ignoring composition fields):

```json
{
  "schemaVersion": 3,
  "font": { "family": "Composition Reveal", "base": "assets/BIZUDGothic-Regular.ttf" },
  "rules": [
    {
      "id": "03-reveal",
      "enabled": true,
      "input": "最後の通報",
      "output": {
        "type": "image",
        "path": "assets/tape.png",
        "threshold": 144,
        "composition": {
          "mode": "reveal",
          "segments": ["最後", "の", "通報"],
          "advanceAdjustEm": [-0.0625, -0.0625, 0],
          "centerEm": [0.9453125, 0.431640625],
          "widthEm": 0.046875,
          "inkColor": "#FFFFFF"
        }
      }
    }
  ],
  "attachments": []
}
```

- **① `slices`:** `{"mode": "slices", "segments": ["最後", "の", "通報"], "weights": [34, 32, 34]}` (`2+` segments; omit `weights` for equal weights).
- **② `overlay`:** `{"mode": "overlay", "segments": ["旧市庁舎", "B2"], "seed": 217015, "polarity": "light-on-dark", "widthEm": 1.875}` (`2` segments; `"light-on-dark"` or `"dark-on-light"`).

### 2. Authoring in the Desktop GUI (`bglyph gui`)

1. In **2. Words**, choose what **It turns into** (**Text**, **URL**, **Image** or **QR code**) and **How it appears** (**As is**, **Split**, **Overlay** or **Hidden in text**). Switching one keeps the other, and brings back what you entered before. For an image, the preview uses a sample picture until you pick a file; exporting needs your own image.
   - For a **QR code**, the editor works out from which size it can be read, and says how to fix it when it cannot.
2. **Where to split the word:** Click between characters to add or remove a split, or click **Suggest** to see a split based on script boundaries. Nothing changes until you click **Use This**. If the word is already split as recommended, the app just says so. With several words, the suggestion also changes how the other words are split if that is what it takes for all of them to go together.
3. **Adjust it:**
   - **Split (`slices`):** Set the width of each part, or click **Make Equal**.
   - **Overlay (`overlay`):** Choose how it is shared out (**Dots** or **Pieces**; QR codes always use pieces), change the pattern number (`seed`) or click **Try Another Pattern**, set the tone (`light-on-dark` / `dark-on-light`, dots only) and the width (`widthEm`).
   - **Hidden in text (`reveal`):** Click **Place Automatically**, or drag inside the magnifier on the right. Fine-tune left/right and down/up (`centerEm`), size (`widthEm`), picture color (`inkColor`) and letter spacing (`advanceAdjustEm`). **Reset to 0** leaves ordinary text spacing untouched. Letter spacing uses `liga`-only alternate glyphs, so turning `liga` off restores the original shapes and widths.
4. **Check it in the preview (no TTF rebuild):**
   - Under **Try other inputs**, compare **Whole**, **In parts** (each part shaped separately, as browsers that split the word do), **One part** and **Similar** (near-miss words, or your own `|`-separated test).
   - Switch the background with the color chips, or type any `#RRGGBB` under **Try other inputs**. This never changes the `inkColor` stored in the font.

### 3. CLI & AI Agent Commands

```sh
./build/bglyph validate examples/03-reveal.json --json
./build/bglyph inspect examples/03-reveal.json --json
./build/bglyph build examples/03-reveal.json --format ttf,woff2 --out dist/reveal --json

# Natural shaping vs explicit independent segment shaping:
./build/bglyph preview examples/03-reveal.json --text '最後の通報' --run-mode natural --size 128 --bg light --out natural.png --json
./build/bglyph preview examples/03-reveal.json --text '最後の通報' --segments-json '["最後","の","通報"]' --size 128 --bg light --out split.png --json

# High-DPI bounded vector zoom crop (up to 2560 px/em) on target vs near-miss control:
./build/bglyph preview examples/03-reveal.json --text '最後の通報' --segments-json '["最後","の","通報"]' --zoom-rule 03-reveal --zoom-em-px 2560 --bg '#FFFFFF' --out reveal-zoom.png --json
./build/bglyph preview examples/03-reveal.json --text '最後を通報' --segments-json '["最後","を","通報"]' --zoom-rule 03-reveal --zoom-em-px 2560 --bg '#FFFFFF' --out control-zoom.png --json

# Post-build verification across TTF & WOFF2 (isolated ink preservation, advance deltas, COLR v0 stencil diff):
./build/bglyph verify examples/03-reveal.json --out dist/reveal --json
```

For pure-CSS browser comparison (zero `<script>` tags—natural text, explicit `display: inline-block` split `<span>` boxes, near-misses, CSS background switches, `liga` off toggle, and `1600px` vector zoom viewports), build the example WOFF2 files and open [`examples/composition-browser/index.html`](./examples/composition-browser/index.html).

### 4. Operational Boundaries & Caveats of Multi-Segment Composition

- **No cross-run full-phrase match guarantee:** Each segment substitutes locally inside its own shaping run. Independent runs cannot verify whether neighboring runs match the rest of the trigger.
- **Single-character & common-word side effects:** Assigning a slice (`①`) or dot plane (`②`) to a high-frequency character like `"の"` replaces `"の"` everywhere in prose (e.g. `"私の名前"`). Mode `③ reveal` preserves the base glyph outline on preceding segments, though non-zero `advanceAdjustEm` alters spacing immediately after `"の"` when `liga` is enabled (use `advanceAdjustEm: [0, ...]` as in `examples/04-etch.json` for zero spacing impact).
- **Partial matches & false positives:** In `③ reveal`, the final segment (`"通報"` or `"REC"`) always emits its zero-advance background-colored stencil at a fixed negative offset. If another dark stroke happens to occupy that offset—for example, inserting a halfwidth space (`"最後 の通報"`, shifting the stencil onto `"後"`) or placing `"●"` before `"REC"` (`"●REC"`, unlike hollow `"□REC"`)—the stencil becomes partially or fully visible.
- **Background color, `letter-spacing`, line breaks, font fallback, paint order, clipping, and `COLR` v0 support:**
  - `③ reveal` uses an opaque `COLR` v0 + `CPAL` v0 color (`inkColor`, e.g. `#FFFFFF`), **not** alpha erasure. On non-matching backgrounds (`#FAF7F2`, `#888888`, `#181A1F`), the stencil is visible even on standalone `"通報"` or near-misses; conversely, if foreground text is also `#FFFFFF` on dark mode, white-on-white hides the stencil.
  - Non-zero CSS `letter-spacing` / tracking, line wraps between segments, font fallback across segments, `overflow: hidden` containers clipping negative left overhangs, non-standard paint order, or renderers without `COLR` v0 support will offset or hide the effect. (On non-`COLR` viewers, `bglyph` emits an empty base `glyf` contour for the stencil glyph so base characters remain clean rather than drawing a black rectangle.)
- **Texts of several lines:** Letters keep their size, and the lines after the first hang below the word. **Leave one empty line below the word for each of them** (the app shows how many), or they overlap the text that is there. Some apps cut off what reaches below a line. A text that follows on the same line starts after the widest line. Only **Hidden in text** stays inside its character and needs no room. Line breaks in pasted text become spaces. In `project.json`, write `\n` in `value`.
- **Several words for one output:** In **Split** and **Overlay**, a part has to stand for the same piece in every word. `庁舎` (庁|舎) and `市庁` (市|庁), for example, need `庁` for different pieces and do not go together. This is an error that names both words: move a split or remove one of them. **As is** has no such limit. A short word also reacts inside a longer one: with `市庁` listed, it changes while you are still typing `旧市庁舎`.
- **Splitting, overlaying, or hiding text and URLs:** Characters are set one by one with the outlines and advance widths of the base font. GPOS kerning and scripts that join or reorder characters are not applied. A long line gets coarse in an overlay (`OVERLAY_TEXT_TOO_FINE`): shorten it or use **Split**. A drawing too complex for one glyph is an error (`DRAWING_TOO_COMPLEX`, `DRAWING_TOO_LARGE`), never cut short.
- **Size of a dotted overlay:** when the dots get finer than the pixels of the screen, the two layers no longer line up and it looks like static. For small text or low-resolution screens, make the text larger, raise `widthEm`, or set `algorithm` to `partition`.
- **Seams in a split drawing:** at some zoom levels a hairline can show where a drawing is cut. It comes from edge smoothing on the screen; nothing is missing.
- **When a QR code can be read:** Show it dark on a light background. On a dark background it is inverted, which many readers do not accept. A hidden code needs a wide black character such as `■`; `□` or thin strokes are not enough. The checks use the built-in reader (`quirc`), so try a real phone before publishing.
- **Visual typography only:** Never rely on multi-segment glyph composition to hide confidential data or gate attachment unlocking (use `BGAT` v2 passphrase protection for cryptographic confidentiality).

---

## Embedded Font File Attachments & Per-Attachment Passphrase Protection (`BGAT` v1 / v2)

BloodyGlyphantom can embed multiple arbitrary files (`.wav`, `.pdf`, `.txt`, `.bin`, `.png`, extensionless files, 0-byte files, arbitrary binary bytes) directly inside a single `.ttf` or `.woff2` font file (`BGAT` custom OpenType table) without altering text shaping or glyph rendering, with **optional per-attachment passphrase protection (`BGAT` v2)**.

- **Complete independence from display triggers:** Suppose a single `.ttf` or `.woff2` embeds:
  - `item-01` (`通報記録.wav`, associated with rule `"最後の通報"` → cassette diagram, protected by passphrase **A**)
  - `item-02` (`調査報告書.pdf`, associated with the same `"最後の通報"` rule, protected by passphrase **B**)
  - `item-03` (`案内.txt`, no linked rule, unprotected `"none"`)
  Typing `"最後の通報"` in a normal text editor shapes the cassette ligature glyph as usual without triggering decryption, extraction, or audio playback. A recipient with **only** the font file can immediately extract `item-03` with no passphrase, extract `item-01` using only **A** (without needing **B** or touching `item-02`; using **A** on `item-02` fails authentication), protect unlinked items, or explicitly assign the same passphrase to multiple items (one item's input is never auto-tried against other items).
- **Backward-compatible table selection:** `0` attachments omits `BGAT`; all `"none"` emits deterministic **`BGAT` v1** (`version = 1`); one or more `"passphrase"` items emits **`BGAT` v2** (`version = 2`), hiding the stored filename, plaintext length, original SHA-256, and file payload inside per-item authenticated ciphertext (`Argon2id13` + `XChaCha20-Poly1305`).

### 1. Shortest Guide for Creators

#### Option A: Embed unprotected or protected attachments from a project (`project.json` + CLI or GUI)

Legacy `schemaVersion: 1` projects continue working unchanged (`"protection"` defaults to `"none"`). Enabling passphrase protection on any attachment upgrades `project.json` to `schemaVersion: 2`, where every attachment explicitly declares `"protection": "none"` or `"protection": "passphrase"` (**only policy is saved—passphrases are never stored in `project.json`, proposals, history, or logs, and files inside your working project folder remain plaintext**):

```json
{
  "schemaVersion": 2,
  "font": { "family": "Archive Seven", "base": "assets/base.ttf" },
  "rules": [
    {
      "id": "call-sign",
      "enabled": true,
      "input": "最後の通報",
      "output": { "type": "image", "path": "assets/tape.png", "threshold": 144 }
    }
  ],
  "attachments": [
    {
      "id": "item-01",
      "path": "assets/attachments/call.wav",
      "name": "通報記録.wav",
      "ruleIds": ["call-sign"],
      "protection": "passphrase"
    },
    {
      "id": "item-02",
      "path": "assets/attachments/report.pdf",
      "name": "調査報告書.pdf",
      "ruleIds": ["call-sign"],
      "protection": "passphrase"
    },
    {
      "id": "item-03",
      "path": "assets/attachments/readme.txt",
      "name": "案内.txt",
      "protection": "none"
    }
  ]
}
```

```sh
# Interactive TTY (prompts with echo disabled + confirmation for each protected ID):
./build/bglyph build project.json --format ttf,woff2 --out dist
./build/bglyph verify project.json --out dist

# Non-interactive automation via --passphrases-stdin UTF-8 JSON pipe ("new" for build, "current" for verify):
cat << 'EOF' | ./build/bglyph build project.json --format ttf,woff2 --out dist --passphrases-stdin --json
{"item-01":{"new":"午前零時のカセット"},"item-02":{"new":"第七調査室の封蝋"}}
EOF

cat << 'EOF' | ./build/bglyph verify project.json --out dist --passphrases-stdin --json
{"item-01":{"current":"午前零時のカセット"},"item-02":{"current":"第七調査室の封蝋"}}
EOF
```

In `bglyph gui`, open **3. Hidden Files**, add a file and turn on **Lock with a passphrase**. This is separate from the word that shows the image. For a newly auto-named item, the app suggests a neutral public ID such as `item-01`; it never renames an ID you chose. At **4. Export**, click **Set Passphrases and Export**: a dialog asks for each passphrase twice and shows whether they match. The export builds `BGAT` once for both `.ttf` and `.woff2`, reloads both files from disk, and decrypts the new items to check them byte for byte before finishing.

#### Option B: Add, protect, re-key, unprotect, replace, or remove attachments on a standalone `.ttf` or `.woff2`

```sh
# Interactive TTY (no passphrases on the command line; echo is suppressed automatically):
./build/bglyph attachments add base.ttf --id item-01 --file call.wav --name "通報記録.wav" --protect --out first.ttf
./build/bglyph attachments add first.ttf --id item-02 --file report.pdf --name "調査報告書.pdf" --protect --out second.ttf
./build/bglyph attachments add second.ttf --id item-03 --file readme.txt --name "案内.txt" --out archive.ttf

# Replace a protected item (verifies current passphrase, re-encrypts item-01, leaves item-02 untouched without needing B)
./build/bglyph attachments replace archive.ttf --id item-01 --file revised.wav --out revised.ttf

# Change passphrase (verifies current passphrase, re-encrypts into a new output font; original font is unchanged)
./build/bglyph attachments change-passphrase archive.ttf --id item-01 --out changed.ttf

# Unprotect (authenticates current passphrase, writes a new font with item-01 stored in plaintext; emits BGAT v1 if last protected item is unlocked)
./build/bglyph attachments unprotect changed.ttf --id item-01 --out unlocked.ttf

# Protect an existing unprotected item (or remove an ID by explicit Save-As)
./build/bglyph attachments protect unlocked.ttf --id item-01 --out relocked.ttf
./build/bglyph attachments remove relocked.ttf --id item-02 --out trimmed.ttf
```

In the desktop GUI, click **Extract Hidden Files** (**Extract Files** in windows narrower than 1020 pt) in the top bar and choose any `.ttf` or `.woff2`. Protected items open as **Locked** with no prompt up front. For the selected file you can use **Set Passphrase...**, **Change Passphrase...**, **Remove Passphrase...** (which warns that the new font will contain the file unencrypted), **Replace File...** and **Remove**, then **Save Modified Font As...**. Locked files you did not touch are kept as they are, without asking for their passphrases.

### 2. Shortest Guide for Recipients (Font File Only)

#### Via CLI (in an empty directory with only `ArchiveSeven.ttf` or `ArchiveSeven.woff2`)

```sh
# 1. List public index metadata (no passphrase needed; protected items show id, protection, and ciphertext length only)
./bglyph attachments list ArchiveSeven.ttf --json

# 2. Extract an unprotected item immediately (no passphrase prompt)
./bglyph attachments extract ArchiveSeven.ttf --id item-03 --out-dir ./public-files

# 3. Extract or cryptographically verify a specific protected item (prompts only for that ID's passphrase)
./bglyph attachments extract ArchiveSeven.ttf --id item-01 --out-dir ./recordings
./bglyph attachments verify ArchiveSeven.ttf --id item-02

# Non-interactive extraction via --passphrases-stdin:
printf '%s' '{"item-01":{"current":"午前零時のカセット"}}' \
  | ./bglyph attachments extract ArchiveSeven.ttf --id item-01 --out-dir ./recordings --passphrases-stdin --json
```

When extracting multiple IDs or `--all`, `bglyph` authenticates every selected item and checks all post-decryption filenames for collisions **before** committing any file—if any passphrase is missing or wrong, a filename collides, or the operation is cancelled, **zero plaintext files are committed**.

#### Via Native Desktop GUI (no terminal required)

1. Launch `BloodyGlyphantom.app` (or `./bglyph gui ArchiveSeven.ttf` / `./bglyph gui ArchiveSeven.woff2`).
2. Protected items appear immediately as **Locked** (showing only public ID, protection mode, and ciphertext size—never fake filenames or hashes), alongside **No passphrase** and **Checked** badges.
3. Select only the item(s) you want (e.g. `item-03` requires no passphrase; selecting `item-01` prompts only for `item-01` in a masked, Japanese-IME-compatible passphrase modal with show/hide toggle), review the destination folder, and confirm extraction. One-off authentication applies strictly to the active operation and is wiped immediately afterward (a **Checked** badge never bypasses passphrase entry on subsequent actions).

#### Via Web Browser Only — No App Installation ([`docs/STORY_EMBEDDING_GUIDE.md`](./docs/STORY_EMBEDDING_GUIDE.md) / [`examples/browser-unlocker/`](./examples/browser-unlocker/README.md))

For players who do not have `bglyph` installed—or for creators who want to embed an in-universe archive terminal directly inside a story website—see the step-by-step **[Story & ARG Web Embedding Manual (`docs/STORY_EMBEDDING_GUIDE.md`)](./docs/STORY_EMBEDDING_GUIDE.md)** and open [`examples/browser-unlocker/index.html`](./examples/browser-unlocker/index.html) in any modern browser (works offline via `file://` or static hosting with zero external CDNs and zero server communication), or include [`examples/browser-unlocker/bgat-unlocker.js`](./examples/browser-unlocker/bgat-unlocker.js) (`BgatUnlocker.inspectFont` / `BgatUnlocker.extractAttachment`) in your own webpage to inspect and unlock `.ttf` and `.woff2` attachments locally via Web Worker `Argon2id` + `XChaCha20-Poly1305`.

### 3. Passphrase Rules, Safety Limits, and Third-Party Tools

- **Passphrase normalization & limits:** Supports Japanese and English words/sentences, spaces, and symbols. Every input path normalizes to **Unicode NFC** UTF-8 without trimming leading/trailing whitespace, folding ASCII case, or folding fullwidth/halfwidth forms. Empty passphrases are rejected (`EMPTY_PASSPHRASE`), and inputs over **`1,024` UTF-8 bytes** (after NFC) are rejected without truncation (`PASSPHRASE_TOO_LONG`). No CLI flags, environment variables, or project files are accepted for secret passphrases (`--json` or non-TTY invocations without `--passphrases-stdin` fail immediately with `PASSPHRASE_REQUIRED` and the target ID).
- **Supported container formats:** Standalone static TrueType `.ttf` and `bglyph`-compatible `.woff2`. Standalone attachment operations do not recompile glyphs or `GSUB` and do not require Core Text, `hb-shape`, or a GUI display. Modifying a font with an OpenType `DSIG` table strips the invalidated signature and emits `DSIG_STRIPPED`. Unrelated custom tables (such as `BGSA`/`BGSX`) are preserved untouched.
- **Default untrusted input & KDF limits (and environment overrides):**
  - Max SFNT tables: `256` (`BGLYPH_MAX_SFNT_TABLES`)
  - Max attachments per font: `256` (`BGLYPH_MAX_ATTACHMENTS`)
  - Max `BGAT` JSON index size: `1 MiB` (`BGLYPH_MAX_BGAT_INDEX_BYTES`)
  - Max single attachment plaintext size: `64 MiB` (`BGLYPH_MAX_SINGLE_ATTACHMENT_BYTES`, plus `317`-byte `BGP2`+AEAD ciphertext envelope margin)
  - Max total attachments plaintext size: `256 MiB` (`BGLYPH_MAX_TOTAL_ATTACHMENT_BYTES`)
  - Max WOFF2 decompressed total size: `512 MiB` (`BGLYPH_MAX_WOFF2_DECOMPRESSED_BYTES`)
  - Pinned Argon2id13 output parameters: `ops = 2`, `memKib = 65536` (`64 MiB`), `parallelism = 1`; untrusted font KDF ceilings default to `ops <= 6` (`BGLYPH_MAX_KDF_OPS`, hard cap `16`) and `memKib <= 262144` (`256 MiB`, `BGLYPH_MAX_KDF_MEM_KIB`, hard cap `512 MiB`) with serialized derivation concurrency (`1`).
- **Stored filename & extraction protections:** Stored names (both public `"none"` and decrypted `"passphrase"` names) must be single filenames (no slashes, backslashes, `..`, drive letters, NTFS alternate data streams, control characters, trailing spaces/dots, Windows reserved device names `CON`/`NUL`/`COM1`–`COM9`/`LPT1`–`LPT9`, or case / Unicode NFC-NFD collisions). Extraction writes strictly to direct children of `--out-dir`, refuses symlink/junction traversal and existing-file overwrites, verifies every selected payload before committing, and rolls back cleanly on error or cancellation.
- **Third-party font subsetters (`fontTools`):** Tools such as `pyftsubset` drop unknown custom tables by default. To preserve `BGAT` when subsetting, pass `--no-subset-tables+=BGAT` (or `--passthrough-tables`), and always run `bglyph attachments verify <final.ttf|final.woff2>` on the final artifact before redistribution.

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

1. **Script run boundaries across browsers and Windows / Linux desktop text editors:**

   | Trigger Pattern | macOS Standalone (TextEdit / Pages / Safari) | Chrome / Edge Standalone (Pure CSS `@font-face`) | Windows / Linux Editors Standalone (Notepad / Word / GNOME / Kate / VS Code) | Web + `bglyph-shaper.js` |
   |---|---|---|---|---|
   | **Single-script** (`旧市庁舎` / `あなたはだれですか` / `アーカイブ` / `warehouse` / `room-404`) | **OK (Fires)** | **OK (Fires)** | **OK (Fires)** | **OK (Fires)** |
   | **Kanji + Kana mix** (`あなたは誰ですか`) | **OK (Fires)** | **Fails** (split by Blink) | **Fails** (split by DirectWrite / Pango / Qt) | **OK (Fires)** |
   | **CJK + Latin / space mix** (`管理番号A-031` / `管理番号Ａー０３１`) | **Fails** (split at script/space boundary) | **Fails** (split at script/space boundary) | **Fails** (split at script/space boundary) | **OK (Fires)** |

   - **Why Windows and Linux desktop text editors also split mixed triggers:** Windows DirectWrite / Uniscribe (Notepad, WordPad, Word), Linux GTK/Pango and Qt layout engines (GNOME Text Editor, gedit, LibreOffice, Kate—even though they invoke HarfBuzz underneath), and Electron editors (VS Code, Obsidian) segment text by Unicode Script property (`Han`, `Hiragana`, `Katakana`, `Latin`) *before* `GSUB` shaping. Note that fullwidth Latin letters (`Ａ–Ｚ`) also carry the Unicode `Latin` script tag and therefore split against CJK, whereas `Common` characters like `ー` (`U+30FC`), fullwidth digits `０–９`, or `-` inherit the surrounding run. When distributing a `.ttf` for players to type directly inside desktop text editors across Windows, Linux, and macOS, choose single-script triggers: all-Kanji (`旧市庁舎`, `管理番号零三一`), all-Hiragana (`あなたはだれですか`), all-Katakana (`アーカイブ`), or all-Latin (`warehouse`, `room-404`). Both the desktop GUI and `bglyph validate` (`KANJI_KANA_BLINK_RUN_HINT` / `MIXED_SCRIPT_RUN_WARNING`) display per-rule environment badges automatically.
   - **Web / ARG unified single-run solution:** On web pages, including the zero-dependency [`examples/browser-unlocker/bglyph-shaper.js`](./examples/browser-unlocker/bglyph-shaper.js) helper (documented in [`docs/STORY_EMBEDDING_GUIDE.md`](./docs/STORY_EMBEDDING_GUIDE.md) Recipe E) evaluates `cmap`, `GSUB`, `glyf`, and `COLR` v0 / `CPAL` v0 directly from the `.woff2` / `.ttf` binary as a single unified run per line and renders matched spans as baseline-aligned inline `<svg>`, firing both mixed CJK + ASCII (`管理番号A-031`) and Kanji + Kana (`あなたは誰ですか`) triggers identically across Chrome, Edge, Safari, and Firefox on every OS without hardcoding triggers in HTML or JavaScript.
   - **Font-only multi-run composition alternative (zero JS):** When you need pure font-only rendering across split runs (`最後 | の | 通報`, `旧市庁舎 | B2`, `■ | REC`) without any JavaScript helper, use the **Split, Overlay, or Hidden in text** modes (`slices`, `overlay`, `reveal`, for text, URLs, images, and QR codes; see section above and [`examples/composition-browser/index.html`](./examples/composition-browser/index.html)), keeping in mind its per-segment local substitution trade-offs.
2. **Large-size CJK CSS wrapping:** When displaying multi-character CJK QR or image triggers at very large CSS sizes (e.g. `140px`–`256px`) inside narrow containers, apply `white-space: nowrap` (as shown in `examples/browser-test/index.html`) so CJK line-breaking does not split the trigger across two lines prior to `GSUB` shaping.
3. **QR minimum display size:** High-density QR payloads require enough rendered pixels per module. `bglyph verify` tests every QR rule from the actual generated font at `64`, `128`, `256`, `512`, and `1024 px` with `quirc` on black-on-white rendering and reports the measured minimum recommended pixel size (typically `>= 128 px` for URL payloads at ECC `M`).
4. **Normalization & case:** Triggers match literal codepoint/glyph sequences; case (`warehouse` vs `Warehouse`), width, kana script, and NFC/NFD forms are never conflated implicitly. Add explicit separate rules when multiple spellings should react.

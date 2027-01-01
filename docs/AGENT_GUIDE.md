# AI Coding Agent Collaboration Guide for BloodyGlyphantom (`bglyph`)

BloodyGlyphantom uses a single source of truth on disk: UTF-8 `project.json` plus project-relative assets (such as `assets/base.ttf` and `assets/plan.png`). No API keys, cloud sync, or proprietary database are involved.

Any local coding agent can inspect the project, propose rule additions/updates/removals safely anchored to a content `revision`, render PNG previews through the real compiled font, and hand the validated `*.proposal.json` to a human creator (in `bglyph gui` or via `bglyph apply`).

---

## 1. Machine Contract

- Always pass `--json` when invoking `bglyph` programmatically.
  - `stdout` is strictly a single RFC 8259 JSON object:
    ```json
    {
      "ok": true,
      "command": "inspect",
      "exitCode": 0,
      "revision": "rev1_...",
      "diagnostics": [],
      "artifacts": [],
      "data": {}
    }
    ```
  - Diagnostic objects have stable English keys and codes regardless of `--lang`:
    `{"severity": "error|warning|info", "code": "UPPER_SNAKE_CODE", "ruleId": "...", "field": "...", "message": "...", "suggestion": "..."}`.
- **Exit codes:**
  - `0`: Success
  - `2`: Schema or validation error (fix the reported `diagnostics` and retry)
  - `3`: Missing host dependency (run `bglyph doctor --json`)
  - `4`: Revision conflict (`baseRevision` is stale because `project.json` or a referenced asset changed on disk; re-run `inspect` and rebase)
  - `5`: Font build or post-build verification failure

---

### Starting a project

No font is included. `bglyph init <directory> --font <font.ttf> --json` makes a sample project on a copy of the given font and takes the license beside it along. Without `--font`, or with a font that cannot be used, it exits with `2` (`MISSING_OPTION`, `INIT_FONT_UNUSABLE`) and writes nothing. Ask the human which font to use, because its license decides what may be done with the result.

A project saved in the editor before a font was chosen has `"font": {"base": ""}`. `validate` and `build` report `BASE_FONT_NOT_CHOSEN` for it.

---

## 2. Step-by-Step Non-Interactive Agent Workflow

### Step 1: Read current rules and `revision`

```sh
bglyph inspect project.json --json
```

Extract top-level `.revision` (for example `"rev1_8a4c..."`). This BLAKE3 digest hashes canonical `project.json` (including `attachments`) **and** the exact bytes of every referenced asset (`font.base`, all `image.path` files, and all `attachments[i].path` files).

### Step 2: Generate a proposal via stdin (`--changes -`) or file

Never overwrite `project.json` directly when collaborating with a human editor who may have `bglyph gui` open. Instead, pipe a `ChangeRequest` JSON (`schemaVersion: 1`) into `bglyph propose`:

```sh
cat << 'EOF' | bglyph propose project.json --changes - --out agent-update.proposal.json --json
{
  "schemaVersion": 1,
  "baseRevision": "rev1_REPLACE_WITH_INSPECT_REVISION",
  "operations": [
    {
      "op": "update",
      "id": "basement",
      "set": {
        "output": {
          "type": "text",
          "value": "地下二階。七番の扉です。"
        }
      }
    },
    {
      "op": "add",
      "rule": {
        "id": "call-sign",
        "enabled": true,
        "input": "最後の通報",
        "output": {
          "type": "image",
          "path": "assets/tape.png",
          "threshold": 144
        }
      }
    },
    {
      "op": "add_attachment",
      "attachment": {
        "id": "call",
        "path": "assets/attachments/call.wav",
        "name": "通報記録.wav",
        "ruleIds": ["call-sign"]
      }
    },
    {
      "op": "add_attachment",
      "attachment": {
        "id": "notes",
        "path": "assets/attachments/notes.bin",
        "name": "notes.bin"
      }
    }
  ]
}
EOF
```

Supported operations in `operations` (attachment operations are explicitly distinct from glyph-rule operations):
- **Rule operations:**
  - `{"op": "add", "rule": { "id": "...", "enabled": true, "input": "...", "output": { ... } }}`
  - `{"op": "update", "id": "<existing-rule-id>", "set": { "enabled"?: bool, "input"?: str, "output"?: { ... } }}` (omitted fields in `set` are preserved)
  - `{"op": "remove", "id": "<existing-rule-id>"}` (if any attachments reference `<existing-rule-id>` in `ruleIds`, removing the rule unlinks that ID from `ruleIds`—shown as an `update_attachment` diff entry—without deleting the attachment itself)
- **Attachment operations:**
  - `{"op": "add_attachment", "attachment": { "id": "item-01", "path": "assets/attachments/...", "name": "...", "ruleIds"?: ["..."], "protection"?: "none" | "passphrase" }, "expectedSha256"?: "<64-lower-hex>"}`
  - `{"op": "update_attachment", "id": "<existing-att-id>", "set": { "path"?: "...", "name"?: "...", "ruleIds"?: ["..."], "protection"?: "none" | "passphrase" }, "expectedSha256"?: "<64-lower-hex>"}` (omitting `"protection"` in `set` preserves the existing attachment's protection mode)
  - `{"op": "remove_attachment", "id": "<existing-att-id>"}`

Notes on `schemaVersion: 2`, protection policy proposals, and `expectedSha256` conflict protection:
- **Agents propose protection *policy* only—never passphrases or keys:**
  - Setting `"protection": "passphrase"` requires `"schemaVersion": 2` on the `ChangeRequest` (and upgrades the generated `*.proposal.json` and applied `project.json` to `"schemaVersion": 2` so legacy v1 parsers reject them rather than ignoring protection fields).
  - Attempting to place any secret field (`"passphrase"`, `"passphrases"`, `"password"`, `"secret"`, `"key"`, `"decryptionKey"`, `"encryptionKey"`, etc.) anywhere in `project.json`, `ChangeRequest`, or `Proposal` JSON fails immediately with `FORBIDDEN_SECRET_FIELD` (without echoing the secret value). Actual passphrases are entered directly by the user at export time (or piped via `--passphrases-stdin` in authorized automation) and are never part of `.revision`.
  - Removing protection (`"passphrase" -> "none"`) is surfaced prominently in `diff` with `"protectionRemoved": true` and warning diagnostic `ATTACHMENT_PROTECTION_REMOVED`.
  - Use neutral attachment IDs such as `item-01`, `item-02` for protected items because `id` remains visible in the public `BGAT` v2 index, and never infer or copy `rules[].input` triggers as passphrases (display triggers and decryption passphrases are completely independent).
- `bglyph propose` never copies external files or extracts attachments; referenced `attachment.path` files must already reside inside the project directory as safe relative paths.
- At `propose` time, `bglyph` hashes each added/updated attachment file with SHA-256 and stamps `"expectedSha256"` into the generated `*.proposal.json`.
- At `diff` and `apply` time, `bglyph` re-verifies both `baseRevision` and every operation's `"expectedSha256"`. If a newly proposed attachment file was replaced in-place on disk after `propose`, `apply` refuses with exit code `4` (`ATTACHMENT_ASSET_CONFLICT`).

Supported `output` shapes:
- `{"type": "text", "value": "Replacement text"}`
  Put `\n` in `value` for several lines: `"First line\nSecond line"` (any schema version, every drawing mode; empty lines at the end are ignored). The letters keep their size, the first line stays on the line of the trigger, and the others hang below it, over whatever is written there. Leave as many empty lines below the trigger as `rulePlans[].blankLinesNeeded` says (one per extra line; more when an overlay's `widthEm` enlarges the text; none for `reveal`). `TEXT_LINES_BELOW` (info) repeats the number. A `url` must be one line (`URL_HAS_LINE_BREAK`).
- `{"type": "url", "value": "https://example.com/path"}` (visual glyphs only)
- `{"type": "image", "path": "assets/diagram.png", "threshold": 144}` (PNG or JPEG, relative path inside project, `threshold` in `0..255`; standard single-run ligature when `"composition"` is omitted)
- Any of the four with `"composition": { ... }`: the output (`type`) and the drawing mode (`composition.mode`) are independent, so all 4 × 4 combinations are valid. Leave `"composition"` out for the standard single-run ligature. **Text, URL, and QR code with `"composition"`, and any `"algorithm"`, require `"schemaVersion": 4`** (`INVALID_COMPOSITION`, `SCHEMA_OVERLAY_ALGORITHM_REQUIRES_V4`). Never write `"mode": "standard"`.
- `{"type": "image", "path": "assets/tape.png", "threshold": 144, "composition": { ... }}` (**requires `"schemaVersion": 3`** or `4` on `Project`, `ChangeRequest`, and `Proposal`; legacy v1/v2 files containing `"composition"` fail closed with `SCHEMA_COMPOSITION_REQUIRES_V3`):
  1. **Image slices (`"slices"`, `N >= 2` segments):**
     `{"mode": "slices", "segments": ["最後", "の", "通報"], "weights": [34, 32, 34]}` (`"weights"` optional positive numbers; `"segments"` must concatenate verbatim to `rule.input` without inserting/trimming spaces or splitting inside combining mark / ZWJ sequences; zero-width slices fail with `ZERO_WIDTH_SLICE`).
  2. **Pattern overlay (`"overlay"`, `2` segments):**
     `{"mode": "overlay", "segments": ["旧市庁舎", "B2"], "seed": 217015, "polarity": "light-on-dark", "widthEm": 1.875}` (`"polarity"` in `"light-on-dark" | "dark-on-light"`, `"seed"` in `0..4294967295`, optional positive `"widthEm"`).
     `"algorithm"` (v4) chooses how the drawing is shared out: `"halftone"` (dots, the default for text, URL, and image) or `"partition"` (every dark cell goes to exactly one layer, the default and only choice for `qr`). `partition` takes no `"polarity"`:
     `{"type": "qr", "value": "https://example.com/archive/7", "ecc": "M", "composition": {"mode": "overlay", "algorithm": "partition", "segments": ["旧市庁舎", "B2"], "seed": 217015, "widthEm": 1.0}}`
  3. **In-glyph reveal (`"reveal"`, `N >= 2` segments):**
     `{"mode": "reveal", "segments": ["最後", "の", "通報"], "advanceAdjustEm": [-0.0625, -0.0625, 0], "centerEm": [0.9453125, 0.431640625], "widthEm": 0.046875, "inkColor": "#FFFFFF"}` (`advanceAdjustEm.length == segments.length`, `advanceAdjustEm[N - 1] == 0`, `inkColor` uppercase/lowercase `#RRGGBB`; note `"key"` is a forbidden secret property name so the mode is always `"reveal"`).
- `{"type": "qr", "value": "https://example.com/path", "ecc": "M"}` (`ecc` in `"L"`, `"M"`, `"Q"`, `"H"`)

A `reveal` rule for a QR code needs a wide black character in an earlier segment (such as `■`), `"advanceAdjustEm": [0, 0]`, and a light `"inkColor"`. Working examples of all 16 combinations are in `examples/06-all-sixteen.json`.

**Several words for one output:** a rule may list further triggers in `"alsoInputs"` next to `"input"` (**requires `"schemaVersion": 5`**, else `SCHEMA_ALSO_INPUTS_REQUIRES_V5`). Prefer this to copying a rule: the output is stored once and edited once.

```json
{ "id": "city-hall", "enabled": true, "input": "旧市庁舎",
  "alsoInputs": [{ "input": "市役所" }, { "input": "町役場", "segments": ["町", "役場"], "weights": [1, 2] }],
  "output": { "type": "text", "value": "...", "composition": { "mode": "slices", "segments": ["旧市", "庁舎"] } } }
```

- `output.composition.segments` splits `"input"`; each further word has its own optional `"segments"`. Leave them out and a split that goes together with the other words is chosen. `"weights"` (slices) and `"advanceAdjustEm"` (reveal) need `"segments"` of the same word. A `reveal` needs `"centerEm"` for every word and may set `"widthEm"`. Everything else (`seed`, `algorithm`, `polarity`, `inkColor`, ...) is shared.
- In one rule, a part must stand for the same piece in every word (`"weights"` move the cuts, so words that share a part need the same weights), and no part may be the beginning of what another word continues with (`市|役所` beside `市役|場`). Otherwise `SEGMENT_CONFLICT` names both words. A word listed twice gives `REPEATED_WORD` (warning) and is ignored the second time.
- `update` operations take `"set": { "alsoInputs": [...] }`, which replaces the whole list; `[]` leaves only `"input"`. When an update changes the drawing mode without it, the words stay and lose their old splits.

**Other fonts:** the settings below **require `"schemaVersion": 6`** (else `SCHEMA_FONT_MIX_REQUIRES_V6`) and name files inside the project folder; fonts have to be plain static `.ttf` files.

- `"outputFont": "assets/hand.ttf"` on a rule, next to `"output"`, draws only that rule's text or URL with the font. In an `update`, `"set": { "outputFont": "..." }` sets it, and `null` or `""` goes back to the project's font. Characters the font lacks come from the project's font, and `OUTPUT_FONT_LACKS_CHARACTERS` (info) lists them. Images and QR codes ignore it.
- `font.parts[]` in `project.json` takes groups of characters from other fonts: `{"characters": "latin", "font": "assets/hand.ttf", "scale": 1.1, "shiftEm": 0.02}`. `characters` is `latin`, `kana`, `kanji`, `symbols`, or `missing`, each at most once; `scale` is `0.5..2` and `shiftEm` `-0.5..0.5` (`INVALID_FONT_PART`). Change requests cannot edit it; ask the person who owns the project.
- `font.licenses[]` in `project.json` says which license goes along with a font, when none is found or another is wanted: `{"font": "assets/hand.ttf", "file": "assets/licenses/terms.txt"}`, or `{"font": "assets/my-own.ttf", "notNeeded": true}`. Exactly one of the two, once per font (`INVALID_FONT_LICENSE`). Change requests cannot edit it. Never set `notNeeded` on your own: only the user knows whether the font is theirs.
- `inspect --json` shows in `data.fontLicenses[]` where the license of each font comes from (`source`: `chosen`, `notNeeded`, `beside`, `ofl`, `chosenMissing`, `unknown`) and the `files` an export writes for it. `validate`, `inspect`, and `build` warn with `FONT_LICENSE_UNKNOWN` or `FONT_LICENSE_NOT_FOUND`; pass these on to the user. They do not stop an export.
- `inspect --json` and `build --json` list the added fonts in `data.otherFonts[]`. The exported font is bound by the terms of all of them.

Do not raise `"schemaVersion"` unless the change needs it. Applying a v4 proposal to an older project upgrades the project; an older version is never written over v4 content.

### Multi-Segment Diagnostics (v3 / v4), `rulePlans`, `compositionChecks`, and `preview` Flags

- `inspect --json`, `validate --json`, and `build --json` expose `data.schemaVersion` (`1` to `6`) and per-rule `data.rulePlans[]` (`outputKind`, `drawingMode`, `overlayAlgorithm`, `qrModules`, `qrModuleUnits`, `blankLinesNeeded` (only when above 0), `wordIndex` (which word of the rule, only for further words), ordered segments, effective GID substitutions, adjusted advances, local placement coordinates, `COLR` v0 palette colors, and shared/conflicting segment diagnostics such as `SEGMENT_CONFLICT`, `DUPLICATE_SEGMENT_ROLE_IN_RULE`, `SEGMENT_SHARED`, `SINGLE_CHAR_SEGMENT_COLLATERAL`).
- `verify --json` exposes `data.rendererBackend` (`"coretext"`, `"freetype-harfbuzz"`, or `"hb-shape+glyf-raster"`), `data.inProcessPreview`, and `data.compositionChecks[]` (reporting TTF vs WOFF2 split-segment shaping parity, `liga=off` base restoration, per-segment isolated ink preservation vs advance delta separately, and actual rendered pixel verification).
- `verify --json` also exposes `data.qrChecks[]` for every word that shows a QR code: `input`, `drawingMode`, `status`, `recommendedMinPx`, `px64` to `px1024`, `readings[]` (`px`, `ttfJoined`, `woff2Joined`, `ttfSplit`, `woff2Split`), `partialInputs[]` (each part alone, reversed, spaced, and a similar word, each with `reads`), and `suggestedSeed` when one overlay layer can be read alone.
- Drawing diagnostics: `DRAWING_TOO_COMPLEX`, `DRAWING_TOO_LARGE`, `DRAWING_BLANK`, `DRAWING_NEEDS_SHAPING`, `OVERLAY_TEXT_TOO_FINE`, `REVEAL_NOT_COVERED`, `REVEAL_QR_NOT_COVERED`, `REVEAL_QR_LOW_CONTRAST`, `INVALID_OVERLAY_ALGORITHM`. Each names the `ruleId` and how to fix it.
- `preview` supports explicit multi-run and high-DPI zoom inspection without mutating `project.json`:
  ```sh
  bglyph preview examples/03-reveal.json --text '最後の通報' --run-mode natural --size 128 --bg light --out natural.png --json
  bglyph preview examples/03-reveal.json --text '最後の通報' --segments-json '["最後","の","通報"]' --size 128 --bg '#FFFFFF' --out split.png --json
  bglyph preview examples/03-reveal.json --text '最後を通報' --segments-json '["最後","を","通報"]' --zoom-rule 03-reveal --zoom-em-px 2560 --bg '#FFFFFF' --out control-zoom.png --json
  ```
  (`--segments-json` must concatenate verbatim to `--text` or exits with code `2` `SEGMENT_TEXT_MISMATCH`; `--size` stays bounded to `12..1024` while `--zoom-em-px` supports `64..2560` inside a bounded `<= 1024x1024` zoom viewport via `--zoom-rule` or `--zoom-center-em <x,y> --zoom-width-em <w> --zoom-height-em <h>`.)

### Step 3: Diff and visually preview the proposal without mutating `project.json`

```sh
bglyph diff project.json --proposal agent-update.proposal.json --json
bglyph preview project.json --proposal agent-update.proposal.json --text 'あなたは誰ですか' --size 72 --out preview-reply.png --json
```

### Step 4: Dry-run or apply (when authorized)

- If a human is reviewing in `bglyph gui`, stop after writing `*.proposal.json` in the project directory: the user can click **Check Folder Again** in the **AI / CLI Proposals** panel, toggle individual operations, click **Preview Selected**, and click **Apply Selected**.
- If asked to apply via CLI, always run `--dry-run` first, then apply (and use `bglyph undo project.json --json` if an immediate rollback is requested):

```sh
bglyph apply project.json --proposal agent-update.proposal.json --dry-run --json
bglyph apply project.json --proposal agent-update.proposal.json --json
```

If `apply` exits with code `4` (`REVISION_CONFLICT` or `ATTACHMENT_ASSET_CONFLICT`), do **not** force-write `project.json`; re-run `bglyph inspect project.json --json`, reconcile with the user's newer changes, and create a fresh proposal.

While somebody works in `bglyph gui`, autosave writes `project.json` about a second after each change, so its `revision` can change between `inspect` and `apply`. The editor loads what `apply` writes by itself.

---

## 3. Standalone Font Attachment CLI & `--passphrases-stdin` Automation (`bglyph attachments`)

Agents and automated pipelines can inspect, verify, extract, and non-destructively edit both unprotected (`BGAT` v1/v2 `"none"`) and passphrase-protected (`BGAT` v2 `"passphrase"`) attachments directly on standalone `.ttf` and `.woff2` files without any `project.json`.

- **No interactive prompts under `--json` or non-TTY:** When a protected attachment requires a passphrase and `--passphrases-stdin` is omitted, `bglyph` immediately returns exit code `2` with diagnostic `PASSPHRASE_REQUIRED` and `ruleId: "<attachment-id>"`.
- **Single-pipe `--passphrases-stdin` contract:** Pass a single UTF-8 JSON object on `stdin` mapping target attachment IDs to `{"new": "..."}` (for `build`, `add --protect`, `protect`), `{"current": "..."}` (for `verify`, `extract`, `unprotect`, `replace` on protected items), or `{"current": "...", "new": "..."}` (for `change-passphrase`). Extra/unused IDs, duplicate keys, wrong roles, empty strings (`EMPTY_PASSPHRASE`), or values over `1,024` UTF-8 bytes after Unicode NFC (`PASSPHRASE_TOO_LONG`) are rejected without quoting secret values. Raw binary contents or Base64 payloads are **never** emitted to `stdout` or `stderr`.

### Runnable Commands

```sh
# Unprotected add:
bglyph attachments add base.ttf --id item-03 --file readme.txt --name "案内.txt" --out step1.ttf --json

# Protected add (--protect + --passphrases-stdin with "new"):
printf '%s' '{"item-01":{"new":"午前零時のカセット"}}' \
  | bglyph attachments add step1.ttf --id item-01 --file call.wav --name "通報記録.wav" --protect --out archive.ttf --passphrases-stdin --json

# List public index metadata (never requires a passphrase):
bglyph attachments list archive.ttf --json

# Verify or extract a specific protected ID ("current"):
printf '%s' '{"item-01":{"current":"午前零時のカセット"}}' \
  | bglyph attachments verify archive.ttf --id item-01 --passphrases-stdin --json

printf '%s' '{"item-01":{"current":"午前零時のカセット"}}' \
  | bglyph attachments extract archive.ttf --id item-01 --out-dir ./selected --passphrases-stdin --json

# Change passphrase ("current" + "new"), unprotect ("current"), or protect ("new"):
printf '%s' '{"item-01":{"current":"午前零時のカセット","new":"新しい封蝋の合言葉"}}' \
  | bglyph attachments change-passphrase archive.ttf --id item-01 --out changed.ttf --passphrases-stdin --json

printf '%s' '{"item-01":{"current":"新しい封蝋の合言葉"}}' \
  | bglyph attachments unprotect changed.ttf --id item-01 --out unlocked.ttf --passphrases-stdin --json

printf '%s' '{"item-01":{"new":"再設定パスフレーズ"}}' \
  | bglyph attachments protect unlocked.ttf --id item-01 --out relocked.ttf --passphrases-stdin --json
```

### Example JSON Output: `bglyph attachments list archive.ttf --json` (Unverified Index Read)

```json
{
  "ok": true,
  "command": "attachments list",
  "exitCode": 0,
  "revision": "",
  "diagnostics": [],
  "artifacts": [],
  "data": {
    "fontPath": "archive.ttf",
    "format": "ttf",
    "hasBgatTable": true,
    "verified": false,
    "attachmentCount": 2,
    "totalBytes": 8220,
    "attachments": [
      {
        "id": "call",
        "name": "通報記録.wav",
        "length": 8044,
        "sha256": "d24e8210de000f6b69355d280deb44d53f363903cd66304e049ddd8e89710c27",
        "verified": false
      },
      {
        "id": "report",
        "name": "report.pdf",
        "length": 176,
        "sha256": "b9db2e770cc7147b1a75cd0bf27f2df18a7ef01a6b2b84770380044c3141f4fd",
        "verified": false
      }
    ]
  }
}
```

### Example JSON Output: `bglyph attachments verify archive.ttf --json` (Cryptographic SHA-256 Verification)

```json
{
  "ok": true,
  "command": "attachments verify",
  "exitCode": 0,
  "revision": "",
  "diagnostics": [],
  "artifacts": [],
  "data": {
    "fontPath": "archive.ttf",
    "format": "ttf",
    "hasBgatTable": true,
    "verified": true,
    "attachmentCount": 2,
    "totalBytes": 8220,
    "attachments": [
      {
        "id": "call",
        "name": "通報記録.wav",
        "length": 8044,
        "sha256": "d24e8210de000f6b69355d280deb44d53f363903cd66304e049ddd8e89710c27",
        "actualSha256": "d24e8210de000f6b69355d280deb44d53f363903cd66304e049ddd8e89710c27",
        "verified": true
      },
      {
        "id": "report",
        "name": "report.pdf",
        "length": 176,
        "sha256": "b9db2e770cc7147b1a75cd0bf27f2df18a7ef01a6b2b84770380044c3141f4fd",
        "actualSha256": "b9db2e770cc7147b1a75cd0bf27f2df18a7ef01a6b2b84770380044c3141f4fd",
        "verified": true
      }
    ]
  }
}
```

### Example JSON Output: `bglyph attachments extract archive.ttf --id call --out-dir ./selected --json`

```json
{
  "ok": true,
  "command": "attachments extract",
  "exitCode": 0,
  "revision": "",
  "diagnostics": [],
  "artifacts": [
    "./selected/通報記録.wav"
  ],
  "data": {
    "fontPath": "archive.ttf",
    "outDir": "./selected",
    "partial": false,
    "cancelled": false,
    "extractedCount": 1,
    "totalBytes": 8044,
    "attachments": [
      {
        "id": "call",
        "name": "通報記録.wav",
        "length": 8044,
        "sha256": "d24e8210de000f6b69355d280deb44d53f363903cd66304e049ddd8e89710c27",
        "savedPath": "./selected/通報記録.wav"
      }
    ]
  }
}
```

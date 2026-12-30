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
- `{"type": "url", "value": "https://example.com/path"}` (visual glyphs only)
- `{"type": "image", "path": "assets/diagram.png", "threshold": 144}` (PNG or JPEG, relative path inside project, `threshold` in `0..255`)
- `{"type": "qr", "value": "https://example.com/path", "ecc": "M"}` (`ecc` in `"L"`, `"M"`, `"Q"`, `"H"`)

### Step 3: Diff and visually preview the proposal without mutating `project.json`

```sh
bglyph diff project.json --proposal agent-update.proposal.json --json
bglyph preview project.json --proposal agent-update.proposal.json --text 'あなたは誰ですか' --size 72 --out preview-reply.png --json
```

### Step 4: Dry-run or apply (when authorized)

- If a human is reviewing in `bglyph gui`, stop after writing `*.proposal.json` in the project directory: the user can click **Refresh** in the **AI / CLI Proposals** panel, toggle individual operations, click **Trial-Build Selected**, and click **Apply Selected**.
- If asked to apply via CLI, always run `--dry-run` first, then apply (and use `bglyph undo project.json --json` if an immediate rollback is requested):

```sh
bglyph apply project.json --proposal agent-update.proposal.json --dry-run --json
bglyph apply project.json --proposal agent-update.proposal.json --json
```

If `apply` exits with code `4` (`REVISION_CONFLICT` or `ATTACHMENT_ASSET_CONFLICT`), do **not** force-write `project.json`; re-run `bglyph inspect project.json --json`, reconcile with the user's newer changes, and create a fresh proposal.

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

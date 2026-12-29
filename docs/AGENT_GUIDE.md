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

Extract top-level `.revision` (for example `"rev1_8a4c..."`). This digest hashes both `project.json` and the exact bytes of every referenced asset (`font.base` and all `image.path` files).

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
        "id": "reply",
        "enabled": true,
        "input": "あなたは誰ですか",
        "output": {
          "type": "text",
          "value": "まだ、覚えていたんですね。"
        }
      }
    }
  ]
}
EOF
```

Supported operations in `operations`:
- `{"op": "add", "rule": { "id": "...", "enabled": true, "input": "...", "output": { ... } }}`
- `{"op": "update", "id": "<existing-id>", "set": { "enabled"?: bool, "input"?: str, "output"?: { ... } }}` (omitted fields in `set` are preserved)
- `{"op": "remove", "id": "<existing-id>"}`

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

If `apply` exits with code `4` (`REVISION_CONFLICT`), do **not** force-write `project.json`; re-run `bglyph inspect project.json --json`, reconcile with the user's newer changes, and create a fresh proposal.

# Story & ARG Web Embedding Manual — In-Browser Font Attachment Unlocking

[日本語マニュアルはこちら (STORY_EMBEDDING_GUIDE.ja.md)](./STORY_EMBEDDING_GUIDE.ja.md) | [Main README (../README.md)](../README.md) | [Browser Unlocker Reference (../examples/browser-unlocker/)](../examples/browser-unlocker/README.md)

This manual explains how creators using **BloodyGlyphantom (`bglyph`)** can combine an exported `.woff2` (or `.ttf`) font with the zero-dependency **[`bgat-unlocker.js`](../examples/browser-unlocker/bgat-unlocker.js)** reference library to build **in-universe story webpages and ARG terminals where players discover visual clues and unlock passphrase-protected attachments directly in their web browser—without installing any app or running a backend server**.

---

## 1. How the Two-Layer Font Architecture Works

A single `.woff2` (or `.ttf`) font file built by `bglyph` can carry **two completely independent layers** at the same time:

```mermaid
flowchart LR
  subgraph Font["Single Distributed Font (ArchiveSeven.woff2)"]
    GSUB["1. Display Trigger Layer (cmap / GSUB / glyf)<br/>e.g. '最後の通報' -> Cassette line-art glyph<br/>e.g. '第七倉庫' -> Scannable QR glyph"]
    BGAT["2. Encrypted Archive Layer (BGAT v2)<br/>item-01: Encrypted audio (.wav)<br/>item-02: Encrypted report (.pdf)<br/>item-03: Public note (unprotected)"]
  end

  CSS["Webpage @font-face (Pure CSS)"] --> GSUB
  GSUB --> View["Typing or displaying a trigger shapes<br/>diagrams, hidden text, or QR codes<br/>(zero decryption or playback)"]

  Player["Player enters a passphrase<br/>discovered in the story"] --> JS["bgat-unlocker.js<br/>(Local Web Worker)"]
  BGAT --> JS
  JS --> Out["Authenticates & decrypts only that ID<br/>- Plays/renders inside story UI<br/>- Or downloads original file"]
```

### Why This Fits Web Fiction & ARGs

1. **Zero answer spoilers in `View Source` or DevTools**
   - In naive client-side web puzzles (`if (input === "midnight cassette") location.href = "secret_9f8a.wav"`), anyone opening browser DevTools or `View Source` immediately sees both the answer string and the secret asset URL.
   - With `BGAT` v2 + `bgat-unlocker.js`, **your HTML and JavaScript never contain the answer passphrase or any separate asset URL**. The browser derives a 256-bit key from the player's input via `Argon2id` (v1.3, 64 MiB RAM cost) and authenticates the `BGAT` v2 entry with `XChaCha20-Poly1305`. Without the right passphrase, even the hidden filename (`.wav` vs `.pdf`) is cryptographically indistinguishable from random bytes.
2. **100% static hosting & offline `file://` support**
   - No backend API, server database, npm bundler, or external CDN is required. Deploy to GitHub Pages, Cloudflare Pages, Netlify, Vercel, Neocities, itch.io (HTML5), or distribute a local HTML folder opened directly via `file://`.
3. **One `.woff2` serves both `@font-face` typography and encrypted attachments**
   - The exact `./ArchiveSeven.woff2` loaded by CSS `@font-face` can be read via `fetch("./ArchiveSeven.woff2")` by `bgat-unlocker.js`, reusing the browser cache without shipping duplicate files.

---

## 2. Step 1: Build Your Story Font in `bglyph`

Author your display rules and protected attachments using either the desktop GUI or CLI:

### Using the Desktop GUI (`bglyph gui` / `BloodyGlyphantom.app`)

1. Configure your base font and OpenType display rules (for example, `"最後の通報"` → cassette diagram PNG, `"第七倉庫"` → QR URL).
2. Switch to the **Attachments** tab and add your audio recordings, PDFs, images, or text clues.
3. Toggle **Protect with Passphrase** on each secret attachment.
   - **Important:** Attachment `id` values remain public in the `BGAT` v2 index. Keep neutral IDs such as **`item-01`, `item-02`** (suggested automatically when protection is enabled) and put the real filename (such as `通報記録.wav`) in **Stored Name**, which is encrypted inside the `BGP2` ciphertext frame.
4. Click **Export TTF + WOFF2**, enter and confirm each protected item's passphrase in the export dialog, and export to `dist/`.

### Using the CLI

```sh
# Interactive TTY prompt (no-echo input with confirmation for each protected attachment ID)
bglyph build project.json --format ttf,woff2 --out dist
```

---

## 3. Step 2: Minimal Ready-to-Run Story Webpage

Copy [`examples/browser-unlocker/bgat-unlocker.js`](../examples/browser-unlocker/bgat-unlocker.js) next to your HTML file and exported `.woff2` font:

### Recommended Static Folder Layout

```text
my-story-site/
├── index.html                  # Your in-universe story / terminal page
├── bgat-unlocker.js            # Copied from examples/browser-unlocker/bgat-unlocker.js
├── ArchiveSeven.woff2          # Exported WOFF2 font (shapes glyphs + holds BGAT v2 data)
├── OFL.txt                     # Base font license file (include per base font terms)
└── FONT_LICENSE_NOTICE.txt     # License attribution notice
```

### Complete Minimal HTML Example

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Archive Seven — Record Verification Terminal</title>
  <style>
    @font-face {
      font-family: "Archive Seven";
      src: url("./ArchiveSeven.woff2") format("woff2");
      font-display: block;
    }
    body {
      max-width: 44rem;
      margin: 2rem auto;
      padding: 0 1rem;
      font-family: sans-serif;
      line-height: 1.65;
    }
    .story-manuscript {
      font-family: "Archive Seven", sans-serif;
      font-variant-ligatures: common-ligatures;
      font-feature-settings: "liga" 1;
      font-size: 1.5rem;
      white-space: nowrap; /* Prevents line breaks from splitting large image/QR triggers */
    }
    .terminal-box {
      margin-top: 2rem;
      padding: 1.25rem;
      border: 2px solid #222;
    }
  </style>
</head>
<body>
  <h1>Archive Seven Verification Terminal</h1>

  <!-- 1. OpenType visual shaping clue (never triggers decryption) -->
  <p>Recovered margin note:</p>
  <p class="story-manuscript">最後の通報</p>

  <!-- 2. Passphrase unlocker for attachment item-01 -->
  <section class="terminal-box">
    <h2>Evidence Record [item-01]</h2>
    <form id="unlock-form">
      <label for="pass-input">Passphrase:</label>
      <input id="pass-input" type="password" autocomplete="off" required>
      <button id="unlock-btn" type="submit">Unlock record</button>
    </form>
    <p id="status-msg" role="status"></p>
  </section>

  <script src="./bgat-unlocker.js"></script>
  <script>
    let cachedFontBytes = null;
    async function getStoryFontBytes() {
      if (!cachedFontBytes) {
        const res = await fetch("./ArchiveSeven.woff2");
        if (!res.ok) throw new Error("Failed to fetch story font");
        cachedFontBytes = new Uint8Array(await res.arrayBuffer());
      }
      return cachedFontBytes;
    }

    const form = document.getElementById("unlock-form");
    const passInput = document.getElementById("pass-input");
    const unlockBtn = document.getElementById("unlock-btn");
    const statusMsg = document.getElementById("status-msg");

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const passphrase = passInput.value; // Do NOT .trim() — whitespace is preserved verbatim
      unlockBtn.disabled = true;
      statusMsg.textContent = "Deriving key and verifying record...";

      try {
        const fontBytes = await getStoryFontBytes();
        // Runs Argon2id13 + XChaCha20-Poly1305 inside a background Web Worker
        const item = await BgatUnlocker.extractAttachment(fontBytes, "item-01", passphrase);

        passInput.value = ""; // Clear secret input immediately
        statusMsg.textContent = `Unlocked ${item.name} (${item.length} bytes).`;
        BgatUnlocker.triggerDownload(item);
        item.bytes.fill(0); // Wipe decrypted plaintext buffer
      } catch (err) {
        statusMsg.textContent = err.localized ? err.localized("en") : err.message;
      } finally {
        unlockBtn.disabled = false;
      }
    });
  </script>
</body>
</html>
```

> [!TIP]
> If you bind a custom `keydown` handler on `<input>` instead of `<form>` `submit`, always guard `Enter` with `!ev.isComposing && ev.keyCode !== 229` so Japanese/CJK IME candidate confirmation never submits half-typed passphrases.

---

## 4. Practical In-Story Integration Recipes

Instead of immediately downloading a file, you can feed `item.bytes` (`Uint8Array`) and `item.name` directly into in-page story components:

### Recipe A: Reveal an In-Page `<audio>` Evidence Player

```js
let activeAudioUrl = null;

async function unlockIntoAudioDeck(fontBytes, passphrase) {
  const item = await BgatUnlocker.extractAttachment(fontBytes, "item-01", passphrase);
  if (activeAudioUrl) URL.revokeObjectURL(activeAudioUrl);

  const blob = new Blob([item.bytes], { type: "audio/wav" });
  item.bytes.fill(0);
  activeAudioUrl = URL.createObjectURL(blob);

  const player = document.getElementById("cassette-player");
  player.src = activeAudioUrl;
  player.hidden = false; // Let the player press Play rather than auto-playing unexpectedly
}
```

### Recipe B: Render Decrypted Text or Images Inside an In-World Dossier Pane

> [!CAUTION]
> Always assign decrypted text via **`textContent` (never `innerHTML`)** so untrusted font payloads cannot inject HTML or scripts into your page.

```js
async function unlockIntoDossierPane(fontBytes, id, passphrase) {
  const item = await BgatUnlocker.extractAttachment(fontBytes, id, passphrase);

  if (item.name.endsWith(".txt") || item.name.endsWith(".md")) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(item.bytes);
    item.bytes.fill(0);
    document.getElementById("decrypted-transcript").textContent = text;
  } else if (item.name.endsWith(".png") || item.name.endsWith(".jpg")) {
    const mime = item.name.endsWith(".png") ? "image/png" : "image/jpeg";
    const url = URL.createObjectURL(new Blob([item.bytes], { type: mime }));
    item.bytes.fill(0);
    document.getElementById("decrypted-evidence-img").src = url;
  }
}
```

### Recipe C: Auto-Populate an Evidence Locker List Without Passphrases

Call `BgatUnlocker.inspectFont(fontBytes)` on page load to list every public and locked slot (`item-01`, `item-02`, `item-03`) before the player knows any passphrases:

- Entries with `entry.locked === false` can be extracted immediately via `await BgatUnlocker.extractAttachment(fontBytes, entry.id)` with no passphrase.
- Entries with `entry.locked === true` omit `name` and `sha256` until unlocked with their own passphrase.

### Recipe D: Player Drag-and-Drop Terminal (External Font Clues & `file://` Offline Stories)

If players obtain a `.ttf` or `.woff2` file elsewhere (from a downloadable dossier, USB prop, or social post) and bring it to your terminal webpage:

```js
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;
  const fontBytes = new Uint8Array(await file.arrayBuffer());
  const info = BgatUnlocker.inspectFont(fontBytes);
  console.log(`Loaded ${file.name}:BGAT v${info.bgatVersion} (${info.attachmentCount} items)`);
});
```

See [`examples/browser-unlocker/index.html`](../examples/browser-unlocker/index.html) for a complete bilingual reference UI implementing both drag-and-drop and live `FontFace` shaping preview.

---

## 5. API & Error Code Reference

### `BgatUnlocker` Methods

- **`BgatUnlocker.inspectFont(fontBytes, options?)`** (synchronous) — Parses `.ttf` or `.woff2` and returns `{ format, hasBgatTable, bgatVersion, attachmentCount, totalBytes, entries }` without any passphrase.
- **`await BgatUnlocker.extractAttachment(fontBytes, id, passphrase?, options?)`** — Authenticates and extracts one attachment (`{ id, protection, name, length, sha256, bytes: Uint8Array }`). Spawns an inline Web Worker automatically in browsers (`{ useWorker: false }` disables worker dispatch).
- **`await BgatUnlocker.verifyAttachment(fontBytes, id, passphrase?, options?)`** — Verifies authenticity and SHA-256, wipes decrypted bytes immediately, and returns `{ id, protection, verified: true, name, length, sha256 }`.
- **`await BgatUnlocker.extractAttachments(fontBytes, requests, options?)`** — All-or-nothing batch extraction over `[{ id, passphrase? }, ...]` with post-decryption filename collision verification.
- **`BgatUnlocker.triggerDownload(extractedItem)`** — Downloads `{ name, bytes }` in the browser.

### Handling `BgatError` Codes (`err.code`) for In-World Feedback

| `err.code` | When It Fires | Example In-Story UI Copy |
|---|---|---|
| `ATTACHMENT_AUTH_FAILED` | Wrong passphrase or tampered ciphertext/AAD | `"Verification failed: seal key rejected."` |
| `EMPTY_PASSPHRASE` | Empty passphrase submitted | `"Enter a verification phrase."` |
| `PASSPHRASE_TOO_LONG` | UTF-8 length after NFC exceeds `1,024` bytes | `"Phrase exceeds the 1,024-byte terminal limit."` |
| `PASSPHRASE_REQUIRED` | Protected ID queried without a passphrase | `"This record is sealed."` |
| `UNKNOWN_ATTACHMENT_ID` | Requested `id` does not exist in `BGAT` | `"Record ID not found in ledger."` |
| `NO_ATTACHMENTS_PRESENT` | Font has no `BGAT` table | `"No embedded records found in this typeface."` |
| `KDF_LIMIT_EXCEEDED` | Untrusted font KDF cost exceeds safety bounds | `"Record rejected: KDF parameters exceed safety ceiling."` |

---

## 6. Pre-Release Checklist (Spoilers, Normalization, Strength & Licensing)

1. **Never put answers in HTML/JS:** Do not compare `passphrase === "..."` or leave answer hints in comments. Let `BgatUnlocker.extractAttachment` perform the sole cryptographic check.
2. **Keep public metadata spoiler-free:** `attachments[].id` (`item-01`) and OpenType display triggers (`rules[].input`) are publicly readable inside the font. Keep spoilers inside protected `name` and file contents.
3. **State passphrase formatting clearly to players:**
   - **Unicode NFC is normalized automatically:** macOS NFD vs Windows/Linux NFC composed/decomposed characters (such as Japanese Dakuten `が`/`ぱ` or accented Latin letters) match seamlessly across OSes.
   - **Whitespace, letter case, and fullwidth/halfwidth forms are preserved verbatim:** `"Archive"` ≠ `"archive"`, `"1"` ≠ `"１"`, and leading/trailing spaces are not stripped. Add a brief input hint near your form (e.g., *"Case-sensitive, no leading/trailing spaces"*) so players don't get stuck on formatting.
4. **Avoid trivially brute-forceable 3-letter/3-digit codes:** Because the `.woff2` file is downloaded to the player's browser, an attacker can run offline guesses against `Argon2id` (64 MiB). Multi-word phrases or full clue sentences resist offline brute-forcing far better than a 3-digit PIN.
5. **Check Chromium script-run segmentation & font licenses:**
   - For Japanese display triggers rendered in Chromium browsers, prefer single-script triggers (all-Kanji such as `旧市庁舎` or all-Kana) so Blink's `RunSegmenter` shapes the trigger in a single run (`bglyph validate` checks this automatically).
   - Verify that your base font's license permits modification and `@font-face` web distribution (and bundle `OFL.txt` / attribution notices accordingly), alongside rights for every embedded attachment.

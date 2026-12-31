# Story & ARG Web Embedding Manual — In-Browser Font Attachment Unlocking

[日本語マニュアルはこちら (STORY_EMBEDDING_GUIDE.ja.md)](./STORY_EMBEDDING_GUIDE.ja.md) | [Main README (../README.md)](../README.md) | [Browser Unlocker Reference (../examples/browser-unlocker/)](../examples/browser-unlocker/README.md)

This manual explains how creators using **BloodyGlyphantom (`bglyph`)** can combine an exported `.woff2` (or `.ttf`) font with the zero-dependency **[`bgat-unlocker.js`](../examples/browser-unlocker/bgat-unlocker.js)** (attachment unlocking) and **[`bglyph-shaper.js`](../examples/browser-unlocker/bglyph-shaper.js)** (cross-browser single-run OpenType shaping) libraries to build **in-universe story webpages and ARG terminals where players discover visual clues and unlock passphrase-protected attachments directly in their web browser—without installing any app or running a backend server**.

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
├── bgat-unlocker.js            # Attachment unlocker (examples/browser-unlocker/bgat-unlocker.js)
├── bglyph-shaper.js            # Optional: single-run OpenType shaper for mixed-script / Kanji+Kana triggers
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

See [`examples/browser-unlocker/index.html`](../examples/browser-unlocker/index.html) for a complete bilingual reference UI implementing drag-and-drop, live `FontFace` shaping, and side-by-side single-run `bglyph-shaper.js` comparison.

### Recipe E: Eliminating OS & Browser Run-Splitting Differences (`bglyph-shaper.js`)

When relying purely on CSS `@font-face` or having players install a `.ttf` into local desktop text editors, OS and browser script itemizers split text into Unicode script runs *before* invoking OpenType `GSUB`:

| Trigger Pattern | macOS Standalone (TextEdit / Pages / Safari) | Chrome / Edge Standalone (Pure CSS `@font-face`) | Windows / Linux Editors Standalone (Notepad / Word / GNOME / Kate / VS Code) | Web + `bglyph-shaper.js` |
|---|---|---|---|---|
| **Single-script** (`旧市庁舎` / `あなたはだれですか` / `アーカイブ` / `warehouse`) | **OK (Fires)** | **OK (Fires)** | **OK (Fires)** | **OK (Fires)** |
| **Kanji + Kana mix** (`あなたは誰ですか`) | **OK (Fires)** | **Fails** (split by Blink) | **Fails** (split by DirectWrite / Pango / Qt) | **OK (Fires)** |
| **CJK + Latin / space mix** (`管理番号A-031` / `管理番号Ａー０３１`) | **Fails** | **Fails** | **Fails** | **OK (Fires)** |

- **Guidance for local desktop text editors:** Windows DirectWrite / Uniscribe (Notepad, Word) and Linux Pango / Qt editors (GNOME Text Editor, LibreOffice, Kate—even though they use HarfBuzz internally), as well as Electron editors (VS Code, Obsidian), split `Han` vs `Hiragana`/`Katakana` vs `Latin`. If players will type inside OS desktop text editors, design triggers using a single script (all-Kanji, all-Kana, or all-Latin).
- **Unified solution on Web story pages:** Adding **[`bglyph-shaper.js`](../examples/browser-unlocker/bglyph-shaper.js)** solves both discrepancies across 100% of browsers and OSes:

- **Zero spoilers in HTML or JS:** Reads `cmap`, `GSUB`, `hmtx`, `loca`, and `glyf` directly from your existing `.woff2` or `.ttf` binary—no trigger strings are written in JavaScript.
- **No font rebuild required:** Works out-of-the-box with existing `bglyph`-exported `.woff2` and `.ttf` files.
- **Hybrid DOM + inline `<svg>` rendering:** Untouched text stays native DOM `Text` nodes, while matched trigger spans (whether `Text`, `Url`, `Image`, or `QR` glyphs—including unmapped synthesized glyph IDs) render as baseline-aligned inline `<svg>` paths (`fill="currentColor"`, `1em` metric scaling).

```html
<!-- 1. In-story manuscript paragraph unified across all browsers -->
<p class="story-manuscript" data-bglyph-text>
  Dossier log: 管理番号A-031 / あなたは誰ですか
</p>

<!-- 2. IME-safe live player input + unified shaping monitor -->
<label for="memo-input">Field notes:</label>
<textarea id="memo-input" rows="3">管理番号A-031</textarea>
<div id="memo-preview" class="story-manuscript"></div>

<script src="./bglyph-shaper.js"></script>
<script>
  (async () => {
    // Shares the same .woff2 already cached by @font-face and bgat-unlocker.js
    const shaper = await BglyphShaper.fetchFont("./ArchiveSeven.woff2");

    // Shape static or dynamic story elements in-place
    shaper.enhanceElements("[data-bglyph-text]");

    // Mirror <input> / <textarea> into a preview box without disturbing CJK IME composition
    shaper.bindInputPreview(
      document.getElementById("memo-input"),
      document.getElementById("memo-preview")
    );
  })();
</script>
```

> [!NOTE]
> HTML `<input>` and `<textarea>` elements cannot host child `<svg>` nodes, and mutating `.value` during CJK IME composition (`compositionstart`–`compositionend`) breaks candidate selection. For interactive player input, always pair the input control with an adjacent preview container via `shaper.bindInputPreview(inputEl, previewEl)`.

### Recipe F: Pure-CSS Multi-Segment Image Composition (`slices` / `overlay` / `reveal`) vs `bglyph-shaper.js`

When a trigger splits across runs (`最後の通報` → `最後 | の | 通報` in Chromium/DirectWrite/Pango, or `旧市庁舎B2` → `旧市庁舎 | B2` across CJK/Latin), you have two distinct architectural options:

| Approach | Requires JS? | Full-String Match Only? | Works Directly Inside `<textarea>` / Native Editors? | Best For |
|---|---|---|---|---|
| **`bglyph-shaper.js` (Recipe E)** | Yes (local zero-dep JS) | **Yes** (standard single-run `GSUB` across the whole line; also renders `COLR` v0 / `CPAL` v0 layers) | Adjacent preview element (`bindInputPreview`) | Exact multi-script triggers (`管理番号A-031`, `あなたは誰ですか`) on web pages with zero prose side effects |
| **Multi-segment drawing modes (`slices` / `overlay` / `reveal`, for text, URLs, images, and QR codes)** | **No** (100% pure CSS `@font-face` / font-only) | **No** (per-segment local substitution & positioning) | **Yes** (directly inside `@font-face` text & native editors supporting `liga` + `COLR` v0) | Font-only artifacts, JS-disabled pages, split-box typographic puzzles, and subtle `COLR` v0 stroke-etch clues (`③ reveal`) |

- **A QR code that needs two words:** with `overlay` on a QR code, `旧市庁舎` alone and `B2` alone are only patterns, and `旧市庁舎B2` written together is a code that a phone can read. Show it dark on a light background, at the size `verify` recommends or larger (128 px for the example). One layer may still hint at the content, so use it as an effect, not to protect a secret.
- **A QR code inside a black square:** `reveal` can hide it in `■`. Place the `■` on a background with the same color as `inkColor`.
- Settings for all 16 combinations are in [`examples/06-all-sixteen.json`](../examples/06-all-sixteen.json).
- See [`examples/composition-browser/index.html`](../examples/composition-browser/index.html) for a **100% JavaScript-free pure-CSS comparison page** demonstrating `① slices`, `② overlay`, `③ reveal` (`最後の通報`, `■REC`, and custom `keyhole.png`), near-misses, CSS background toggles, and high-DPI vector zoom windows—kept strictly separate from `bglyph-shaper.js` so pure OpenType browser behavior can be inspected without script assistance.
- When embedding a `③ reveal` font on a webpage with pure CSS, ensure the container's `background-color` exactly matches the rule's `inkColor` (e.g. `background: #ffffff; color: #111111;` for `inkColor: "#FFFFFF"`), keep `letter-spacing: 0`, and set `white-space: nowrap` so line breaks or tracking do not shift the stencil away from the target stroke.

---

## 5. API & Error Code Reference

### `BgatUnlocker` Methods

- **`BgatUnlocker.inspectFont(fontBytes, options?)`** (synchronous) — Parses `.ttf` or `.woff2` and returns `{ format, hasBgatTable, bgatVersion, attachmentCount, totalBytes, entries }` without any passphrase.
- **`await BgatUnlocker.extractAttachment(fontBytes, id, passphrase?, options?)`** — Authenticates and extracts one attachment (`{ id, protection, name, length, sha256, bytes: Uint8Array }`). Spawns an inline Web Worker automatically in browsers (`{ useWorker: false }` disables worker dispatch).
- **`await BgatUnlocker.verifyAttachment(fontBytes, id, passphrase?, options?)`** — Verifies authenticity and SHA-256, wipes decrypted bytes immediately, and returns `{ id, protection, verified: true, name, length, sha256 }`.
- **`await BgatUnlocker.extractAttachments(fontBytes, requests, options?)`** — All-or-nothing batch extraction over `[{ id, passphrase? }, ...]` with post-decryption filename collision verification.
- **`BgatUnlocker.triggerDownload(extractedItem)`** — Downloads `{ name, bytes }` in the browser.

### `BglyphShaper` Methods (Single-Run OpenType Shaping)

- **`await BglyphShaper.loadFont(fontBytes, options?)`** / **`await BglyphShaper.fetchFont(url, options?)`** / **`BglyphShaper.loadFontSync(fontBytes, options?)`** — Parses `cmap`, `GSUB`, `hmtx`, `loca`, and `glyf` from `.ttf` or `.woff2` (automatically offloading `.woff2` Brotli decompression to an inline Web Worker in browsers).
- **`shaper.renderToElement(targetEl, text, options?)`** — XSS-safe DOM renderer (zero `innerHTML`). Defaults to `{ mode: "hybrid", liga: true }` (untouched spans as DOM `Text` nodes, substituted spans as baseline-aligned inline `<svg>`); `{ mode: "svg" }` renders all glyphs as `<svg>`. Returns `{ lineCount, substitutedSegmentCount, substitutedGlyphCount }`.
- **`shaper.bindInputPreview(inputEl, previewEl, options?)`** — IME-safe live binder from `<input>` / `<textarea>` to `previewEl` (returns `{ update(), destroy() }`).
- **`shaper.enhanceElements(selectorOrElements, options?)`** — Shapes matching DOM elements in-place.
- **`shaper.shapeText(text, options?)`** / **`shaper.renderToSVGString(text, options?)`** — Low-level shaped glyph inspection and DOM-free `<svg>` markup generation (usable in Node.js and tests).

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
5. **Choose pure-CSS triggers or `bglyph-shaper.js` for script-run consistency & verify font licenses:**
   - If using pure CSS `@font-face` alone, prefer single-script triggers (all-Kanji such as `旧市庁舎` or all-Kana) so Chromium Blink's `RunSegmenter` does not split the run (`bglyph validate` diagnoses this automatically). If your story uses mixed CJK + ASCII triggers (`管理番号A-031`) or Kanji + Kana triggers (`あなたは誰ですか`) on the web, include `bglyph-shaper.js` (Recipe E) to unify single-run shaping across all browsers.
   - Verify that your base font's license permits modification and `@font-face` web distribution (and bundle `OFL.txt` / attribution notices accordingly), alongside rights for every embedded attachment.

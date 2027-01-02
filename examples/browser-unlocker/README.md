# BloodyGlyphantom ブラウザ単体解錠リファレンス (`examples/browser-unlocker`)

**English section follows below.** | [詳しい組み込みマニュアル (../../docs/STORY_EMBEDDING_GUIDE.ja.md)](../../docs/STORY_EMBEDDING_GUIDE.ja.md) | [Full English Manual (../../docs/STORY_EMBEDDING_GUIDE.md)](../../docs/STORY_EMBEDDING_GUIDE.md)

`bglyph`（BloodyGlyphantom）で制作した `.ttf` または `.woff2` フォント内の添付ファイル（`BGAT` v1 公開添付／`BGAT` v2 個別パスフレーズ保護添付）を、**`bglyph` アプリ本体をインストールしていないプレイヤーの Web ブラウザだけで検査・復号・取り出しできるリファレンス実装**です。あわせて、OS・ブラウザ間の OpenType 組版 run 分割差（日英混在や Chromium の漢字＋かな混在）を吸収する単一 run 統一シェーパ **[`bglyph-shaper.js`](./bglyph-shaper.js)** も同梱しています。

- **外部依存ゼロ・オフライン完結：** 外部 CDN・npm ビルド・バックエンド通信を一切使いません。`index.html` を直接ダブルクリック（`file://`）しても、GitHub Pages / Cloudflare Pages / Neocities 等の静的サイトに置いてもそのまま動作します。
- **`.ttf` と `.woff2` の両対応：** Web 物語ページで `@font-face` に使っている `.woff2` をそのまま解錠元・単一 run シェーピング元の両方として共有できるため、表示用と解錠用にフォントを二重配布する必要がありません。
- **UI を止めない Web Worker 処理：** `Argon2id` v1.3（既定 64 MiB / `ops=2`）による認証復号も、大容量 WOFF2 の Brotli 展開も自動でバックグラウンド Web Worker 上で実行します。
- **ブラウザ・OS 間の組版差を吸収（`bglyph-shaper.js`）：** CSS `@font-face` 単体ではブラウザの用字系分割（`RunSegmenter`）によって発火しない `管理番号A-031`（日英・記号・空白混在）や `あなたは誰ですか`（Chromium での漢字＋かな混在）を、HTML / JS に正解トリガーを一切書かずに全ブラウザ共通で発火させます。

---

## 1. そのまま単体ツールとして試す

1. `examples/browser-unlocker/index.html` をブラウザ（Safari / Chrome / Edge / Firefox）で開きます。
2. `bglyph` で書き出した `.ttf` または `.woff2` をドロップすると、パスフレーズ入力なしで添付 ID 一覧（保護なし／ロック中）が表示されます。
3. 保護なし項目は **「検証して保存」** で即時保存でき、ロック中項目は **「パスフレーズ入力」** からその ID に対応する言葉・文章を入れると復号・保存されます。
4. 同じ画面の下部にある **「表示トリガー試写欄」** では、左側のブラウザ標準組版と、右側の `bglyph-shaper.js` による単一 run 統一組版を並べてリアルタイム比較でき、表示トリガーと復号パスフレーズが完全に独立していることも確認できます。

※ 静的 HTTP サーバ上で `index.html` と同じ階層に `ArchiveSeven.woff2` を置くと、**「同階層の ArchiveSeven.woff2 を開く」** ボタンも自動表示されます。

---

## 2. 自分の物語サイト・ARG 画面に組み込む

作品内の「資料室端末」「証拠保管庫」「調査記録ビューア」などの Web ページに解錠機能を組み込む場合は、`bgat-unlocker.js`（zlib License）だけをコピーして読み込みます。

```html
<script src="./bgat-unlocker.js"></script>
<script>
async function unlockEvidenceInStory(passphraseInput) {
  // 作品ページですでに使っている Web フォント (.woff2 / .ttf) を取得
  const res = await fetch("./ArchiveSeven.woff2");
  const fontBytes = new Uint8Array(await res.arrayBuffer());

  try {
    // 指定した添付 ID ("item-01") だけを復号（Unicode NFC 正規化・SHA-256 検証込み）
    const item = await BgatUnlocker.extractAttachment(fontBytes, "item-01", passphraseInput);

    // 例 A: プレイヤーにファイルをダウンロードさせる
    BgatUnlocker.triggerDownload(item);

    // 例 B: 音声 (.wav) なら作品ページ内の <audio> プレイヤーへ渡す（自動再生せずユーザー操作で再生）
    // const blobUrl = URL.createObjectURL(new Blob([item.bytes], { type: "audio/wav" }));
    // document.querySelector("#evidence-audio").src = blobUrl;
  } catch (err) {
    // err.code === "ATTACHMENT_AUTH_FAILED" 等
    alert(err.localized ? err.localized("ja") : err.message);
  }
}
</script>
```

### 主な API（`window.BgatUnlocker` / CommonJS `require`）

| 関数 | 役割 |
|---|---|
| `BgatUnlocker.inspectFont(fontBytes, options?)` | パスフレーズ不要で `.ttf` / `.woff2` の `BGAT` v1 / v2 公開索引を検査します。保護項目のファイル名や平文 SHA-256 は含まれません。 |
| `await BgatUnlocker.verifyAttachment(fontBytes, id, passphrase?, options?)` | 単一 ID の SHA-256（保護項目は Argon2id13 + XChaCha20-Poly1305 + 内部 `BGP2` SHA-256）を検証し、平文バイト列を即時ゼロ消去して `{ id, name, length, sha256, verified: true }` を返します。 |
| `await BgatUnlocker.extractAttachment(fontBytes, id, passphrase?, options?)` | 単一 ID を検証・復号し、`{ id, protection, name, length, sha256, bytes: Uint8Array }` を返します。 |
| `await BgatUnlocker.extractAttachments(fontBytes, [{ id, passphrase? }, ...], options?)` | 複数 ID を一括で認証し、復号後ファイル名の衝突がないことを確認してから全件返します（1 件でも失敗・衝突した場合は全件破棄して例外を送出）。 |
| `BgatUnlocker.triggerDownload(extractedItem)` | 復号済みの `{ name, bytes }` をブラウザのローカルダウンロードとして保存させます。 |

---

## 3. ブラウザ・OS 間の組版 run 分割差を吸収する（`bglyph-shaper.js`）

CSS `@font-face` だけでは、ブラウザ内部の用字系分割により `管理番号A-031`（日英・記号・空白混在）や `あなたは誰ですか`（Chromium / Blink の漢字＋かな分割）が発火しません。`bglyph-shaper.js`（zlib License）を作品ページに読み込むと、フォント内の `cmap` / `GSUB` / `glyf` を直接 **1 行＝単一 run** として評価し、発火区間だけをインライン `<svg>` 字形としてシームレスに描画します（HTML / JS にトリガー語句を書く必要はありません）。

```html
<script src="./bglyph-shaper.js"></script>
<script>
(async function () {
  const font = await BglyphShaper.fetchFont("./ArchiveSeven.woff2");

  // 1. 本文中の要素をその場で単一 run シェーピング（未発火部分は通常テキストのまま保持）
  font.enhanceElements("[data-bglyph-text]");

  // 2. プレイヤーの入力欄を IME 安全に照合プレビュー枠へリアルタイム反映
  font.bindInputPreview(
    document.querySelector("#player-input"),
    document.querySelector("#player-preview")
  );
})();
</script>
```

### 主な API（`window.BglyphShaper` / CommonJS `require`）

| 関数 / メソッド | 役割 |
|---|---|
| `await BglyphShaper.loadFont(fontBytes, options?)` | `.ttf` / `.woff2` バイト列から単一 run シェーパインスタンスを生成します（WOFF2 展開は自動で Web Worker 実行）。同期版 `loadFontSync`・URL 取得版 `fetchFont` も利用可能。 |
| `font.shapeLine(line, options?)` / `font.shapeText(text, options?)` | 改行以外の全文字（漢字・かな・英数字・空白・記号）を分割せず単一 run として `GSUB` を適用し、グリフ列と置換区間を返します。 |
| `font.renderToElement(el, text, options?)` | XSS 安全な DOM API のみで描画します（既定 `mode: "hybrid"` は未発火文字を通常テキストノード、発火区間をベースライン整合済みインライン `<svg>` として描画。`mode: "svg"` は全字形を `<svg>` 描画）。 |
| `font.bindInputPreview(inputEl, previewEl, options?)` | `<input>` / `<textarea>` の値を日本語 IME 変換を壊さずに `previewEl` へリアルタイム描画します。 |
| `font.enhanceElements(selectorOrNodes, options?)` | 指定セレクタまたは要素群のテキストを一括で単一 run シェーピング表示に変換します。 |
| `font.renderToSVGString(text, options?)` | DOM 非依存（Node.js 等でも利用可能）の単体 `<svg>` 文字列を生成します。 |

### 作品設計時の注意

- **HTML / JS ソースに正解パスフレーズを書かないでください：** クライアント側で `if (input === "答え")` のような判定を書くとページのソースを見るだけで答えが分かります。`BgatUnlocker.extractAttachment(...)` にプレイヤーの入力を直接渡せば、正解パスフレーズを HTML/JS 側に一切持たずに暗号学的な解錠判定ができます。
- **ID は `item-01` のように中立的に：** 添付 `id` と表示ルールのトリガー語句は公開データです。秘密の答えやネタバレになるファイル名は `id` に入れず、暗号化される格納名（`name`）側に設定してください。

---

# BloodyGlyphantom Standalone Browser Unlocker Reference (English)

`examples/browser-unlocker/` provides a zero-dependency, zlib-licensed reference library ([`bgat-unlocker.js`](./bgat-unlocker.js)) and archival ledger UI ([`index.html`](./index.html)) enabling players to inspect and unlock `BGAT` v1 and passphrase-protected `BGAT` v2 attachments from `.ttf` and `.woff2` fonts directly in any modern browser—without installing `bglyph`, contacting a backend server, or loading external CDNs.

- **Works via `file://` or static hosting:** Double-click `index.html` locally or deploy `index.html`, `tokens.css`, `styles.css`, and `bgat-unlocker.js` alongside your story's `.woff2` font.
- **Bit-exact compatibility with `bglyph` (`libsodium 1.0.20`):** Normalizes passphrases to Unicode NFC UTF-8 (`1..1024` bytes, preserving whitespace, case, and fullwidth/halfwidth distinctions), derives 32-byte keys with `Argon2id` v1.3 inside a background Web Worker, authenticates canonical `BGAT` v2 AAD with `XChaCha20-Poly1305` IETF, and verifies inner `BGP2` SHA-256 digests and single-segment portable filenames before exposing any bytes.
- **Embeddable in custom narrative web apps:** Copy `bgat-unlocker.js` into your story site and pass the player's input directly to `await BgatUnlocker.extractAttachment(fontBytes, "item-01", playerInput)`—never hardcode the answer string in your webpage JavaScript!
- **Cross-browser single-run OpenType shaping (`bglyph-shaper.js`):** Copy `bglyph-shaper.js` alongside your `.woff2` font to evaluate `cmap` + `GSUB` + `glyf` as a single unified run per line, eliminating OS and browser run-segmentation differences (including mixed CJK + ASCII triggers like `管理番号A-031` and Chromium Blink's Kanji + Kana splits like `あなたは誰ですか`) without exposing any trigger strings in HTML or JavaScript.

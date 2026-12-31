# 物語サイト・ARG 組み込みマニュアル — フォント内添付のブラウザ解錠ガイド

[English Manual (STORY_EMBEDDING_GUIDE.md)](./STORY_EMBEDDING_GUIDE.md) | [トップ説明書 (../README.ja.md)](../README.ja.md) | [ブラウザ解錠リファレンス実装 (../examples/browser-unlocker/)](../examples/browser-unlocker/README.md)

このマニュアルでは、**BloodyGlyphantom（`bglyph`）** で制作したフォント（`.woff2` / `.ttf`）と、同梱の外部依存ゼロ JavaScript ライブラリ **[`bgat-unlocker.js`](../examples/browser-unlocker/bgat-unlocker.js)**（添付解錠用）および **[`bglyph-shaper.js`](../examples/browser-unlocker/bglyph-shaper.js)**（ブラウザ・OS 間の組版 run 分割差吸収用）を組み合わせて、**プレイヤーに専用アプリをインストールさせずに Web ブラウザ上の物語画面だけで手がかり表示と添付資料の解錠を完結させる方法**を解説します。

---

## 1. この仕組みの全体像とメリット

1 つの `.woff2`（または `.ttf`）ファイルの中に、**役割が完全に独立した 2 つの層**を同居させることができます。

```mermaid
flowchart LR
  subgraph Font["単一の配布フォント (ArchiveSeven.woff2)"]
    GSUB["1. 表示トリガー層 (cmap / GSUB / glyf)<br/>例: 「最後の通報」→ カセットの線画<br/>例: 「第七倉庫」→ QRコード字形"]
    BGAT["2. 添付アーカイブ層 (BGAT v2)<br/>item-01: 暗号化された音声 (.wav)<br/>item-02: 暗号化された報告書 (.pdf)<br/>item-03: 公開テキスト (保護なし)"]
  end

  CSS["Webページの @font-face (CSSのみ)"] --> GSUB
  GSUB --> View["本文や入力欄で特定の語句を打つと<br/>絵やQRコードが浮かび上がる<br/>(復号・再生は一切起きない)"]

  Player["プレイヤーが物語で得た<br/>パスフレーズを入力"] --> JS["bgat-unlocker.js<br/>(Web Worker ローカル処理)"]
  BGAT --> JS
  JS --> Out["認証成功した ID だけ復号<br/>・画面内の音声/画像/文書枠に表示<br/>・またはファイルとして保存"]
```

### Web ミステリー・ARG 制作における利点

1. **「ページのソースを表示」や DevTools を見られても答えがバレない**
   - 一般的な Web 謎解きでありがちな `if (pass === "午前零時のカセット") location.href = "secret_9f8a.wav";` という実装では、ブラウザの開発者ツール（ソース表示や Network タブ）を開かれると正解文字列も隠しファイルの URL も見えてしまいます。
   - `BGAT` v2 ＋ `bgat-unlocker.js` では、**Web ページ側の HTML / JavaScript に正解パスフレーズを一切書きません**。プレイヤーの入力値から `Argon2id`（v1.3、64 MiB メモリコスト）で 256-bit 鍵を導出し、`XChaCha20-Poly1305` の認証タグが一致したときだけ復号できるため、正しいパスフレーズを知らない限り **格納されているファイル名（`.wav` か `.pdf` か）すら判別できません**。
2. **バックエンドサーバー不要（完全静的サイト／オフライン動作）**
   - 判定用の API サーバーやデータベースを用意する必要がありません。GitHub Pages、Cloudflare Pages、Netlify、Vercel、Neocities、itch.io（HTML5）、あるいはローカルに配布した HTML フォルダ（`file://` ダブルクリック）だけでそのまま動作します。
3. **表示用 Web フォントと添付コンテナを 1 ファイルに集約**
   - ページの `@font-face` で読み込んでいる `./ArchiveSeven.woff2` をそのまま `fetch("./ArchiveSeven.woff2")` で解錠処理にも使えるため、ブラウザキャッシュが効き、フォントを二重に配布する必要がありません。

---

## 2. ステップ 1：`bglyph` で物語用フォントを作る

まず `bglyph`（デスクトップ GUI または CLI）で、**表示ルール** と **保護付き添付ファイル** を持つフォントを書き出します。

### デスクトップ GUI で作る場合

1. `bglyph gui`（macOS では `BloodyGlyphantom.app`）を起動し、ベース書体と表示用ルール（例：`最後の通報` → カセット画像、`第七倉庫` → QR コード）を設定します。
2. 上部バーの **「添付ファイル」** タブを開き、埋め込みたい音声・PDF・画像・テキスト等を追加します。
3. 謎解きで解錠させたい項目を選び、**「パスフレーズで保護」** をオンにします。
   - **重要：** 添付 `id` は公開データなので、答えやネタバレになる名前（`cassette_recording` など）ではなく、自動提案される **`item-01`、`item-02`** のような中立的な ID にしておきます。本来のファイル名（`通報記録.wav` など）は **「格納名（Name）」** 欄に設定してください（保護オン時は格納名ごと暗号化されます）。
4. **「TTF + WOFF2 書き出し」** を押し、ダイアログで各 ID のパスフレーズ（例：`item-01` に `午前零時のカセット`、`item-02` に `第七調査室の封蝋`）を入力して書き出します。

### CLI で作る場合

`project.json`（`schemaVersion: 2`）を用意して `bglyph build` を実行するか、既存の `.woff2` / `.ttf` に `bglyph attachments add --protect` で直接追加できます。

```sh
# 対話モード（端末エコー抑止でパスフレーズを2回入力）
bglyph build project.json --format ttf,woff2 --out dist
```

書き出された `dist/ArchiveSeven.woff2`（およびベースフォントのライセンス文書 `OFL.txt` / `FONT_LICENSE_NOTICE.txt`）を Web サイト側で使います。

---

## 3. ステップ 2：最小構成の物語ページを作る

[`examples/browser-unlocker/bgat-unlocker.js`](../examples/browser-unlocker/bgat-unlocker.js) をコピーし、書き出した `.woff2` と同じフォルダに配置します。

### 推奨フォルダ構成

```text
my-story-site/
├── index.html                  # 物語ページ本体
├── bgat-unlocker.js            # 添付解錠用（examples/browser-unlocker/bgat-unlocker.js）
├── bglyph-shaper.js            # 任意：単一 run 組版統一用（日英混在・漢字＋かな混在トリガーを使う場合）
├── ArchiveSeven.woff2          # bglyph で書き出した WOFF2 フォント
├── OFL.txt                     # ベースフォントのライセンス文書（再配布条件に従い同梱）
└── FONT_LICENSE_NOTICE.txt     # ライセンス案内
```

### コピペで動く最小 HTML テンプレート

以下は、①物語テキストの組版トリガー表示と、②パスフレーズによる `item-01` 解錠フォームを備えた最小構成です。

```html
<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>旧市庁舎 第七資料室 照合端末</title>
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
      line-height: 1.7;
    }
    /* 物語テキストやプレイヤーのメモ欄に生成フォントを適用 */
    .story-manuscript {
      font-family: "Archive Seven", sans-serif;
      font-variant-ligatures: common-ligatures;
      font-feature-settings: "liga" 1;
      font-size: 1.5rem;
      white-space: nowrap; /* 大サイズ画像・QRトリガーが改行で分割されるのを防ぐ */
    }
    .terminal-box {
      margin-top: 2rem;
      padding: 1.25rem;
      border: 2px solid #222;
    }
  </style>
</head>
<body>
  <h1>第七資料室 記録照合端末</h1>

  <!-- 1. OpenType 組版による視覚手がかり（ここでは復号は起きない） -->
  <p>残されたメモ：</p>
  <p class="story-manuscript">最後の通報</p>

  <!-- 2. 添付資料（item-01）の解錠フォーム -->
  <section class="terminal-box">
    <h2>証拠資料 [item-01] 復号照合</h2>
    <form id="unlock-form">
      <label for="pass-input">照合パスフレーズ：</label>
      <input id="pass-input" type="password" autocomplete="off" required>
      <button id="unlock-btn" type="submit">照合して取り出す</button>
    </form>
    <p id="status-msg" role="status"></p>
  </section>

  <script src="./bgat-unlocker.js"></script>
  <script>
    // フォントのバイト列を初回のみ取得してキャッシュ
    let cachedFontBytes = null;
    async function getStoryFontBytes() {
      if (!cachedFontBytes) {
        const res = await fetch("./ArchiveSeven.woff2");
        if (!res.ok) throw new Error("フォントの読み込みに失敗しました");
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
      const passphrase = passInput.value; // 前後空白も意味を持つため .trim() しない
      unlockBtn.disabled = true;
      statusMsg.textContent = "照合中...";

      try {
        const fontBytes = await getStoryFontBytes();
        // Web Worker 上で Argon2id13 鍵導出 + XChaCha20-Poly1305 認証復号を実行
        const item = await BgatUnlocker.extractAttachment(fontBytes, "item-01", passphrase);

        passInput.value = ""; // 入力欄の秘密を消去
        statusMsg.textContent = `照合成功：${item.name}（${item.length} bytes）を復号しました。`;
        BgatUnlocker.triggerDownload(item);
        item.bytes.fill(0); // メモリ上の平文コピーを消去
      } catch (err) {
        // 世界観に合わせたエラー文言へ差し替えることも可能（第4節参照）
        statusMsg.textContent = err.localized ? err.localized("ja") : err.message;
      } finally {
        unlockBtn.disabled = false;
      }
    });
  </script>
</body>
</html>
```

> [!TIP]
> 日本語パスフレーズを `<input>` の `keydown` イベントで独自処理する場合は、漢字変換の確定 Enter で誤送信されないよう `if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229)` を必ず確認してください（上記のように `<form>` の `submit` イベントを使う場合はブラウザ標準で適切に処理されます）。

---

## 4. 演出パターン別の実践レシピ集

ファイルとしてダウンロードさせる以外にも、復号された `item.bytes`（`Uint8Array`）と `item.name` を使って物語画面の内部に直接資料を浮かび上がらせることができます。

### レシピ A：解錠した音声（`.wav` / `.mp3`）を画面内の `<audio>` プレイヤーにセットする

いきなり音を自動再生するのではなく、画面内に隠れていたプレイヤー UI を出現させてユーザー自身の操作で再生させるパターンです。

```js
let currentAudioUrl = null;

async function unlockAudioPlayer(fontBytes, passphrase) {
  const item = await BgatUnlocker.extractAttachment(fontBytes, "item-01", passphrase);
  if (currentAudioUrl) URL.revokeObjectURL(currentAudioUrl);

  const blob = new Blob([item.bytes], { type: "audio/wav" });
  item.bytes.fill(0);
  currentAudioUrl = URL.createObjectURL(blob);

  const player = document.getElementById("cassette-player");
  player.src = currentAudioUrl;
  player.hidden = false; // <audio id="cassette-player" controls hidden></audio>
}
```

### レシピ B：解錠した機密テキストや画像をページ内の端末枠に表示する

> [!CAUTION]
> 復号したテキストを画面に表示する際は、XSS 防止のため **`innerHTML` ではなく必ず `textContent`（または `<pre>` の `textContent`）** を使ってください。

```js
async function unlockDocumentIntoView(fontBytes, id, passphrase) {
  const item = await BgatUnlocker.extractAttachment(fontBytes, id, passphrase);

  if (item.name.endsWith(".txt") || item.name.endsWith(".md")) {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(item.bytes);
    item.bytes.fill(0);
    // 安全にプレーンテキストとして端末枠へ流し込む
    document.getElementById("decrypted-log").textContent = text;
  } else if (item.name.endsWith(".png") || item.name.endsWith(".jpg")) {
    const mime = item.name.endsWith(".png") ? "image/png" : "image/jpeg";
    const url = URL.createObjectURL(new Blob([item.bytes], { type: mime }));
    item.bytes.fill(0);
    document.getElementById("decrypted-photo").src = url;
  }
}
```

### レシピ C：公開索引（`inspectFont`）から「ロック中一覧」を自動生成する

複数の添付（`item-01`、`item-02`、`item-03`...）を入れておき、ページを開いた時点ではパスフレーズなしで「何件の資料が眠っているか」だけを一覧表示するパターンです。

```js
const info = BgatUnlocker.inspectFont(fontBytes);
// info.bgatVersion -> 1 または 2
// info.entries -> [
//   { id: "item-01", protection: "passphrase", locked: true, length: 48127, ... },
//   { id: "item-02", protection: "passphrase", locked: true, length: 19540, ... },
//   { id: "item-03", protection: "none", locked: false, name: "案内.txt", length: 128, sha256: "..." }
// ]
```

- `entry.locked === false` の項目は第 3 引数 `passphrase` を省略して `await BgatUnlocker.extractAttachment(fontBytes, entry.id)` で即座に取り出せます。
- `entry.locked === true` の項目には `entry.name` が存在しないため、解錠されるまでファイル名は秘匿されます。

### レシピ D：別の場所（SNS や配布物）で手に入れたフォントをプレイヤーにドロップさせる

Web サーバー側にフォントを置かず、プレイヤーが別のルートで入手した `.ttf` や `.woff2` ファイルを「照合端末ページ」へドラッグ＆ドロップして解錠する演出です（`file://` のローカル HTML でも動作します）。

```js
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;
  const fontBytes = new Uint8Array(await file.arrayBuffer());
  const info = BgatUnlocker.inspectFont(fontBytes);
  console.log(`${file.name}: ${info.attachmentCount} 件の添付を検出`);
});
```

完全な動作実装は [`examples/browser-unlocker/index.html`](../examples/browser-unlocker/index.html) をそのまま参照・流用できます。

### レシピ E：`bglyph-shaper.js` で OS・ブラウザ間の組版 run 分割差（日英混在・漢字＋かな混在）を吸収する

CSS の `@font-face` のみ、あるいはプレイヤーが OS のローカルテキストエディタに `.ttf` をインストールして使う場合、OS・ブラウザの組版エンジン（Script Itemizer / `RunSegmenter`）が GSUB 評価前に Unicode の用字系ごとに文字列を分割するため、以下の差が生じます。

| トリガーの構成例 | macOS 単体（テキストエディット / Pages / Safari） | Chrome / Edge 単体（CSS `@font-face`） | Windows / Linux エディタ単体（メモ帳 / Word / GNOME / Kate / VS Code） | Web + `bglyph-shaper.js` |
|---|---|---|---|---|
| **単一用字系**（`旧市庁舎` / `あなたはだれですか` / `アーカイブ` / `warehouse`） | **○ 発火** | **○ 発火** | **○ 発火** | **○ 発火** |
| **漢字＋かな混在**（`あなたは誰ですか`） | **○ 発火** | **✕ 不発**（Blink で分割） | **✕ 不発**（DirectWrite / Pango / Qt で分割） | **○ 発火** |
| **日英・空白混在**（`管理番号A-031` / `管理番号Ａー０３１`） | **✕ 不発** | **✕ 不発** | **✕ 不発** | **○ 発火** |

- **ローカルテキストエディタ配布時の指針：** Windows のメモ帳・Word（DirectWrite / Uniscribe）や Linux の GNOME Text Editor・Kate・LibreOffice（GTK/Pango・Qt）、Electron 系（VS Code・Obsidian）でも `Han`（漢字）と `Hiragana`／`Katakana`／`Latin` は別 run に分割されます。OS のテキストエディタ上で直接タイプさせる作品では、単一用字系のトリガー（漢字のみ・かなのみ・英数のみ）を選んでください。
- **Web 物語ページでの統一解決策：** Web ページに **[`bglyph-shaper.js`](../examples/browser-unlocker/bglyph-shaper.js)** を追加すると、同じ `.woff2`（または `.ttf`）の `cmap` / `GSUB` / `glyf` テーブルを JS 側で直接読み取り、**1 行を分割なしの単一 run として `GSUB` を適用**します。

- **HTML / JS にトリガー語句を一切書かないためネタバレしません**（フォントバイナリ内の OpenType テーブルを直接評価します）。
- **既存の書き出し済み `.woff2` / `.ttf` を作り直す必要はありません。**
- 既定の `mode: "hybrid"` では、**未発火の通常テキストは標準の DOM テキストノードのまま残し、発火したトリガー区間だけをベースライン整合済みのインライン `<svg>`（`fill="currentColor"`、`1em` スケール）として描画**するため、文字・URL・画像・QR の全ルール種別が全ブラウザ・全 OS で同一に表示されます。

```html
<!-- 1. 本文中の段落（data-bglyph-text を付けた要素が単一 run で描画される） -->
<p class="story-manuscript" data-bglyph-text>
  調査記録：管理番号A-031 / あなたは誰ですか
</p>

<!-- 2. プレイヤーが自由に文字を打ち込める照合入力欄とリアルタイムプレビュー -->
<label for="memo-input">調査メモ入力：</label>
<textarea id="memo-input" rows="3">管理番号A-031</textarea>
<div id="memo-preview" class="story-manuscript"></div>

<script src="./bglyph-shaper.js"></script>
<script>
  (async () => {
    // @font-face や bgat-unlocker.js と同じ .woff2 を共有可能（WOFF2 展開は自動で Web Worker 実行）
    const shaper = await BglyphShaper.fetchFont("./ArchiveSeven.woff2");

    // 本文中の要素を一括で単一 run シェーピング
    shaper.enhanceElements("[data-bglyph-text]");

    // 入力欄の値を日本語 IME 変換を壊さずにプレビュー枠へリアルタイム反映
    shaper.bindInputPreview(
      document.getElementById("memo-input"),
      document.getElementById("memo-preview")
    );
  })();
</script>
```

> [!NOTE]
> `<input>` や `<textarea>` 要素の内部には HTML / `<svg>` を配置できず、日本語 IME 変換中に `.value` を直接書き換えると入力が崩れます。プレイヤーが打ち込む欄で単一 run 統一組版を使う場合は、上記 `shaper.bindInputPreview(inputEl, previewEl)` のように **入力欄のすぐ下に照合プレビュー枠（モニター表示枠）を並べる構成** にしてください。

### レシピ F：純 CSS・フォント単体の複数区間合成（`slices` / `overlay` / `reveal`）と `bglyph-shaper.js` の使い分け

漢字・かな混在（`最後の通報` → `最後 | の | 通報`）や日英混在（`旧市庁舎B2` → `旧市庁舎 | B2`）のように組版 run が分割される場面では、作品の配布形態に応じて次の 2 方式を使い分けられます。

| 方式 | JavaScript | 全文一致時のみ発火か | `<textarea>` や OS エディタ直接入力 | 向いている用途 |
|---|---|---|---|---|
| **`bglyph-shaper.js`（レシピ E）** | 必要（外部依存ゼロの同梱 JS） | **はい**（1 行を単一 run として厳密に `GSUB` 評価。`COLR` v0 / `CPAL` v0 色レイヤー描画にも対応） | 隣接モニター枠（`bindInputPreview`）で対応 | Web 物語ページで一般文への副作用ゼロのまま `管理番号A-031` や `あなたは誰ですか` を全ブラウザ統一発火させたい場合 |
| **複数区間の描画方式（① `slices` / ② `overlay` / ③ `reveal`。文章・URL・画像・QRコード）** | **不要**（純 CSS `@font-face`・フォント単体） | **いいえ**（区間ごとの局所置換・配置の合成） | **そのまま対応**（`liga`・③は `COLR` v0 対応環境） | JS 無効ページ、フォントファイル単体配布、分割ボックス演出、文字の黒画の中に微細な絵を潜ませる演出（③ `reveal`） |

- **2 つの言葉がそろうと読める QRコード：** `overlay` を QRコードに使うと、「旧市庁舎」だけ、「B2」だけではただの模様で、「旧市庁舎B2」と続けて書いたときだけスマートフォンで読めるコードになります。明るい背景に暗い文字色で、`verify` が示す推奨サイズ以上（例のコードでは 128 px 以上）で表示してください。片方の層から内容を推測できないことは保証しないので、秘密を守る用途には使わず、演出として使ってください。
- **黒い四角に潜む QRコード：** `reveal` で `■` の中に隠せます。`■` は `inkColor` と同じ背景色の上に置いてください。
- 16 通りの設定例は [`examples/06-all-sixteen.json`](../examples/06-all-sixteen.json) にあります。
- JS を 1 行も使わない純 CSS 比較ページのリファレンスとして [`examples/composition-browser/index.html`](../examples/composition-browser/index.html) を同梱しています（`bglyph-shaper.js` とは完全に分離しており、ブラウザ本来のシェーピングと `COLR` v0 描画を検証できます）。
- ③ `reveal` を純 CSS で物語ページに載せる際は、要素の `background-color` をルールの `inkColor` と厳密に一致させ（例：`inkColor: "#FFFFFF"` なら `background: #ffffff; color: #111111;`）、`letter-spacing: 0` および `white-space: nowrap` を指定して字間や改行による位置ずれを防いでください。

---

## 5. API リファレンスとエラーコードの出し分け

### 公開メソッド（`BgatUnlocker`）

- **`BgatUnlocker.inspectFont(fontBytes, options?)`**（同期）
  - `.ttf` / `.woff2` のコンテナと `BGAT` v1 / v2 の公開索引を検査して返します。パスフレーズは不要です。
- **`await BgatUnlocker.extractAttachment(fontBytes, id, passphrase?, options?)`**（非同期 Promise）
  - 指定 `id` を検証・復号し、`{ id, protection, name, length, sha256, bytes: Uint8Array }` を返します。
  - ブラウザ環境では既定で自動的にインライン **Web Worker** を起動して `Argon2id` を実行するため、アニメーションやスクロールを止めません（`{ useWorker: false }` でメインスレッド実行も可能）。
- **`await BgatUnlocker.verifyAttachment(fontBytes, id, passphrase?, options?)`**（非同期 Promise）
  - 認証と SHA-256 検証のみを行い、復号バイト列を内部で即座にゼロ消去した上で `{ id, protection, verified: true, name, length, sha256 }` を返します。
- **`await BgatUnlocker.extractAttachments(fontBytes, requests, options?)`**（非同期 Promise）
  - `[{ id: "item-01", passphrase: "..." }, { id: "item-03" }]` のように複数件をまとめて検証し、復号後ファイル名の重複がないことを確認してから配列で返します（1 件でも失敗すると全件破棄されます）。
- **`BgatUnlocker.triggerDownload(extractedItem)`**
  - `{ name, bytes }` をローカルファイルとしてブラウザに保存させます。

### 公開メソッド（`BglyphShaper` — 単一 run 組版統一用）

- **`await BglyphShaper.loadFont(fontBytes, options?)`** / **`await BglyphShaper.fetchFont(url, options?)`** / **`BglyphShaper.loadFontSync(fontBytes, options?)`**
  - `.ttf` / `.woff2` から `cmap`・`GSUB`・`hmtx`・`loca`・`glyf` を読み込み、`shaper` インスタンスを返します（ブラウザ上の `.woff2` 展開は既定でインライン Web Worker で非同期実行）。
- **`shaper.renderToElement(targetEl, text, options?)`**
  - `innerHTML` を一切使わない XSS 安全な DOM 操作のみで `targetEl` に単一 run 組版結果を描画し、`{ lineCount, substitutedSegmentCount, substitutedGlyphCount }` を返します。`{ liga: false }` で合字無効化、`{ mode: "svg" }` で全字形 `<svg>` 描画に切り替え可能です。
- **`shaper.bindInputPreview(inputEl, previewEl, options?)`**
  - `<input>` / `<textarea>` の入力イベント（IME 変換確定を含む）を監視して `previewEl` を自動更新します（`{ update(), destroy() }` を返却）。
- **`shaper.enhanceElements(selectorOrElements, options?)`**
  - セレクタまたは要素配列の各テキストを単一 run 組版で一括置換描画します。
- **`shaper.shapeText(text, options?)`** / **`shaper.renderToSVGString(text, options?)`**
  - 低レベルなグリフ配列の取得や、Node.js・事前描画向けの単体 `<svg>` 文字列出力を行います。

### 主なエラーコード（`err.code`）と物語向けの文言カスタマイズ例

例外は `BgatUnlocker.BgatError` として送出されます。標準の日英メッセージ（`err.localized("ja")` / `err.localized("en")`）をそのまま使うほか、`err.code` で作品の世界観に合った台詞へ分岐できます。

| `err.code` | 発生条件 | 物語サイトでの表示文言例 |
|---|---|---|
| `ATTACHMENT_AUTH_FAILED` | パスフレーズが違う、または暗号文が改ざんされている | 「照合失敗：記録された封蝋と一致しません。」 |
| `EMPTY_PASSPHRASE` | 空文字が送信された | 「照合語句を入力してください。」 |
| `PASSPHRASE_TOO_LONG` | NFC 正規化後の UTF-8 が 1,024 バイトを超えている | 「入力語句が端末の許容長（1,024 バイト）を超えています。」 |
| `PASSPHRASE_REQUIRED` | 保護項目に対してパスフレーズ未指定で呼び出した | 「この資料はロックされています。」 |
| `UNKNOWN_ATTACHMENT_ID` | 指定した `id` がフォント内に存在しない | 「指定された資料番号は台帳に存在しません。」 |
| `NO_ATTACHMENTS_PRESENT` | `BGAT` テーブルを持たない通常のフォントが渡された | 「この書体ファイルには添付資料が記録されていません。」 |
| `KDF_LIMIT_EXCEEDED` | 外部フォントの KDF コストがブラウザ安全上限を超過 | 「安全上限を超える暗号コストのため読み込みを中止しました。」 |

---

## 6. 公開前のチェックリスト（ネタバレ防止・表記ゆれ・ライセンス）

作品を公開する前に、以下の 5 点を確認してください。

1. **HTML / JS 内に答えやヒントを直書きしていないか**
   - JavaScript の変数名・コメント・テストコードに正解パスフレーズを残さないでください。解錠成否の判定はすべて `BgatUnlocker.extractAttachment` の成功／例外だけに任せます。
2. **公開メタデータ（`id` と表示トリガー）にネタバレがないか**
   - `attachments[].id`（`item-01` 等）と、OpenType 合字の反応語句（`rules[].input`）はフォント内で公開されます。隠したいファイル名や答えは必ず保護項目の格納名（`name`）と中身に入れてください。
3. **パスフレーズの表記ルールをプレイヤーに案内しているか**
   - **OS 間の濁点差（NFC / NFD）は自動吸収されます：** Mac と Windows で「が」「ぱ」等の内部 Unicode 表現が違っても、`bglyph` と `bgat-unlocker.js` の双方が **Unicode NFC** に正規化するため一致します。
   - **空白・大文字小文字・全角半角は厳密に区別されます：** `1`（半角）と `１`（全角）、`Archive` と `archive`、前後のスペースは自動変換されません。入力欄の近くに「すべて全角日本語で入力」「スペースなし」などの入力規則を添えると、プレイヤーが表記ゆれで詰まるのを防げます。
4. **総当たり（ブルートフォース）されにくいパスフレーズ長になっているか**
   - フォントファイル自体はプレイヤーの手元に渡るため、3 桁の数字（`007`）や極端に短い英単語（`cat`）ではオフライン総当たりで突破される可能性があります。`Argon2id`（64 MiB）のコストが活きるよう、**物語の複数の手がかりを組み合わせたフレーズや一文**（例：`午前零時のカセット`、`旧市庁舎地下二階七番扉`）に設定することを推奨します。
5. **ブラウザ間の組版 run 分割特性とフォントライセンスを確認しているか**
   - CSS の `@font-face` のみ（JS シェーパなし）で表示トリガーを使う場合、Chromium（Chrome / Edge）は「漢字」と「ひらがな・カタカナ」で組版区間を分割し、全ブラウザで日英混在も分割されます。CSS のみで完結させる場合は漢字のみ（`旧市庁舎`、`第七倉庫`）またはかなのみのトリガーにし、**`管理番号A-031` や `あなたは誰ですか` のような混在トリガーを Web 上で全ブラウザ共通発火させたい場合は `bglyph-shaper.js`（レシピ E）を併用**してください。
   - Web フォント（`.woff2`）としてサーバーに置いて配信する場合、**ベースにしたフォントのライセンスが改変と Web フォント配信を許可しているか**（SIL OFL 1.1 の場合はライセンス文書の同梱や予約フォント名規定など）と、添付した音声・画像・文書の再配布権利を必ず確認してください。

# BloodyGlyphantom（ブラッディグリファントム / `bglyph`）

[English README (README.md)](./README.md) | [AI エージェント向け提案ガイド (docs/AGENT_GUIDE.md)](./docs/AGENT_GUIDE.md) | [設計・実装記録 (docs/DESIGN.md)](./docs/DESIGN.md)

**BloodyGlyphantom**（コマンド名 `bglyph`）は、特定の言葉に反応する静的 OpenType フォント（`.ttf` および `.woff2`）を人間と AI が共同制作できるデスクトップアプリおよび CLI ツールです。実装言語には **[Blood](https://blood-lang.org/)** を採用し、日本語と英語の両方の表示言語で同一の機能を提供します。

制作したフォントをプレイヤーや読者が文書に適用すると、登録されていない通常の文章はベース書体とまったく同じように読めます。一方、「第七倉庫」や「旧市庁舎」「warehouse」など登録された語句を入力した瞬間、あるいは既存の議事録テキストにその書体を適用した瞬間に、OpenType 組版エンジン自身の `GSUB` 置換と埋め込み `glyf` 輪郭によって、隠された文章・表示用 URL・見取り図（PNG/JPEG から二値化・輪郭化した字形）・読み取り可能な QR コードが現れます。

**プレイヤー側の追加ソフトは一切不要：** 判定と表示はすべて標準の組版エンジン（macOS Core Text、HarfBuzz、Safari/WebKit、Chromium/Blink、Firefox/Gecko 等）の内部だけで完結します。専用ビューア、JavaScript 置換、通信、LLM 推論、外部画像ファイル、設定ファイルの配布は不要です。

---

## ライセンス方針（本体と生成フォントの区別）

- **BloodyGlyphantom 本体（ソースコードおよび実行バイナリ）：** **[MIT License](./LICENSE)**（SPDX 識別子 `MIT`）で提供されます。同梱の第三者素材（`third_party/quirc/LICENSE` の ISC License、サンプル用ベース書体 `assets/sample/BIZUDGothic-Regular.ttf` の SIL Open Font License 1.1 `assets/sample/OFL.txt`）は各素材のライセンス条件と表示を維持しています。
- **生成されたフォント（`.ttf`・`.woff2`）：** **ベースフォントのライセンス条件が適用されます（ツール本体の MIT License は自動適用されません）。**
  - `bglyph` はベースフォントの著作権表示（`name` ID 0）、ライセンス文（`name` ID 13）、ライセンス URL（`name` ID 14）を TTF・WOFF2 の双方でそのまま保持し、書き出し先ディレクトリに必要なライセンス文書（`OFL.txt` および `FONT_LICENSE_NOTICE.txt`）を添付します。
  - 生成フォントの改変・利用・Web 埋め込み・再配布を行う前に、ベースフォントが改変や派生フォントの配布を許可しているか（SIL OFL の予約フォント名規定などの命名条件を含む）を必ず確認してください。ベースフォントの条件が不明な場合は改変・配布が可能と断定せず、配布元の利用規約や同梱のライセンス文書を確認してください。また、追加する画像や文章の権利も個別に尊重してください。

---

## 仕様上の境界と注意事項

- **組版区間（run）内の部分列一致：** 判定単位は同一フォント・同一方向・同一用字系・同一書式でまとめて組版される単一区間（run）内のリテラル部分列一致です。入力欄全体の完全一致や自然言語の意味判定は行いません。また、改行をまたぐ単一トリガーは対象外です。
- **原文の Unicode 文字列は不変：** 表示上の字形（GID）のみが置換されるため、コピー＆ペースト、文字列検索、スクリーンリーダーの読み上げ、DOM 検査では元の Unicode 文字列が使われます。
- **URL は字形表示のみ：** `url` ルールは URL の文字列を字形列として表示するだけであり、外部通信やクリック可能な自動リンク・自動遷移は生成しません。
- **秘密情報の保管・アクセス制御には使用不可：** 配布された `.ttf` / `.woff2` の内部テーブル（`cmap`・`GSUB`・`glyf`）はツールで解析可能です。パスワードや秘密鍵、アクセス制御用の秘匿情報を登録しないでください。

---

## 対応環境

| 環境 | 状態 | 備考 |
|---|---|---|
| macOS arm64 (Apple Silicon) | **動作確認済み** | Blood `0.0.26` によるビルド、CLI、ネイティブ GPU GUI (`pkg/ui`)、プロセス内 Core Text 組版・ラスタライズ、`quirc` による QR 復号、HarfBuzz `hb-shape`、Safari/WebKit（`allowsContentJavaScript = false`）および Chromium（OTS 通過・スクリプト無しの WOFF2+CSS 描画と QR 復号）を確認済み。 |
| Linux (`x86_64` / `aarch64`) | 移植性を考慮した分離構成（本環境では未実行） | コアのフォント生成器・WOFF2 変換・QR 生成／`quirc` 復号・CLI は OS 依存（Core Text）を `#ifdef __APPLE__` で分離済みですが、実機未実行のため動作確認済みとは扱いません。 |

### 対応フォント形式（初版）

- **入力ベース書体：** 横組み・単体・静的な TrueType フォント（`glyf` および `loca` テーブルを持つ `.ttf`）。ベースフォントファイルには一切書き込みません。
- **対応外（理由を明示して診断）：** 可変フォント（`fvar`/`gvar`）、TrueType Collection（`.ttc`）、OpenType-CFF/CFF2 輪郭（`OTTO`、`CFF `、`CFF2`）、WOFF/WOFF2 のベース入力。
- **書き出し形式：** 再現可能な静的 `.ttf` および W3C 規格準拠の `.woff2`（配布用ディレクトリには原稿・`project.json`・提案・ローカルパス・デバッグ情報を混ぜません）。

---

## ビルドと起動手順

1. **固定バージョンの Blood ツールチェーン（`v0.0.26`）を導入：**
   ```sh
   curl -fsSL https://blood-lang.org/install.sh | sh -s -- --version 0.0.26
   export PATH="$HOME/.blood/bin:$PATH"
   blood --version
   ```
   macOS では Xcode Command Line Tools（Clang 16 以上）が必要です。
2. **補助検証ツール（任意・`bglyph doctor` で自動検出）：**
   ```sh
   brew install harfbuzz
   ```
3. **検査・リント・自動テスト・実行ファイルのビルド：**
   ```sh
   blood check
   blood lint
   blood test
   blood build bglyph.main -o build/bglyph
   ```
4. **（macOS）ローカルで開ける `BloodyGlyphantom.app` の作成：**
   ```sh
   ./scripts/bundle_macos_app.sh build
   open build/BloodyGlyphantom.app
   ```

---

## サンプルからフォントを生成する最短手順

### A. CLI による制作・AI 共同編集フロー

```sh
./build/bglyph --lang ja --help
./build/bglyph --lang en --help
./build/bglyph doctor --json

# 1. サンプルプロジェクト（Archive Seven: OFL BIZ UDGothic + 自作平面図 PNG）を作成
./build/bglyph init archive
cd archive

# 2. GUI を別ウィンドウで開いたまま CLI と並行作業することも可能
../build/bglyph gui project.json &

# 3. プロジェクト内容と revision（設定＋参照素材のハッシュ）を確認・検証
../build/bglyph inspect project.json --json
../build/bglyph --lang ja validate project.json --json

# 4. 変更案（init 時に実 revision 付きで生成された changes.example.json）から提案を作成・差分確認・プレビュー・適用
../build/bglyph propose project.json --changes changes.example.json --out reply.proposal.json --json
../build/bglyph diff project.json --proposal reply.proposal.json --json
../build/bglyph preview project.json --proposal reply.proposal.json --text 'あなたは誰ですか' --out proposed.png
../build/bglyph apply project.json --proposal reply.proposal.json --dry-run --json
../build/bglyph apply project.json --proposal reply.proposal.json --json

# 5. TTF と WOFF2 を書き出し、QR 描画と 64〜512px の実画像復号検証を実行
../build/bglyph build project.json --format ttf,woff2 --out dist --json
../build/bglyph preview project.json --text '第七倉庫' --size 256 --out qr.png
../build/bglyph --lang ja verify project.json --out dist --json
```

### B. デスクトップ GUI の開き方と操作（端末不要で完結）

`./build/bglyph gui`（または `open build/BloodyGlyphantom.app`）で起動します。

1. **上部バー：** 新規サンプル作成、既存 `project.json` を開く、保存（`Cmd+S`）、別名保存（`Cmd+Shift+S`）、取り消し／やり直し（`Cmd+Z` / `Cmd+Shift+Z`）、検証、**TTF + WOFF2 書き出し**（`Cmd+E`）、および **日本語 / English** の表示言語切り替え（プロジェクト外の利用者設定に保存され、未保存の編集や選択中ルールを維持したまま即座に切り替わります）。
2. **左ペイン：** ルールの検索・絞り込み、追加（`Cmd+N`）、複製、有効／無効切り替え、削除、警告・エラー印の確認。
3. **中央ペイン：** 反応する語句（トリガー）と出力種別（`text` / `url` / `image`〔ファイル選択＋二値化しきい値スライダー〕 / `qr`〔誤り訂正レベル L/M/Q/H〕）の編集、AI・CLI 変更提案の部分選択チェック・**選択分を仮ビルド**・一括適用・却下、および診断カードからの該当ルールへのジャンプ。
4. **右ペイン：** 生成フォントをプロセス内の Core Text で直接ロードした実描画プレビュー。「一語を試す」「原稿を貼る」の切り替え、合字（`liga`）のオン・オフ、文字サイズ調整、明暗背景切り替え、元書体との並列比較を備えています。原文や表示サイズだけを変えた場合はコンパイル済みフォントをキャッシュ再利用します。

### C. ブラウザでの確認（ローカル WOFF2 + CSS のみ、JavaScript 無効対応）

`dist/ArchiveSeven.woff2` を `examples/browser-test/ArchiveSeven.woff2` に配置し、`examples/browser-test/index.html` を Safari または Chromium 系ブラウザで開くと、JavaScript を無効にした状態でも静的段落と編集可能な `<textarea>` の双方で反応を確認できます。

---

## 終了コードと `--json` 出力仕様

`--json` 指定時は `stdout` に機械可読な JSON のみを出力し、ログは `stderr` に分離されます。コマンド名、オプション、JSON キー、診断コード、終了コードは `--lang ja` と `--lang en` で完全に共通です。

| 終了コード | 意味 |
|---|---|
| `0` | 正常終了 |
| `2` | 入力不備・JSON Schema 違反・ルールや素材の検証エラー |
| `3` | 必須依存コンポーネントの不足 |
| `4` | `revision` の競合（古い変更提案や外部との同時編集） |
| `5` | フォントのビルド・描画・事後検証（`verify`）の失敗 |

---

## 既知の制約

1. **用字系による組版区間（run）の分割（日英混在および Chromium での漢字・かな混在）：**
   - `管理番号A-031` のように日本語と ASCII 英数字や空白が混在するトリガーは、単一 run として組版された場合は反応しますが、ブラウザやエディタが用字系ごとに run を分割すると発火しません。`validate` は `MIXED_SCRIPT_RUN_WARNING` を出し、`管理番号Ａー０３１` のような単一用字系の代替案を提示します。
   - `あなたは誰ですか` のような漢字＋かな混在トリガーは、macOS Core Text・Safari/WebKit・単一 run の HarfBuzz では1つの区間として反応しますが、Chromium 系ブラウザ（Blink）の `RunSegmenter` は漢字（`Hani`）とひらがな（`Hira`）／カタカナ（`Kana`）を別 run に分割するため反応しません。`validate` は `KANJI_KANA_BLINK_RUN_HINT` でこの差を案内します。Chromium Web 表示を対象に含める場合は、漢字のみ（`旧市庁舎`、`第七倉庫`）またはかなのみ（`あなたはだれですか`）のトリガーを推奨します。
2. **大サイズ表示時の CSS 折り返し防止：** Web ページ上で複数文字の日本語 QR／画像トリガーを大きな文字サイズ（`140px`〜`256px` 等）で狭い枠内に配置する場合は、合字置換前の自動改行で語句が分割されないよう `white-space: nowrap` を指定してください（`examples/browser-test/index.html` 参照）。
3. **QR コードの推奨表示サイズ：** QR コードは白背景・黒字を推奨します。`verify` は生成フォントから実際に描画した 64 / 128 / 256 / 512 px の画像を独立デコーダ `quirc` で読み取って実測推奨サイズを表示します（URL 等の Version 3・誤り訂正 M では通常 `128 px` 以上を推奨、64 px ではモジュール解像度不足により復号不可となる場合があります）。
4. **表記ゆれの扱い：** ひらがな／カタカナ、大文字／小文字（`warehouse` と `Warehouse`）、全角／半角、NFC/NFD 合成文字は暗黙に同一視しません。複数の表記に反応させたい場合は、明示的に別ルールとして登録してください。

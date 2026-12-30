# BloodyGlyphantom（ブラッディグリファントム / `bglyph`）

[English README (README.md)](./README.md) | [AI エージェント向け提案ガイド (docs/AGENT_GUIDE.md)](./docs/AGENT_GUIDE.md) | [設計・プロファイリング記録 (docs/DESIGN.md)](./docs/DESIGN.md)

**BloodyGlyphantom**（コマンド名 `bglyph`）は、特定の言葉に反応する静的 OpenType フォント（`.ttf` および `.woff2`）を人間と AI が共同制作できるネイティブデスクトップアプリおよび CLI ツールです。実装言語には **[Blood](https://blood-lang.org/)** を採用し、日本語と英語の両方の表示言語で同一の機能を提供します。

制作したフォントをプレイヤーや読者が文書に適用すると、登録されていない通常の文章はベース書体とまったく同じように読めます。一方、「第七倉庫」や「旧市庁舎」「warehouse」など登録された語句を入力した瞬間、あるいは既存の議事録テキストにその書体を適用した瞬間に、OpenType 組版エンジン自身の `GSUB` 置換と埋め込み `glyf` 輪郭によって、隠された文章・表示用 URL・見取り図（PNG/JPEG から二値化・輪郭化した字形）・読み取り可能な QR コードが現れます。

**プレイヤー側の追加ソフトは一切不要：** 判定と表示はすべて標準の組版エンジン（macOS Core Text、HarfBuzz、Safari/WebKit、Chromium/Blink、Firefox/Gecko、DirectWrite 等）の内部だけで完結します。専用ビューア、JavaScript 置換、通信、LLM 推論、外部画像ファイル、設定ファイルの配布は不要です。

---

## ライセンス方針（本体と生成フォントの区別）

- **BloodyGlyphantom 本体（ソースコードおよび実行バイナリ）：** **[MIT License](./LICENSE)**（SPDX 識別子 `MIT`）で提供されます。同梱の第三者素材（`third_party/quirc/LICENSE` の ISC License、サンプル用ベース書体 `assets/sample/BIZUDGothic-Regular.ttf` の SIL Open Font License 1.1 `assets/sample/OFL.txt`）は各素材のライセンス条件と表示を維持しています。
- **生成されたフォント（`.ttf`・`.woff2`）：** **ベースフォントのライセンス条件が適用されます（ツール本体の MIT License は自動適用されません）。**
  - `bglyph` はベースフォントの著作権表示（`name` ID 0）、ライセンス文（`name` ID 13）、ライセンス URL（`name` ID 14）を TTF・WOFF2 の双方でそのまま保持し、書き出し先ディレクトリに必要なライセンス文書（`OFL.txt` および `FONT_LICENSE_NOTICE.txt`）を添付します。
  - 生成フォントの改変・利用・Web 埋め込み・再配布を行う前に、ベースフォントが改変や派生フォントの配布を許可しているか（SIL OFL の予約フォント名規定などの命名条件を含む）を必ず確認してください。ベースフォントの条件が不明な場合は改変・配布が可能と断定せず、配布元の利用規約や同梱のライセンス文書を確認してください。また、追加する画像や文章の権利も個別に尊重してください。
- **フォント内への添付ファイル（`BGAT` テーブル）：** **添付した各ファイル自身の著作権・ライセンス・利用条件がそのまま適用されます。**
  - 音声・PDF・画像・バイナリ等をフォントに添付しても、それらの権利が BloodyGlyphantom 本体の MIT License やベース書体のライセンスへ自動的に切り替わることはありません。配布前に各添付素材の権利・再配布許諾を個別に確認してください。

---

## 仕様上の境界と注意事項

- **組版区間（run）内の部分列一致：** 判定単位は同一フォント・同一方向・同一用字系・同一書式でまとめて組版される単一区間（run）内のリテラル部分列一致です。入力欄全体の完全一致や自然言語の意味判定は行いません。また、改行をまたぐ単一トリガーは対象外です。
- **原文の Unicode 文字列は不変：** 表示上の字形（GID）のみが置換されるため、コピー＆ペースト、文字列検索、スクリーンリーダーの読み上げ、DOM 検査では元の Unicode 文字列が使われます。
- **URL は字形表示のみ：** `url` ルールは URL の文字列を字形列として表示するだけであり、外部通信やクリック可能な自動リンク・自動遷移は生成しません。
- **秘密情報の保管・アクセス制御には使用不可（添付ファイルも誰でも閲覧可能）：** 配布された `.ttf` / `.woff2` の内部テーブル（`cmap`・`GSUB`・`glyf`・`BGAT`）は誰でも解析・抽出可能です。反応語句（キーワード）は作品内の手がかりであり、**抽出のパスワードではありません**。添付データに暗号化や真正性保証はなく、通常のテキストエディタでの自動再生・自動実行・任意プレビュー・アーカイブ自動展開・外部通信も行いません。パスワードや秘密鍵、個人情報、アクセス制御用の秘匿情報は絶対に埋め込まないでください。

---

## 対応環境と OS ごとの確認範囲

GitHub Actions（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）により、固定バージョンの **Blood `0.0.26`** を用いて macOS・Linux・Windows の 3 OS 上でネイティブビルドおよび継続的テストを実行します。

| 環境 | CI ランナー | 検証範囲 | 備考 |
|---|---|---|---|
| **macOS ARM64** (Apple Silicon) | `macos-15` | `blood check/lint/test`、CLI 一連動作、GUI 状態・非同期ワーカー集約テスト、Cocoa/Metal `.app`＋CLI ビルド、実ウィンドウ初回描画（`--smoke-first-frame`）、プロセス内 **Core Text** 組版・描画、`hb-shape`、`quirc` QR 復号（`64..512 px`）、Safari/WebKit および Chromium での WOFF2+CSS 検証。 | 実機および CI にて実ウィンドウ初回描画（`--smoke-first-frame`）および `BloodyGlyphantom.app` を確認済み。 |
| **Linux x86_64** | `ubuntu-24.04` | `blood check/lint/test`、CLI 一連動作、GUI 状態・非同期ワーカーテスト、Wayland/X11 + `wgpu-native` v29 ネイティブリンク、Xvfb/Lavapipe 実ウィンドウ初回描画＆プレビューテクスチャ転送（`--smoke-first-frame`）、プロセス内 **FreeType + HarfBuzz** 組版・描画、`hb-shape` 検証、`quirc` QR 復号（`64..512 px`）。 | ヘッドレス CI 上では人間による OS 日本語 IME 候補ウィンドウの実操作は未実施。 |
| **Windows x64** | `windows-2025` | `blood check/lint/test`、空白・日本語を含む UTF-8 パスでの CLI 一連動作、GUI 状態・非同期ワーカーテスト、Win32/D3D12/DirectWrite `bglyph.exe` リンク（外部 DLL 依存ゼロ）、Win32/D3D12 WARP 実ウィンドウ初回描画＆プレビューテクスチャ転送（`--smoke-first-frame`）、外部 **`hb-shape.exe`**＋純 Blood TrueType `glyf` 輪郭ラスタライザによる実描画、`quirc` QR 復号（`64..512 px`）。 | Blood `0.0.26` の Windows 対応は実験段階。画像描画は `PATH` 上の `hb-shape.exe` と純 Blood `glyf` ラスタライザを使用（`inProcessPreview: false`）。 |

### 対応フォント形式（初版）

- **入力ベース書体：** 横組み・単体・静的な TrueType フォント（`glyf` および `loca` テーブルを持つ `.ttf`）。ベースフォントファイルには一切書き込みません。
- **対応外（理由を明示して診断）：** 可変フォント（`fvar`/`gvar`）、TrueType Collection（`.ttc`）、OpenType-CFF/CFF2 輪郭（`OTTO`、`CFF `、`CFF2`）、WOFF/WOFF2 のベース入力。
- **書き出し形式：** 再現可能な静的 `.ttf` および W3C 規格準拠の `.woff2`（配布用ディレクトリには原稿・`project.json`・提案・ローカルパス・デバッグ情報を混ぜません）。

---

## GitHub Actions の起動方法と Artifact の入手・実行手順

### ワークフローの起動条件

[`.github/workflows/ci.yml`](./.github/workflows/ci.yml) は以下の条件で自動実行されます。
- `main` ブランチへの `push`
- `main` ブランチ向けの `pull_request`
- GitHub リポジトリ画面の **Actions → CI → Run workflow** ボタンからの手動実行（`workflow_dispatch`）

各ジョブ完了後、実行ページの **Artifacts** 欄から OS・CPU 別の配布アーカイブを入手できます。
- `bglyph-macos-arm64`（内部に実行権限を保持した `bglyph-macos-arm64.tar.gz`：`bglyph` CLI、`BloodyGlyphantom.app`、サンプル素材、各種ライセンス文書）
- `bglyph-linux-x86_64`（内部に実行権限を保持した `bglyph-linux-x86_64.tar.gz`：`bglyph` 実行ファイル、`lib/libwgpu_native.so`、サンプル素材、各種ライセンス文書）
- `bglyph-windows-x86_64`（`bglyph-windows-x86_64.zip`：`bglyph.exe`、サンプル素材、各種ライセンス文書）

### Artifact の展開と実行

※ GitHub の Web 画面から Artifact をダウンロードすると外側に `.zip` が付きます。macOS・Linux では外側の `.zip` を解凍した後、内側の `.tar.gz` を `tar -xzf` で展開すると実行権限（`+x`）がそのまま保持されます。

#### macOS ARM64
```sh
unzip bglyph-macos-arm64.zip
tar -xzf bglyph-macos-arm64.tar.gz
cd bglyph-macos-arm64

# ブラウザ経由のダウンロードで検疫属性が付与されている場合：
xattr -dr com.apple.quarantine ./bglyph ./BloodyGlyphantom.app 2>/dev/null || true

./bglyph --version
./bglyph init ./my-archive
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
./bglyph init ./my-archive
./bglyph build ./my-archive/project.json --out ./my-archive/dist
./bglyph gui ./my-archive/project.json
```

#### Windows x64（PowerShell 7）
```powershell
Expand-Archive -Path .\bglyph-windows-x86_64.zip -DestinationPath .\unpacked -Force
if (Test-Path .\unpacked\bglyph-windows-x86_64.zip) {
  Expand-Archive -Path .\unpacked\bglyph-windows-x86_64.zip -DestinationPath .\unpacked -Force
}
cd .\unpacked\bglyph-windows-x86_64

.\bglyph.exe --version
.\bglyph.exe init .\my-archive
.\bglyph.exe build .\my-archive\project.json --out .\my-archive\dist
# verify / preview コマンドを使う場合は HarfBuzz の hb-shape.exe を PATH に追加してください
.\bglyph.exe gui .\my-archive\project.json
```

---

## ソースからのビルドと起動手順

1. **固定バージョンの Blood ツールチェーン（`v0.0.26`）を導入：**
   - **macOS / Linux:**
     ```sh
     curl -fsSL https://blood-lang.org/install.sh | sh -s -- --version 0.0.26
     export PATH="$HOME/.blood/bin:$PATH"
     blood --version
     ```
     - **macOS:** Xcode Command Line Tools 16.3 以上（補助検証用に `brew install harfbuzz` 任意）。
     - **Linux (`ubuntu-24.04`):** Clang 19 以上（`BLOOD_CC=clang-19`）、`lld-19`、`libwayland-dev`、`libxkbcommon-dev`、`libxcb1-dev`、`libxcb-randr0-dev`、`libfreetype-dev`、`libharfbuzz-dev`、`libharfbuzz-bin`、`libfontconfig1-dev`、`libdbus-1-dev`、`libvulkan-dev`、および `/usr/local` に配置した `wgpu-native` v29（`.github/workflows/ci.yml` を参照）。
   - **Windows x64:** 公式配布物 `blood-0.0.26-windows-x86_64.zip` を公式 `install.ps1` で導入（封印済み `std-store` の読み取り専用属性および `.blood-proof-mtimes` を保持）し、Visual Studio 2022 `Enter-VsDevShell -Arch amd64`（MSVC x64 + Windows 11 SDK）と `C:\Program Files\LLVM\bin` の LLVM Clang 19 以上（`BLOOD_WIN_DIRECT_LLD=1`）を有効化します（組版検証には `hb-shape.exe` を `PATH` に配置）。
2. **検査・リント・自動テスト・実行ファイルのビルド：**
   ```sh
   blood check
   blood lint
   blood test
   blood build bglyph.main -o build/bglyph
   ```
3. **（macOS）ローカルで開ける `BloodyGlyphantom.app` の作成：**
   ```sh
   ./scripts/bundle_macos_app.sh build
   open build/BloodyGlyphantom.app
   ```
4. **UI 応答性ベンチマークの実行（5件・100件・1,000件データセット）：**
   ```sh
   blood build bglyph.ui_bench.main -o build/bglyph-ui-bench
   ./build/bglyph-ui-bench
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

### B. デスクトップ GUI の開き方と操作（非同期ライブプレビュー）

`./build/bglyph gui`（または `open build/BloodyGlyphantom.app`）で起動します。

1. **上部バー：** 新規サンプル作成、既存 `project.json` を開く、保存（`Cmd+S`）、別名保存（`Cmd+Shift+S`）、取り消し／やり直し（`Cmd+Z` / `Cmd+Shift+Z`）、検証、**TTF + WOFF2 書き出し**（`Cmd+E`：バックグラウンドで実行され、書き出し中も次のルール編集を継続可能）、および **日本語 / English** の表示言語切り替え（未保存の編集や選択中ルールを維持したまま即座に切り替わります）。
2. **左ペイン：** 1,000 件超のルールでも可視行のみを描画する仮想化リストにより軽快に検索・スクロール・選択が可能。追加（`Cmd+N`）、複製、有効／無効切り替え、削除、`O(1)` 診断バッジの確認。
3. **中央ペイン：** 反応する語句（トリガー）と出力種別（`text` / `url` / `image`〔ファイル選択＋二値化しきい値スライダー〕 / `qr`〔誤り訂正レベル L/M/Q/H〕）の編集、AI・CLI 変更提案の部分選択チェック・**選択分を仮ビルド**・一括適用・却下、および診断カードからの該当ルールへの自動スクロールジャンプ。
4. **右ペイン：** バックグラウンドワーカーによる実フォント組版プレビュー（ライブプレビュー中の WOFF2 圧縮はゼロ、連続入力やスライダードラッグ時は最新要求1件に自動集約）。「一語を試す」「原稿を貼る」の切り替え、合字（`liga`）のオン・オフ、文字サイズ調整、明暗背景切り替え、元書体との並列比較を備えています。

### C. ブラウザでの確認（ローカル WOFF2 + CSS のみ、JavaScript 無効対応）

`dist/ArchiveSeven.woff2` を `examples/browser-test/ArchiveSeven.woff2` に配置し、`examples/browser-test/index.html` を Safari または Chromium 系ブラウザで開くと、JavaScript を無効にした状態でも静的段落と編集可能な `<textarea>` の双方で反応を確認できます。

---

## フォントへのファイル添付と抽出（`BGAT` v1）

BloodyGlyphantom は、文字の見え方や合字ルールの組版結果を変えずに、**任意形式の複数ファイル（`.wav`・`.pdf`・`.bin`・`.png`・拡張子なし・0 バイト・NUL を含む任意バイナリ等）を単一の `.ttf` または `.woff2` 本体（独自 OpenType テーブル `BGAT` v1）へ埋め込む**ことができます。

**フォントファイル 1 つだけを受け取った人**は、元の `project.json`・元素材フォルダ・外部索引ファイル・OS へのフォント登録・ネット接続を一切必要とせず、CLI またはネイティブ GUI から添付一覧の確認・SHA-256 整合性検証・選択抽出／全件抽出を行えます。

### 1. 作成者向けの最短手順

#### 方法 A：プロジェクト（`project.json`）から添付して書き出す（CLI / GUI）

`project.json` に省略可能なトップレベル `"attachments"` を追加します（GUI では上部バーまたはルール編集画面の **「添付ファイル (N)」** を開き、素材追加〔プロジェクト外ファイルは `assets/attachments/` へ衝突なく自動コピー〕、ID・格納名・関連ルールの設定、書き出し前の受け渡し一覧確認、**「TTF + WOFF2 書き出し」** で完結します）：

```json
{
  "schemaVersion": 1,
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
    { "id": "call", "path": "assets/attachments/call.wav", "name": "通報記録.wav", "ruleIds": ["call-sign"] },
    { "id": "report", "path": "assets/attachments/report.pdf", "name": "report.pdf", "ruleIds": ["call-sign"] },
    { "id": "notes", "path": "assets/attachments/notes.bin", "name": "notes.bin" }
  ]
}
```

```sh
./build/bglyph build project.json --format ttf,woff2 --out dist --json
./build/bglyph verify project.json --out dist --json
```

書き出し先の `dist/` には元素材ファイルや `project.json` は別途コピーされず、`ArchiveSeven.ttf` と `ArchiveSeven.woff2` の各フォント内部に格納されます。書き出し時には実ファイルをディスクから再読込し、全添付の ID・格納名・長さ・SHA-256 が一致することを検証してから成功を返します。

#### 方法 B：プロジェクトなしで既存の `.ttf` / `.woff2` に単体添付・差し替え・削除する

```sh
# 原本（base.ttf / .woff2）を変更せず、新規ファイルとして添付を追加
./build/bglyph attachments add base.ttf --id call --file call.wav --name "通報記録.wav" --out step1.ttf
./build/bglyph attachments add step1.ttf --id report --file report.pdf --out archive.ttf

# 指定 ID の内容を差し替え（--name 省略時は既存の格納名を維持）
./build/bglyph attachments replace archive.ttf --id call --file revised.wav --out revised.ttf

# 指定 ID を削除（最後の一件を削除すると BGAT テーブル自体を完全に除去）
./build/bglyph attachments remove revised.ttf --id report --out final.ttf

# 再配布前の最終ファイル単体検証
./build/bglyph attachments verify final.ttf --json
```

GUI でもプロジェクトを開かずに `./build/bglyph gui` を起動し、**「添付ファイル → フォントを直接開く」** から `.ttf` または `.woff2` を選んで追加・差し替え・削除をステージングし、**「変更フォントを別名保存...」** で新規フォントとして保存できます（開いているプロジェクトの未保存編集も破棄されません）。

### 2. 受け手向けの最短手順（フォント 1 ファイルのみ）

#### CLI で確認・検証・抽出する（空の作業ディレクトリにフォント 1 つだけがある状態）

```sh
# 1. 添付一覧の確認（未検証の索引表示）と SHA-256 整合性検証
./bglyph attachments list ArchiveSeven.ttf --json
./bglyph attachments verify ArchiveSeven.ttf --json

# 2. 選んだ ID だけ抽出、または全件を抽出
./bglyph attachments extract ArchiveSeven.ttf --id call --out-dir ./selected
./bglyph attachments extract ArchiveSeven.ttf --all --out-dir ./recovered
```

#### ネイティブ GUI で確認・検証・抽出する（端末不要）

1. `BloodyGlyphantom.app` を起動（または `./bglyph gui ArchiveSeven.ttf` / `./bglyph gui ArchiveSeven.woff2` で直接起動）します。
2. **「添付ファイル → フォントを直接開く」** でフォントを選択すると、状態（「検証済み」「添付なし」「破損」「未対応形式」の区別）、格納名、ID、サイズが表示され、詳細欄から **SHA-256 のワンクリックコピー** が可能です。
3. 抽出先フォルダを選び（OS フォルダ選択またはパス欄入力）、対象にチェックを入れて抽出ボタンを押すと、**抽出前の保存先・同名衝突確認パネル** が表示されます（既存ファイルの上書きは拒否、キャンセル可能）。確認後に確定すると検証済みバイト列が直下に保存されます。

### 3. 対応形式・安全上限・外部ツール利用時の注意

- **対応フォント形式：** 単体・静的な TrueType `.ttf` および本ツール対応の `.woff2`。単体添付操作は字形や `GSUB` の再コンパイルを行わず、レンダラー・`hb-shape`・GUI に依存しません。署名テーブル `DSIG` を持つフォントを編集した場合は無効化された署名を除去し `DSIG_STRIPPED` 診断を明示します。`BGSA` / `BGSX` 等の他テーブルは改変せず保持します。
- **信頼しない入力に対する既定上限（環境変数で変更可能）：**
  - SFNT テーブル数上限：`256`（`BGLYPH_MAX_SFNT_TABLES`）
  - 添付件数上限：`256`（`BGLYPH_MAX_ATTACHMENTS`）
  - `BGAT` JSON 索引サイズ上限：`1 MiB`（`BGLYPH_MAX_BGAT_INDEX_BYTES`）
  - 単一添付サイズ上限：`64 MiB`（`BGLYPH_MAX_SINGLE_ATTACHMENT_BYTES`）
  - 添付合計サイズ上限：`256 MiB`（`BGLYPH_MAX_TOTAL_ATTACHMENT_BYTES`）
  - WOFF2 展開後合計サイズ上限：`512 MiB`（`BGLYPH_MAX_WOFF2_DECOMPRESSED_BYTES`）
- **格納名・抽出先の保護：** 格納名は単一のファイル名に限定され、区切り文字・親ディレクトリ `..`・ドライブ指定・制御文字・末尾の空白やピリオド・Windows 予約名（`CON` / `NUL` / `COM1`〜`COM9` / `LPT1`〜`LPT9`）・代替データストリーム・大文字小文字や Unicode 正規化（NFC/NFD）による衝突を拒否します。抽出は指定ディレクトリ直下に限定され、シンボリックリンク／ジャンクション越えや既存ファイル上書きを拒否し、同一ディレクトリ内の一時ファイルで SHA-256 を再検証してからアトミックに確定します。
- **第三者ツールでのサブセット化と再検証：** `fontTools`（`pyftsubset`）等の外部ツールは既定で未知の独自テーブルを削除します。サブセット化で添付を保持する場合は `--no-subset-tables+=BGAT`（または `--passthrough-tables`）を指定し、再配布前に必ず `bglyph attachments verify <final.ttf|final.woff2> --json` で最終ファイルを再検証してください。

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

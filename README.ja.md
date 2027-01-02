<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./BloodyGlyphantom-Logo-Kit/BloodyGlyphantom-Dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./BloodyGlyphantom-Logo-Kit/BloodyGlyphantom.svg">
    <img alt="BloodyGlyphantom" src="./BloodyGlyphantom-Logo-Kit/BloodyGlyphantom.svg" width="640">
  </picture>
</p>

[English README (README.md)](./README.md) | [物語・ARG サイト組み込みマニュアル (docs/STORY_EMBEDDING_GUIDE.ja.md)](./docs/STORY_EMBEDDING_GUIDE.ja.md) | [AI エージェント向け提案ガイド (docs/AGENT_GUIDE.md)](./docs/AGENT_GUIDE.md) | [設計・プロファイリング記録 (docs/DESIGN.md)](./docs/DESIGN.md)

**BloodyGlyphantom**（コマンド名 `bglyph`）は、特定の言葉に反応する静的 OpenType フォント（`.ttf` および `.woff2`）を人間と AI が共同制作できるネイティブデスクトップアプリおよび CLI ツールです。実装言語には **[Blood](https://blood-lang.org/)** を採用し、日本語と英語の両方の表示言語で同一の機能を提供します。

制作したフォントをプレイヤーや読者が文書に適用すると、登録されていない通常の文章はベース書体とまったく同じように読めます。一方、「第七倉庫」や「旧市庁舎」「warehouse」など登録された語句を入力した瞬間、あるいは既存の議事録テキストにその書体を適用した瞬間に、OpenType 組版エンジン自身の `GSUB` 置換と埋め込み `glyf` 輪郭によって、隠された文章・表示用 URL・見取り図（PNG/JPEG から二値化・輪郭化した字形）・読み取り可能な QR コードが現れます。

**プレイヤー側の追加ソフトは一切不要：** 判定と表示はすべて標準の組版エンジン（macOS Core Text、HarfBuzz、Safari/WebKit、Chromium/Blink、Firefox/Gecko、DirectWrite 等）の内部だけで完結します。専用ビューア、JavaScript 置換、通信、LLM 推論、外部画像ファイル、設定ファイルの配布は不要です。

---

## ライセンス方針（本体と生成フォントの区別）

- **BloodyGlyphantom 本体（ソースコードおよび実行バイナリ）：** **[zlib License](./LICENSE)**（SPDX 識別子 `Zlib`）で提供されます。同梱の第三者素材（`third_party/libsodium/LICENSE` の `libsodium 1.0.20`〔ISC License〕、`third_party/quirc/LICENSE` の ISC License）は各素材のライセンス条件と表示を維持しています。**フォントは同梱していません。** 元にするフォントは、使う人が選びます。
- **名前とロゴ：** **zlib License の対象には含まれません。** 紹介やリンクには、そのままの形で自由に使えます。改造版を配るときは、別の名前とロゴにしてください。詳しくは[名前とロゴの利用条件](./BloodyGlyphantom-Logo-Kit/LOGO-TERMS.md#bloodyglyphantomの名前とロゴの利用条件)をご覧ください。
- **生成されたフォント（`.ttf`・`.woff2`）：** **ベースフォントのライセンス条件が適用されます（ツール本体の zlib License は自動適用されません）。**
  - `bglyph` はベースフォントの著作権表示（`name` ID 0）、ライセンス文（`name` ID 13）、ライセンス URL（`name` ID 14）を TTF・WOFF2 の双方でそのまま保持し、書き出し先にライセンスファイル（`OFL.txt` など）と、使ったフォントの一覧（`FONT_LICENSE_NOTICE.txt`）を添えます。ライセンスが見つからないときは添えられないので、注意を出します（[フォントのライセンス](#フォントのライセンスfontlicenses)）。
  - 複数のフォントを組み合わせたときは、**使ったすべてのフォントの条件が適用されます。** 追加したフォントの著作権表示は、生成フォントの中にも入ります。ライセンスは中には入らず、書き出し先に添えるファイルに入ります。
  - 生成フォントの改変・利用・Web 埋め込み・再配布を行う前に、ベースフォントが改変や派生フォントの配布を許可しているか（SIL OFL の予約フォント名規定などの命名条件を含む）を必ず確認してください。ベースフォントの条件が不明な場合は改変・配布が可能と断定せず、配布元の利用規約や同梱のライセンス文書を確認してください。また、追加する画像や文章の権利も個別に尊重してください。
- **フォント内への添付ファイル（`BGAT` テーブル）：** **添付した各ファイル自身の著作権・ライセンス・利用条件がそのまま適用されます。**
  - 音声・PDF・画像・バイナリ等をフォントに添付しても、それらの権利が BloodyGlyphantom 本体の zlib License やベース書体のライセンスへ自動的に切り替わることはありません。配布前に各添付素材の権利・再配布許諾を個別に確認してください。

---

## 仕様上の境界と注意事項

- **組版区間（run）内の部分列一致：** 判定単位は同一フォント・同一方向・同一用字系・同一書式でまとめて組版される単一区間（run）内のリテラル部分列一致です。入力欄全体の完全一致や自然言語の意味判定は行いません。また、改行をまたぐ単一トリガーは対象外です。
- **原文の Unicode 文字列は不変：** 表示上の字形（GID）のみが置換されるため、コピー＆ペースト、文字列検索、スクリーンリーダーの読み上げ、DOM 検査では元の Unicode 文字列が使われます。
- **URL は字形表示のみ：** `url` ルールは URL の文字列を字形列として表示するだけであり、外部通信やクリック可能な自動リンク・自動遷移は生成しません。
- **表示用トリガーと添付復号用パスフレーズの完全分離：**
  - OpenType ルールの反応語句（`rules[].input`）は表示専用（標準テキストエディタが復号・抽出・自動再生なしに合字を表示できるよう `cmap`・`GSUB`・`glyf` は公開）、`attachments[].ruleIds` は制作時の関連付け専用であり、パスフレーズの自動入力・推定・同期・代替には一切使用されません。
  - `"protection": "none"`（保護なし、全件保護なし時は `BGAT` v1）の添付はパスフレーズ不要で取り出せます。
  - `"protection": "passphrase"`（`BGAT` v2）の添付は、`libsodium 1.0.20`（`Argon2id13` 鍵導出＋`XChaCha20-Poly1305` 認証付き暗号）により、**格納ファイル名・平文長・元 SHA-256・ファイル本体**を添付ごとに独立して暗号化・認証します。
  - **保護範囲と運用上の注意：** 保護されるのは**配布フォント（`.ttf` / `.woff2`）内に格納された添付データ**であり、制作中のプロジェクトフォルダ内の原本ファイルや `project.json` は従来どおり平文です。また、添付 ID・件数・暗号文サイズ・公開 KDF/AEAD パラメータ・表示ルールのトリガー語句は公開されるため、保護項目には `item-01` のような中立的な ID を使い、ID や表示ルールに秘密の答えを書かないでください。本機能は保護項目単位の秘匿・改ざん検出を行うものであり、添付の削除防止やフォント全体の作成者証明は保証しません。短い語や作品から容易に推測できる答えには総当たり耐性の限界があり、**忘れたパスフレーズは配布フォントから復旧できません**。

---

## 対応環境と OS ごとの確認範囲

GitHub Actions（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）により、固定バージョンの **Blood `0.0.30`** を用いて macOS・Linux・Windows の 3 OS 上でネイティブビルドおよび継続的テストを実行します。

| 環境 | CI ランナー | 検証範囲 | 備考 |
|---|---|---|---|
| **macOS ARM64** (Apple Silicon) | `macos-15` | `blood check/lint/test`、CLI 一連動作、GUI 状態・非同期ワーカー集約テスト、Cocoa/Metal `.app`＋CLI ビルド、実ウィンドウ初回描画（`--smoke-first-frame`）、プロセス内 **Core Text** 組版・描画、`hb-shape`、`quirc` QR 復号（`64..512 px`）、Safari/WebKit および Chromium での WOFF2+CSS 検証。 | 実機および CI にて実ウィンドウ初回描画（`--smoke-first-frame`）および `BloodyGlyphantom.app` を確認済み。 |
| **Linux x86_64** | `ubuntu-24.04` | `blood check/lint/test`、CLI 一連動作、GUI 状態・非同期ワーカーテスト、Wayland/X11 + `wgpu-native` v29 ネイティブリンク、Xvfb/Lavapipe 実ウィンドウ初回描画＆プレビューテクスチャ転送（`--smoke-first-frame`）、プロセス内 **FreeType + HarfBuzz** 組版・描画、`hb-shape` 検証、`quirc` QR 復号（`64..512 px`）。 | ヘッドレス CI 上では人間による OS 日本語 IME 候補ウィンドウの実操作は未実施。 |
| **Windows x64** | `windows-2025` | `blood check/lint/test`、空白・日本語を含む UTF-8 パスでの CLI 一連動作、GUI 状態・非同期ワーカーテスト、Win32/D3D12/DirectWrite `bglyph.exe` リンク（外部 DLL 依存ゼロ）、Win32/D3D12 WARP 実ウィンドウ初回描画＆プレビューテクスチャ転送（`--smoke-first-frame`）、外部 **`hb-shape.exe`**＋純 Blood TrueType `glyf` 輪郭ラスタライザによる実描画、`quirc` QR 復号（`64..512 px`）。 | Blood `0.0.30` の Windows 対応は実験段階。画像描画は `PATH` 上の `hb-shape.exe` と純 Blood `glyf` ラスタライザを使用（`inProcessPreview: false`）。 |

### 対応フォント形式（初版）

- **入力ベース書体：** 横組み・単体・静的な TrueType フォント（`glyf` および `loca` テーブルを持つ `.ttf`）。ベースフォントファイルには一切書き込みません。
- **組み合わせるフォント：** 文字の種類ごと、または言葉ごとに使うほかのフォントも、同じ形式の `.ttf` に限ります。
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
./bglyph init ./my-archive --font ./my-font.ttf   # 元にするフォント（.ttf）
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
./bglyph init ./my-archive --font ./my-font.ttf   # 元にするフォント（.ttf）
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
.\bglyph.exe init .\my-archive --font .\my-font.ttf   # 元にするフォント（.ttf）
.\bglyph.exe build .\my-archive\project.json --out .\my-archive\dist
# verify / preview コマンドを使う場合は HarfBuzz の hb-shape.exe を PATH に追加してください
.\bglyph.exe gui .\my-archive\project.json
```

---

## ソースからのビルドと起動手順

1. **固定バージョンの Blood ツールチェーン（`v0.0.30`）を導入：**
   - **macOS / Linux:**
     ```sh
     curl -fsSL https://blood-lang.org/install.sh | sh -s -- --version 0.0.30
     export PATH="$HOME/.blood/bin:$PATH"
     blood --version
     ```
     - **macOS:** Xcode Command Line Tools 16.3 以上（補助検証用に `brew install harfbuzz` 任意）。
     - **Linux (`ubuntu-24.04`):** Clang 19 以上（`BLOOD_CC=clang-19`）、`lld-19`、`libwayland-dev`、`libxkbcommon-dev`、`libxcb1-dev`、`libxcb-randr0-dev`、`libfreetype-dev`、`libharfbuzz-dev`、`libharfbuzz-bin`、`libfontconfig1-dev`、`libdbus-1-dev`、`libvulkan-dev`、および `/usr/local` に配置した `wgpu-native` v29（`.github/workflows/ci.yml` を参照）。
   - **Windows x64:** 公式配布物 `blood-0.0.30-windows-x86_64.zip` を公式 `install.ps1` で導入（封印済み `std-store` の読み取り専用属性および `.blood-proof-mtimes` を保持）し、Visual Studio 2022 `Enter-VsDevShell -Arch amd64`（MSVC x64 + Windows 11 SDK）と `C:\Program Files\LLVM\bin` の LLVM Clang 19 以上（`BLOOD_WIN_DIRECT_LLD=1`）を有効化します（組版検証には `hb-shape.exe` を `PATH` に配置）。
2. **検査・リント・自動テスト・実行ファイルのビルド：**
   ```sh
   python3 scripts/fetch_example_font.py   # テストと例で使うフォントを入手（初回のみ）
   blood check
   blood lint
   blood test
   blood build bglyph.main -o build/bglyph
   ```
   テスト、ベンチマーク、`examples/` の例は BIZ UDゴシックを使います。リポジトリには入っていないので、上のスクリプトが Google Fonts のリポジトリから決まった版を `examples/assets/` へダウンロードし、SHA-256 で照合します（Git の管理対象外）。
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

# 1. サンプルプロジェクト（Archive Seven: 選んだフォントのコピー + 自作平面図 PNG）を作成
./build/bglyph init archive --font examples/assets/BIZUDGothic-Regular.ttf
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

`./build/bglyph gui`（または `open build/BloodyGlyphantom.app`）で起動し、上に並ぶ 4 つのステップを順に進めます。どのステップにも、いつでもクリックで移れます（`Cmd+1`〜`Cmd+4`）。

1. **元のフォント：** 元にする `.ttf` を選び、新しいフォントに名前を付けます。フォントは同梱していないので、使えるものがないときのために、無料で改変と再配布もできる日本語フォントの入手先を載せています。言葉の登録はフォントを選ぶ前でもできますが、プレビューと書き出しには必要です。**「＋ フォントを追加...」** で、英字・数字だけ、かなだけなど、**文字の種類ごとに別のフォント**にできます。大きさと上下の位置は **「調整」** で合わせます。フォントごとに、どのライセンスを添えるかも出ます。見つからないときは **「ファイルを選ぶ...」** で選ぶか、自作のフォントなら **「自作などのため、添付しなくてよい」** にチェックを付けます。**「新しいプロジェクト...」**、**「別名で保存...」**（`Cmd+Shift+S`）、**「自動保存」** のスイッチもここにあります。
2. **反応する言葉：** 左で言葉を選ぶか追加し（`Cmd+N`）、中央で何に変わるか（**文章・URL・画像・QR**）を決めます。右のプレビューは編集に合わせて変わります。反応しない環境がある言葉には、入力欄のすぐ下に注意が出ます。同じ内容を出す言葉はいくつでも登録できます。**言葉を打って Enter を押すと札になり**、クリックで直し、「×」で外します。選んだ札の言葉が、右のプレビューと「区切り」に使われます。**文章** は、Enter キーか **「＋ 行を増やす」** で 2 行以上にできます。文章と URL は、**「書体」** でその言葉の出力だけを別のフォントにできます。管理用の ID・QR の読み取りやすさ・提案ファイルの読み込みは **「細かい設定」** に、文章の中での確認・似た言葉・`liga` の切り替え・好きな背景色・元のフォントとの比較は **「ほかの打ち方も試す」** にあります。
3. **隠しファイル（任意）：** フォントの中にファイルを入れます。合言葉（パスフレーズ）もかけられます。
4. **書き出し：** 内容を確かめ、注意があれば **「直す →」** で該当箇所へ移り、書き出します（`Cmd+E`）。書き出し中も編集を続けられます。

上部には **元に戻す・やり直す**（`Cmd+Z` / `Cmd+Shift+Z`）、**開く...**、**保存**（`Cmd+S`）、**隠しファイルを取り出す**（書き出したフォントを選び、中の隠しファイルを取り出す）、明暗テーマ、**EN / 日本語** の切り替えがあります。**自動保存** は最初からオンで、「1 元のフォント」の画面で切り替えられます。

- **ファイルのあるプロジェクト：** 最後の変更から約 1 秒後に保存します。終了・別のプロジェクトを開く・新規作成のときも保存します。前に戻したいときは **「元に戻す」** を使います。その間にほかのプログラムがファイルを変えていた場合は、上書きせずにどうするかを確認します。
- **一度も保存していないプロジェクト：** 下書きとして残り、次にアプリを開くと続きから始められます（異常終了のあとも同じです）。**「保存」** で保存先を選ぶまでは下書きのままです。別のプロジェクトを開く・新規作成のときは、先に保存するかどうかを確認します。

自動保存をオフにすると、未保存の変更があるまま終了・別のプロジェクトを開く・新規作成をするたびに確認します。

下書きと、それに加えた画像・フォント・隠しファイルは、設定ファイルと同じフォルダの `unsaved/` に置かれます（macOS では `~/Library/Application Support/BloodyGlyphantom/unsaved/`。2 つ目の窓は `unsaved-2/`）。保存すると、使っているものが保存先へコピーされ、下書きは消えます。

幅 1020 pt 未満の窓では「編集」と「プレビュー」がタブに分かれます。

プレビューはバックグラウンドで実際のフォントを組んで表示します（WOFF2 圧縮は行わず、連続入力やスライダー操作中は最新の要求だけを処理します）。言葉が 1,000 件を超えても、一覧は軽快に動きます。


### C. ブラウザでの確認（ローカル WOFF2 + CSS のみ、JavaScript 無効対応）

`dist/ArchiveSeven.woff2` を `examples/browser-test/ArchiveSeven.woff2` に配置し、`examples/browser-test/index.html` を Safari または Chromium 系ブラウザで開くと、JavaScript を無効にした状態でも静的段落と編集可能な `<textarea>` の双方で反応を確認できます。

---

## 出力内容 × 描画方式（4 × 4 = 16 通り・Schema v3 / v4）

**何を出すか**（文章・URL・画像・QRコード）と **どう描くか**（そのまま・分割・重ねる・文字に隠す）は、別々に選べます。16 通りすべてがフォント単体で動き、JavaScript・通信・外部画像は使いません。

![16通りの描画例。行は上から文章・URL・画像・QRコード、列は左からそのまま・分割・重ねる・文字に隠す](./docs/images/output-modes.png)

| | そのまま（指定なし） | 分割（`slices`） | 重ねる（`overlay`） | 文字に隠す（`reveal`） |
|---|---|---|---|---|
| **文章（`text`）** | v1 | v4 | v4 | v4 |
| **URL（`url`）** | v1 | v4 | v4 | v4 |
| **画像（`image`）** | v1 | v3 | v3（`algorithm` を書くと v4） | v3 |
| **QRコード（`qr`）** | v1 | v4 | v4 | v4 |

表の v1〜v4 は、その組み合わせに必要な `schemaVersion` です。必要になるまで上がらないので、これまでのプロジェクトは元の版のまま読み書きできます。16 通りを 1 つのフォントに入れた例が [`examples/06-all-sixteen.json`](./examples/06-all-sixteen.json) です。

**複数の言葉を同じ出力に変える（`alsoInputs`）**

1 つの出力に、反応する言葉をいくつでも付けられます。どれを打っても同じものが表示されます。出力はフォントに 1 回だけ入るので（「分割」などで区切り方が違う言葉には、その分の図形が加わります）、言葉を増やしてもサイズはあまり変わりません。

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

2 つ目からの言葉は `alsoInputs` に書き、`schemaVersion: 5` にします。`segments` を省くと、ほかの言葉と両立する区切りを自動で選びます。「文字に隠す」では、隠す位置（`centerEm`）を言葉ごとに指定します。言葉が 1 つだけなら、ファイルの形も版も今までと変わりません。

**複数のフォントを組み合わせる（`font.parts`・`outputFont`）**

土台のフォントに、ほかのフォントの文字を入れて、1 つのフォントにできます。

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

- **文字の種類ごと（`font.parts`）：** `characters` は `latin`（英字・数字）、`kana`（かな）、`kanji`（漢字）、`symbols`（記号）、`missing`（土台にない文字）です。同じ種類は 1 回だけ使えます。追加したフォントにない文字は、土台のままです。
- **言葉ごと（`outputFont`）：** その言葉の文章・URL だけに使います。画像と QRコードには関係しません。そのフォントにない文字は、プロジェクトのフォントで表示します。
- **大きさと位置：** `scale` は 0.5〜2（省くと 1）、`shiftEm` は上に動かす量で -0.5〜0.5（省くと 0）です。単位（em）の違うフォントも、自動で大きさを合わせます。
- **引き継がないもの：** 追加したフォントの字間の自動調整（カーニング）、合字、ヒンティングは入りません。
- **できるのは 1 つのフォント：** 太字のフォントも混ぜられますが、文書作成ソフトの太字ボタンで切り替わるわけではありません。

どちらかを使うと `schemaVersion: 6` になります。使わないプロジェクトは、ファイルの形も版も今までと変わりません。

#### フォントのライセンス（`font.licenses`）

書き出すときに、使ったフォントそれぞれのライセンスを次の順で探して添えます。

1. **決めてあるもの：** 選んだファイル、または「添付しない」という指定。
2. **フォントの横のファイル：** `OFL.txt`、`LICENSE.txt`、`LICENSE`、`FONT_LICENSE.txt` と、その頭にフォント名を付けたもの（`hand-OFL.txt` など）。別の人の著作権表示が入ったファイルは使いません。
3. **フォントの中の記載：** SIL OFL 1.1 と書いてあれば、OFL の全文にそのフォントの著作権表示を付けて添えます。

どれもなければ、GUI は黄色の注意を、CLI は警告（`FONT_LICENSE_UNKNOWN`）を出します。注意が残っていても書き出せます。決めた内容は `project.json` に入り、このときも `schemaVersion: 6` になります。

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

- **使えるファイル：** `.txt`、`.md`、`.pdf` と、`LICENSE` のように拡張子のないものです。10 MB までで、プロジェクトのフォルダの中に置きます（GUI で選ぶと `assets/licenses/` にコピーします）。
- **名前：** 土台のフォントのものは元の名前のまま、ほかのフォントのものは頭にフォント名を付けて書き出します。
- **添えても許可にはなりません：** 改変や再配布を禁じているフォントは、ライセンスを添えても配れません。`bglyph` はその判断をしないので、中身は自分で確かめてください。

**「重ねる」の 2 つの分け方（`algorithm`）**

- **点の模様（`halftone`）：** 文章・URL・画像の既定です。1 枚ずつではどちらも濃さ 50% の模様で、重なると濃淡の差で浮かびます。
- **かけら（`partition`）：** 黒いマスを 1 つずつ、どちらか片方の層にだけ割り当てます。重なると元の図形に戻ります。**QRコードは常にこの方式**で、`polarity` は指定しません（点の模様では QRコードを読み取れません）。文章・URL・画像でも選べます。

![QRコードを重ねる例。左から「旧市庁舎」だけ、「B2」だけ、「旧市庁舎B2」、「旧市庁舎B3」](./docs/images/qr-layers.png)

左から「旧市庁舎」だけ、「B2」だけ、「旧市庁舎B2」、「旧市庁舎B3」です。読み取れるのは「旧市庁舎B2」だけです。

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

**読み取れるかの確認：** `verify` は、できあがった TTF と WOFF2 の両方で、つなげて打った場合と区切りごとに描いた場合を 64・128・256・512・1024 px で描き、QRコードを実際に復号します。片方の言葉だけ、逆順、間に空白、似た言葉でも試します。片方の層だけで読めてしまうときは、読めなくなる `seed` を提案します。

```sh
./build/bglyph build examples/06-all-sixteen.json --format ttf,woff2 --out dist/sixteen --json
./build/bglyph verify examples/06-all-sixteen.json --out dist/sixteen --json
python3 scripts/check_output_modes.py ./build/bglyph --pictures dist/pictures   # 16 通りを 1 つずつ作って検証
```

### 区切りごとに反応する仕組み

通常の OpenType 合字は「トリガー全文が 1 つのシェーピング区間（run）に入っているとき」に発火します。これに対し、ブラウザや OS エディタが漢字・かな境界（`最後の通報` → `最後 | の | 通報`）、日英境界（`旧市庁舎B2` → `旧市庁舎 | B2`）、記号・英字境界（`■REC` → `■ | REC`）で run を分割する環境でも、**JavaScript や専用ビューアを一切使わず静的 `.ttf` / `.woff2` フォント単体の描画だけで 1 枚の画像を成立させる 3 つの方式**（標準合字と合わせて計 4 選択肢）を実装しています。以下は画像を例に説明しますが、文章・URL・QRコードでも同じです。制作者は **出すものとトリガー全文** を登録し、区切り位置と方式を選ぶだけで制作できます。

| GUI の表示名（日本語 / 英語） | `composition.mode` | 単独の区間を描いたとき | 全区間がそろったとき |
|---|---|---|---|
| **そのまま / As is** | *(省略・従来の既定)* | 原則として元の文字 | 同一シェーピング区間内で語句を画像に置換 |
| **分割 / Split** | `"slices"` | その区間に割り当てた絵の断片が見える | 隣り合う断片が隙間なくつながり 1 枚の絵になる |
| **重ねる / Overlay** | `"overlay"` | 被覆率 50% の点模様（`halftone`）、または図形のかけら（`partition`）が見える | 濃淡差（50% 対 100%）から絵や数字が浮かぶ、またはかけらが合わさって元の図形になる |
| **文字に隠す / Hidden in text** | `"reveal"` | 指定背景上で元の字形を保つ（送り幅のみ任意調整可） | 先行区間の文字の黒い画の上に、最終区間が描く背景色の `COLR` v0 ステンシルが重なり絵が浮かぶ |

各方式のサンプルプロジェクトを [`examples/`](./examples/) に同梱しています。試すには、先に `python3 scripts/fetch_example_font.py` で BIZ UDゴシックを入手するか、`examples/assets/BIZUDGothic-Regular.ttf` に置いてください（配布ファイルにはフォントもスクリプトも入っていません）。
- [`examples/01-slices.json`](./examples/01-slices.json) — ① `最後の通報`（`["最後", "の", "通報"]`、`weights: [34, 32, 34]`、カセット画像 `assets/tape.png`）
- [`examples/02-overlay.json`](./examples/02-overlay.json) — ② `旧市庁舎B2`（`["旧市庁舎", "B2"]`、`seed: 217015`、`polarity: "light-on-dark"`、`widthEm: 1.875`、数字画像 `assets/031.png`）
- [`examples/03-reveal.json`](./examples/03-reveal.json) — ③ `最後の通報`（`["最後", "の", "通報"]`、`advanceAdjustEm: [-0.0625, -0.0625, 0]`、`centerEm: [0.9453125, 0.431640625]`、`widthEm: 0.046875`、`inkColor: "#FFFFFF"`）
- [`examples/04-etch.json`](./examples/04-etch.json) — ③ `■REC`（`["■", "REC"]`、`advanceAdjustEm: [0, 0]`、送り幅調整ゼロで `■` の中に大きなカセットを浮かべる設定）
- [`examples/05-custom-keyhole.json`](./examples/05-custom-keyhole.json) — 独自画像（`assets/keyhole.png`）を用い、1 つのフォント内に ① `slices`・② `overlay`・③ `reveal`・`qr` を同居させた汎用実演プロジェクト。
- [`examples/06-all-sixteen.json`](./examples/06-all-sixteen.json) — 16 通りすべてを 1 つのフォントに入れた例（`schemaVersion: 4`）。

### 1. 設定例

新方式を使わないプロジェクトは従来の `schemaVersion: 1`（保護付き添付を使う場合は `2`）のまま維持されます。画像に `output.composition` を使う場合は `schemaVersion: 3`、文章・URL・QRコードに使う場合と `algorithm` を書く場合は `schemaVersion: 4`、1 つのルールに複数の言葉（`alsoInputs`）を付ける場合は `schemaVersion: 5` として保存され（v2 の添付保護仕様を継承しつつ、旧版ツールが `composition` を無視して通常合字として誤ビルドする事故を防止します）、`inspect → propose → diff → preview --proposal → apply` の AI 共同編集フローにも完全対応します。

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

- **① `slices` の例：** `{"mode": "slices", "segments": ["最後", "の", "通報"], "weights": [34, 32, 34]}`（2 区間以上。均等分割時は `weights` 省略可）
- **② `overlay` の例：** `{"mode": "overlay", "segments": ["旧市庁舎", "B2"], "seed": 217015, "polarity": "light-on-dark", "widthEm": 1.875}`（2 区間。`"light-on-dark"` または `"dark-on-light"`）

### 2. デスクトップ GUI での制作・検証手順

1. **「2 反応する言葉」** の **「これに変わる」** で **文章・URL・画像・QR** を、**「見せ方」** で **そのまま・分割・重ねる・文字に隠す** を選びます。どちらを切り替えても、もう一方の設定や前に入れた内容は残ります。画像は、ファイルを選ぶ前でも見本の絵で動きを確かめられます（書き出しには自分の画像が必要です）。
   - **QR** を選ぶと、何 px から読み取れるかをその場で調べて表示します。読めないときは、直し方も出ます。
2. **言葉の区切り：** 文字の間を押すと、区切りを付けたり外したりできます。**「おすすめの区切り」** を押すと文字の種類の境目に合わせた案が出ます。**「これにする」** を押すまで設定は変わりません。今の区切りがおすすめと同じときは、そのことだけを表示します。言葉が複数あるときは、いっしょに使えるように、必要ならほかの言葉の区切りも変える案を出します。
3. **見せ方ごとの調整：**
   - **分割（`slices`）：** 各部分の幅を決めます。**「同じ幅にする」** でそろえられます。
   - **重ねる（`overlay`）：** 分け方（**点の模様・かけら**。QRコードはいつも「かけら」）、模様の番号（`seed`。**「別の模様にする」** で変更）、浮かぶ形の明るさ（`light-on-dark` / `dark-on-light`。点の模様だけ）、横幅（`widthEm`）を調整します。
   - **文字に隠す（`reveal`）：** **「自動で配置」** を押すか、右の拡大表示の中をドラッグして絵を置きます。左右・上下の位置（`centerEm`）、大きさ（`widthEm`）、絵の色（`inkColor`）、文字の間隔（`advanceAdjustEm`）は数値でも決められます。ふつうの文章の間隔を変えたくないときは **「すべて 0 に戻す」** を押します。間隔の調整には `liga` 有効時だけ使う別の字形を用いるため、合字をオフにすると元の字形・送り幅に戻ります。
4. **プレビューでの確認（TTF の再ビルドなし）：**
   - **「ほかの打ち方も試す」** で、**つなげて・区切って**（区切りごとに別々に組む。言葉を分割するブラウザと同じ条件）**・一部だけ・似た言葉**（`｜` 区切りの自由入力も可）を見比べられます。
   - 背景は色のボタンで切り替えます。好きな色は「ほかの打ち方も試す」の中で `#RRGGBB` を入力します。背景を変えても、フォントに入る `inkColor` は変わりません。

### 3. CLI・AI 共同編集コマンド例

```sh
./build/bglyph validate examples/03-reveal.json --json
./build/bglyph inspect examples/03-reveal.json --json
./build/bglyph build examples/03-reveal.json --format ttf,woff2 --out dist/reveal --json

# 自然な描画と、明示的な区間独立シェーピング描画の比較：
./build/bglyph preview examples/03-reveal.json --text '最後の通報' --run-mode natural --size 128 --bg light --out natural.png --json
./build/bglyph preview examples/03-reveal.json --text '最後の通報' --segments-json '["最後","の","通報"]' --size 128 --bg light --out split.png --json

# 高解像度ベクター拡大窓（最大 2560 px/em）による極小カセットと近似語対照の切り抜き描画：
./build/bglyph preview examples/03-reveal.json --text '最後の通報' --segments-json '["最後","の","通報"]' --zoom-rule 03-reveal --zoom-em-px 2560 --bg '#FFFFFF' --out reveal-zoom.png --json
./build/bglyph preview examples/03-reveal.json --text '最後を通報' --segments-json '["最後","を","通報"]' --zoom-rule 03-reveal --zoom-em-px 2560 --bg '#FFFFFF' --out control-zoom.png --json

# 生成済み TTF / WOFF2 の読み戻し検証（単独字形一致・送り幅差分・COLR v0 ステンシル描画差分）：
./build/bglyph verify examples/03-reveal.json --out dist/reveal --json
```

また、JavaScript を 1 行も含まない **純 CSS ブラウザ比較ページ** [`examples/composition-browser/index.html`](./examples/composition-browser/index.html) では、自然な文字列・意図的に別 `<span>`（`display: inline-block`）へ分割した文字列・近似語・背景色切替・`liga` オフ・`1600px` ベクター拡大窓を実フォント（WOFF2）だけで比較できます。

### 4. 複数区間合成モードの仕様上の限界と注意事項（重要）

- **独立した run 間での全文一致判定は保証しません：** 各方式は区間ごとの局所的な `GSUB` 置換と送り幅・座標配置を組み合わせる仕組みであり、別々の run 同士が「前後に正解の区間があるか」を判定するものではありません。
- **1 文字区間・頻出語の副作用：** ① `slices` や ② `overlay` で `"の"` のような 1 文字・頻出語を区間に含めると、一般文（例：`私の名前`）の `"の"` にも断片や点模様が出ます。③ `reveal` では先行区間の字形は元書体のまま保たれますが、`advanceAdjustEm` が `0` 以外の場合は `liga` 有効時に `"の"` 直後の文字間隔が変化します（間隔変化も避けたい場合は `examples/04-etch.json` のように `advanceAdjustEm` をすべて `0` にしてください）。
- **部分一致と誤反応（False Positives）：** ③ `reveal` では最終区間（`通報` や `REC`）が常に固定オフセット位置へ背景色ステンシルを描きます。そのため、半角空白を挟んだ `最後 の通報`（空白の送り幅分ずれて `後` の画に重なる）や、`04-etch`（`■REC`）に対する `●REC`（白抜きの `□REC` では見えない一方、黒塗りの `●` には重なって見える）のように、指定座標に別の黒い画がある入力でも絵が現れます。
- **背景色・字間・改行・フォールバック・描画順・クリッピング・色テーブル対応の差：**
  - ③ `reveal` の `inkColor` は `COLR` v0 + `CPAL` v0 による**不透明な固定色**であり、透明抜きではありません。`#FFFFFF` 指定のフォントを `#FAF7F2`・`#888888`・`#181A1F` 等の非純白背景に置くと、単独の `通報` や近似語でも白い絵が露出して見えます（逆に暗背景で文字色自体を `#FFFFFF` にすると白文字上の白ステンシルとなり見えなくなります）。
  - CSS の `letter-spacing`（字間変更）、区間途中での改行、一部区間だけのフォントフォールバック、`overflow: hidden` による負の左オーバーハングの切り落とし、逆順の描画、`COLR` v0 非対応ビューアでは位置ずれや非表示が生じます（`COLR` 非対応環境で黒い塊が出ないよう、ステンシル基底グリフの通常 `glyf` 輪郭は空にしています）。
- **2 行以上の文章：** 文字の大きさは 1 行のときと同じで、2 行目からは言葉の下に伸びて表示されます。**増やした行の数だけ、言葉の下を空けておいてください**（何行空けるかは画面に出ます）。空けておかないと、そこにある文章と重なります。行からはみ出した部分を切って表示するアプリもあります。同じ行に続く文章は、いちばん長い行の後ろから始まります。「文字に隠す」だけは文字の中に収まるので、空ける必要はありません。貼り付けた文章の改行は空白になります。`project.json` では `value` に `\n` と書きます。
- **1 つの出力に複数の言葉を付けるとき：** 「分割」「重ねる」では、同じ区切りは、どの言葉でも同じ部分を受け持つ必要があります。たとえば「庁舎」（庁｜舎）と「市庁」（市｜庁）は、「庁」の役割が違うのでいっしょには使えません。その場合はエラーで知らせるので、区切りを変えるか、どちらかの言葉を外してください。「そのまま」ならこの制限はありません。また、短い言葉は長い言葉の途中でも反応します（「市庁」を登録すると、「旧市庁舎」と打つ途中で先に変わります）。
- **文章・URL を分割・重ねる・隠すとき：** ベースフォントの字形と送り幅を 1 文字ずつ並べて描きます。GPOS による字詰め（カーニング）や、前後でつながる文字の整形は行いません。長い文字列を「重ねる」で描くと粗くなり、読みにくくなるので（`OVERLAY_TEXT_TOO_FINE`）、短くするか「分割」を使ってください。1 つの字形に入らないほど複雑な図形は、途中で切らずにエラーにします（`DRAWING_TOO_COMPLEX`・`DRAWING_TOO_LARGE`）。
- **「重ねる」の点の模様が見える大きさ：** 点が画面の画素より細かくなると、2 層がずれて砂嵐のように見えます。小さい文字や低解像度の画面で見せるときは、文字を大きくするか、`widthEm` を広げるか、`algorithm` を `partition` にしてください。
- **「分割」の継ぎ目：** 拡大率によっては、絵の切れ目に髪の毛ほどの薄い線が見えることがあります（画面の縁の補正によるもので、絵は欠けていません）。
- **QRコードを読み取れる条件：** 明るい背景に暗い色で表示してください。暗い背景では白黒が逆になり、多くの読み取りアプリで読めません。「文字に隠す」は `■` のような広く黒い文字に隠したときだけ読めます（`□` や細い線では読めません）。検証は内蔵の読み取り機能（`quirc`）によるもので、配布前に実際のスマートフォンでも試してください。
- **秘匿情報や解錠条件には使用不可：** 本機能は視覚演出専用です。非表示の秘密保持や添付ファイルの解錠条件には使用せず、秘匿が必要なデータには `BGAT` v2 のパスフレーズ保護を使用してください。

---

## フォントへのファイル添付と添付ごとのパスフレーズ保護（`BGAT` v1 / v2）

BloodyGlyphantom は、文字の見え方や合字ルールの組版結果を変えずに、任意形式の複数ファイル（`.wav`・`.pdf`・`.txt`・`.bin`・`.png`・拡張子なし・0 バイト・任意バイナリ等）を単一の `.ttf` または `.woff2` 本体（独自 OpenType テーブル `BGAT`）へ埋め込み、**添付ファイルごとに任意でパスフレーズ保護（`BGAT` v2）を設定**できます。

- **表示用トリガーと復号用パスフレーズの独立性：** たとえば 1 つのフォントに以下の 3 件を格納できます。
  - `item-01`：`通報記録.wav`（表示トリガー「最後の通報 → カセットの絵」に関連付け、パスフレーズ **A**）
  - `item-02`：`調査報告書.pdf`（同じ「最後の通報 → カセットの絵」に関連付け、パスフレーズ **B**）
  - `item-03`：`案内.txt`（関連ルールなし、保護なし `"none"`）
  通常のテキストエディタで「最後の通報」と入力すると従来どおりカセットの合字が表示され、復号・抽出・再生は起きません。フォント 1 つだけを受け取った人は、`item-03` をパスフレーズなしで即座に取り出せ、`item-01` を選んで **A** を入力すると録音だけを取り出せます（**B** の入力や他項目の検証は不要、**A** を `item-02` に使っても認証失敗します）。ルール未設定の添付にも保護を設定でき、複数添付に同じパスフレーズを明示設定することも可能です（ある添付への入力を別の添付へ自動試行することはしません）。
- **後方互換の自動テーブル選択：** 添付 0 件なら `BGAT` テーブルなし、全件 `"none"` なら従来の決定論的 **`BGAT` v1**（`version = 1`）、保護付きが 1 件以上あれば **`BGAT` v2**（`version = 2`）で書き出し、保護項目の格納名・平文長・元 SHA-256・本体を一括暗号化します。

### 1. 作成者向けの最短手順

#### 方法 A：プロジェクト（`project.json`）から添付・保護して書き出す（CLI / GUI）

既存の `schemaVersion: 1` プロジェクトは従来どおりそのまま読み書きできます。いずれかの添付で初めて保護を有効にすると `schemaVersion: 2` へ移行し、各添付で `"protection": "none" | "passphrase"` を明示します（**保存されるのは保護方針のみで、パスフレーズ自体は `project.json`・提案・履歴・ログに一切保存されません。また、制作フォルダ内の素材原本は平文のまま保持されます**）：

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
# 対話実行（端末エコーを抑止し、保護対象 ID ごとに新規＋確認の 2 回入力）：
./build/bglyph build project.json --format ttf,woff2 --out dist
./build/bglyph verify project.json --out dist

# 非対話・自動化（--passphrases-stdin で標準入力パイプから UTF-8 JSON を 1 回渡す。build は "new"、verify は "current"）：
cat << 'EOF' | ./build/bglyph build project.json --format ttf,woff2 --out dist --passphrases-stdin --json
{"item-01":{"new":"午前零時のカセット"},"item-02":{"new":"第七調査室の封蝋"}}
EOF

cat << 'EOF' | ./build/bglyph verify project.json --out dist --passphrases-stdin --json
{"item-01":{"current":"午前零時のカセット"},"item-02":{"current":"第七調査室の封蝋"}}
EOF
```

GUI では **「3 隠しファイル」** でファイルを追加し、**「合言葉をかける」** をオンにします（どの言葉で絵が出るかとは無関係の設定です）。自動で名前が付いた項目には `item-01` のような中身を推測されない ID を提案し、自分で決めた ID は変更しません。**「4 書き出し」** で **「合言葉を決めて書き出す」** を押すと、ファイルごとに合言葉を 2 回入力する画面が開きます。書き出しでは `BGAT` を 1 度だけ生成して `.ttf` と `.woff2` で共有し、書き出し後に両ファイルを再読込・復号照合してから完了します。

#### 方法 B：プロジェクトなしで単体 `.ttf` / `.woff2` に保護添付・変更・解除・差し替えを行う

```sh
# 対話実行（コマンドライン引数にパスフレーズは書かず、端末エコー抑止で入力）：
./build/bglyph attachments add base.ttf --id item-01 --file call.wav --name "通報記録.wav" --protect --out first.ttf
./build/bglyph attachments add first.ttf --id item-02 --file report.pdf --name "調査報告書.pdf" --protect --out second.ttf
./build/bglyph attachments add second.ttf --id item-03 --file readme.txt --name "案内.txt" --out archive.ttf

# 保護済み項目の差し替え（現在のパスフレーズを確認して保護を維持したまま再暗号化。他の保護項目 item-02 は復号不要でそのまま保持）
./build/bglyph attachments replace archive.ttf --id item-01 --file revised.wav --out revised.ttf

# パスフレーズの変更（現在の値を確認後に新しい値で再暗号化して新規フォントへ出力。元フォントは不変）
./build/bglyph attachments change-passphrase archive.ttf --id item-01 --out changed.ttf

# 保護の解除（現在の値で認証後に保護を外した新規フォントを出力。最後の保護項目を解除すると BGAT v1 で出力）
./build/bglyph attachments unprotect changed.ttf --id item-01 --out unlocked.ttf

# 既存の平文添付への保護設定、および明示 ID 指定での削除（別名保存）
./build/bglyph attachments protect unlocked.ttf --id item-01 --out relocked.ttf
./build/bglyph attachments remove relocked.ttf --id item-02 --out trimmed.ttf
```

GUI では、上部の **「隠しファイルを取り出す」**（幅 1020 pt 未満の窓では「ファイルを取り出す」）から `.ttf` / `.woff2` を選びます。開いた時点で合言葉を求めることはありません。選んだファイルごとに **「合言葉をかける...」「合言葉を変える...」「合言葉を外す...」**（暗号化されずに入ることを保存前に警告します）**「ファイルを差し替え...」「削除」** を行い、**「変更したフォントを別名保存...」** で書き出します。変更していない合言葉つきのファイルは、合言葉なしで暗号文のまま引き継がれます。

### 2. 受け手向けの最短手順（フォント 1 ファイルのみ）

#### CLI で一覧・検証・抽出する（空の作業ディレクトリにフォント 1 つだけがある状態）

```sh
# 1. 添付一覧の確認（パスフレーズ不要。ロック中項目は公開 ID・保護方式・暗号文サイズのみ表示）
./bglyph attachments list ArchiveSeven.ttf --json

# 2. 保護なし項目の抽出（パスフレーズ入力不要）
./bglyph attachments extract ArchiveSeven.ttf --id item-03 --out-dir ./public-files

# 3. 保護付き項目の個別抽出・復号検証（選んだ ID のパスフレーズだけを要求）
./bglyph attachments extract ArchiveSeven.ttf --id item-01 --out-dir ./recordings
./bglyph attachments verify ArchiveSeven.ttf --id item-02

# 非対話での抽出（--passphrases-stdin）：
printf '%s' '{"item-01":{"current":"午前零時のカセット"}}' \
  | ./bglyph attachments extract ArchiveSeven.ttf --id item-01 --out-dir ./recordings --passphrases-stdin --json
```

複数 ID 指定や `extract --all` では、選択された全件の認証・復号と復号後ファイル名の衝突検査をすべて終えてから保存先へ確定します。パスフレーズの不足・認証失敗・復号後の同名衝突・キャンセル時は **平文ファイルを 1 件も確定しません**。

#### ネイティブ GUI で確認・検証・抽出する（端末不要）

1. `BloodyGlyphantom.app`（または `./bglyph gui ArchiveSeven.ttf` / `./bglyph gui ArchiveSeven.woff2`）を起動します。
2. 一覧では **「合言葉なし」「合言葉あり」「確認済み」** が区別され、合言葉つきで未確認のものは公開 ID・保護状態・格納サイズのみを表示します（復号済みであるかのようなファイル名やハッシュは表示しません）。
3. 取り出したい項目だけを選んで抽出を実行すると、選択した保護項目だけのマスク付きパスフレーズ入力ダイアログ（表示切替・貼り付け・日本語 IME・キャンセル対応、IME 変換確定前の Enter では誤送信しません）が開きます。単体操作の認証はその処理中のみ有効で、完了・中止・別ファイル切替時に即座に消去されます（「確認済み」の表示を次の操作でパスフレーズを省略する権限には使いません）。

#### Web ブラウザだけで解錠する・物語サイトに組み込む（アプリ導入不要：[`docs/STORY_EMBEDDING_GUIDE.ja.md`](./docs/STORY_EMBEDDING_GUIDE.ja.md) / [`examples/browser-unlocker/`](./examples/browser-unlocker/README.md)）

`bglyph` 本体を持たないプレイヤー向け、または制作者が作品サイト内の「資料室端末」「証拠保管庫」画面として解錠機能を組み込むための手順書を **[物語サイト・ARG 組み込みマニュアル（`docs/STORY_EMBEDDING_GUIDE.ja.md`）](./docs/STORY_EMBEDDING_GUIDE.ja.md)** に、動作するリファレンス実装を [`examples/browser-unlocker/`](./examples/browser-unlocker/README.md) に同梱しています。外部 CDN・サーバー通信ゼロで [`examples/browser-unlocker/index.html`](./examples/browser-unlocker/index.html) を直接ブラウザで開く（`file://` ダブルクリックまたは静的ホスティング）か、単一ライブラリ [`examples/browser-unlocker/bgat-unlocker.js`](./examples/browser-unlocker/bgat-unlocker.js)（`BgatUnlocker.inspectFont` / `BgatUnlocker.extractAttachment`）を作品 HTML から読み込むだけで、`.ttf`・`.woff2` の両方をブラウザ内の Web Worker（`Argon2id` + `XChaCha20-Poly1305`）で検査・解錠できます。

### 3. パスフレーズ規則・安全上限・外部ツール利用時の注意

- **パスフレーズの正規化と入力上限：** 日本語・英語の単語や文章、空白、記号を使用できます。全経路で **Unicode NFC** の UTF-8 に正規化し、前後空白の削除・大文字小文字変換・全角半角変換は行いません。空文字は保護用に受け付けず（`EMPTY_PASSPHRASE`）、NFC 正規化後 **`1,024` UTF-8 バイト**を超える入力は切り捨てず明示拒否します（`PASSPHRASE_TOO_LONG`）。平文コマンドライン引数・環境変数・プロジェクトファイル経由の秘密入力は用意しておらず、`--json` または非対話実行で値がない場合は入力待ちにせず `PASSPHRASE_REQUIRED` と対象 ID を返して終了します。
- **対応フォント形式：** 単体・静的な TrueType `.ttf` および本ツール対応の `.woff2`。単体添付操作は字形や `GSUB` の再コンパイルを行わず、レンダラー・`hb-shape`・GUI に依存しません。`DSIG` 署名テーブルを持つフォントを編集した場合は無効化された署名を除去して `DSIG_STRIPPED` を通知し、`BGSA` / `BGSX` 等の他テーブルはそのまま保持します。
- **信頼しない入力および鍵導出（KDF）の既定上限（環境変数で変更可能）：**
  - SFNT テーブル数上限：`256`（`BGLYPH_MAX_SFNT_TABLES`）
  - 添付件数上限：`256`（`BGLYPH_MAX_ATTACHMENTS`）
  - `BGAT` JSON 索引サイズ上限：`1 MiB`（`BGLYPH_MAX_BGAT_INDEX_BYTES`）
  - 単一添付の平文サイズ上限：`64 MiB`（`BGLYPH_MAX_SINGLE_ATTACHMENT_BYTES`、暗号文では `BGP2`＋AEAD 付加分最大 `317` バイトを別枠で計算）
  - 添付平文合計サイズ上限：`256 MiB`（`BGLYPH_MAX_TOTAL_ATTACHMENT_BYTES`）
  - WOFF2 展開後合計サイズ上限：`512 MiB`（`BGLYPH_MAX_WOFF2_DECOMPRESSED_BYTES`）
  - Argon2id13 出力固定コスト：`ops = 2`、`memKib = 65536`（`64 MiB`）、`parallelism = 1`。入力フォントの KDF 許可上限は既定で `ops <= 6`（`BGLYPH_MAX_KDF_OPS`、絶対上限 `16`）、`memKib <= 262144`（`256 MiB`、`BGLYPH_MAX_KDF_MEM_KIB`、絶対上限 `512 MiB`）、同時鍵導出数 `1` に制限されます。
- **格納名・抽出先の保護：** 公開項目および復号後の格納名の双方に対し、単一ファイル名制約（区切り文字・`..`・ドライブ指定・制御文字・末尾空白／ピリオド・Windows 予約名・代替データストリーム・大小文字／Unicode NFC-NFD 衝突の禁止）を適用します。抽出は指定ディレクトリ直下に限定され、シンボリックリンク／ジャンクション越えや既存ファイル上書きを拒否し、全選択項目の認証・検証完了後にアトミックに確定します。
- **第三者ツールでのサブセット化と再検証：** `fontTools`（`pyftsubset`）等の外部ツールは既定で未知の独自テーブルを削除します。サブセット化で添付を保持する場合は `--no-subset-tables+=BGAT`（または `--passthrough-tables`）を指定し、再配布前に必ず `bglyph attachments verify <final.ttf|final.woff2>` で最終ファイルを再検証してください。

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

1. **用字系による組版区間（run）の分割（ブラウザおよび Windows / Linux テキストエディタでの挙動）：**

   | トリガーの構成例 | macOS 単体（テキストエディット / Pages / Safari） | Chrome / Edge 単体（CSS `@font-face` のみ） | Windows / Linux エディタ単体（メモ帳 / Word / GNOME / Kate / VS Code） | Web + `bglyph-shaper.js` |
   |---|---|---|---|---|
   | **単一用字系**（`旧市庁舎` / `あなたはだれですか` / `アーカイブ` / `warehouse` / `room-404`） | **○ 発火** | **○ 発火** | **○ 発火** | **○ 発火** |
   | **漢字＋かな混在**（`あなたは誰ですか`） | **○ 発火** | **✕ 不発**（Blink で分割） | **✕ 不発**（DirectWrite / Pango / Qt で分割） | **○ 発火** |
   | **日英・空白混在**（`管理番号A-031` / `管理番号Ａー０３１`） | **✕ 不発**（日英・空白境界で分割） | **✕ 不発**（日英・空白境界で分割） | **✕ 不発**（日英・空白境界で分割） | **○ 発火** |

   - **Windows / Linux のテキストエディタでの注意点：** Windows の DirectWrite / Uniscribe（メモ帳・WordPad・Word 等）や Linux の GTK/Pango・Qt（GNOME Text Editor・gedit・LibreOffice・Kate 等、内部で HarfBuzz を使うものを含む）、および Electron 系エディタ（VS Code・Obsidian 等）は、GSUB シェーピングを実行する手前で Unicode Script プロパティ（`Han`・`Hiragana`・`Katakana`・`Latin`）ごとに文字列を別 run に分割します。また全角英字（`Ａ-Ｚ`）も Unicode 上は `Latin` 属性のため漢字・かなとの境界で分割されます（一方、長音符 `ー` や全角数字 `０-９`、ASCII 側の `-` は `Common` 属性のため前後の同一用字系に吸収されます）。プレイヤーに `.ttf` をインストールして OS 標準エディタでタイプさせる場合は、**漢字のみ（`旧市庁舎`、`管理番号零三一`）・ひらがなのみ（`あなたはだれですか`）・カタカナのみ（`アーカイブ`）・英数のみ（`warehouse`、`room-404`）** の単一用字系トリガーを使用してください。GUI および `bglyph validate`（`KANJI_KANA_BLINK_RUN_HINT` / `MIXED_SCRIPT_RUN_WARNING`）はルールごとにこの環境別可否を自動判定・通知します。
   - **Web サイト・ブラウザアプリ上での統一回避策：** 同梱の外部依存ゼロ JS ライブラリ [`examples/browser-unlocker/bglyph-shaper.js`](./examples/browser-unlocker/bglyph-shaper.js)（使い方は [`docs/STORY_EMBEDDING_GUIDE.ja.md`](./docs/STORY_EMBEDDING_GUIDE.ja.md) レシピ E 参照）を Web ページ側で併用すると、フォント内の `cmap` / `GSUB` / `glyf` / `COLR` v0 / `CPAL` v0 を直接 1 行＝単一 run として評価してインライン `<svg>` 描画するため、HTML / JS に正解トリガーを書かずに `管理番号A-031` や `あなたは誰ですか` も全ブラウザ・全 OS 共通で発火させられます。
   - **JavaScript を使わずフォント単体で複数 run をまたいで絵を成立させる選択肢：** JS 補助なしの純 CSS や OS エディタ上で分割区間（`最後 | の | 通報`、`旧市庁舎 | B2`、`■ | REC` 等）から 1 枚の画像を構成したい場合は、前節の **分割・重ねる・文字に隠す（`slices` / `overlay` / `reveal`。文章・URL・画像・QRコードに対応、ブラウザ比較ページ [`examples/composition-browser/index.html`](./examples/composition-browser/index.html)）** を利用できます（区間ごとの局所置換に伴う単独表示・誤反応・背景色条件を踏まえて使い分けてください）。
2. **大サイズ表示時の CSS 折り返し防止：** Web ページ上で複数文字の日本語 QR／画像トリガーを大きな文字サイズ（`140px`〜`256px` 等）で狭い枠内に配置する場合は、合字置換前の自動改行で語句が分割されないよう `white-space: nowrap` を指定してください（`examples/browser-test/index.html` 参照）。
3. **QR コードの推奨表示サイズ：** QR コードは白背景・黒字を推奨します。`verify` は生成フォントから実際に描画した 64 / 128 / 256 / 512 / 1024 px の画像を独立デコーダ `quirc` で読み取って実測推奨サイズを表示します（URL 等の Version 3・誤り訂正 M では通常 `128 px` 以上を推奨、64 px ではモジュール解像度不足により復号不可となる場合があります）。
4. **表記ゆれの扱い：** ひらがな／カタカナ、大文字／小文字（`warehouse` と `Warehouse`）、全角／半角、NFC/NFD 合成文字は暗黙に同一視しません。複数の表記に反応させたい場合は、明示的に別ルールとして登録してください。

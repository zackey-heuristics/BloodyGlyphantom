#!/bin/sh
# End-to-end build, test, CLI/GUI verification, and release packaging script for macOS and Linux CI.
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

ARTIFACT_ID="${1:-}"
OS_NAME=$(uname -s)
ARCH_NAME=$(uname -m)

if [ -z "$ARTIFACT_ID" ]; then
    case "$OS_NAME-$ARCH_NAME" in
        Darwin-arm64) ARTIFACT_ID="bglyph-macos-arm64" ;;
        Darwin-*)     ARTIFACT_ID="bglyph-macos-$ARCH_NAME" ;;
        Linux-x86_64) ARTIFACT_ID="bglyph-linux-x86_64" ;;
        Linux-*)      ARTIFACT_ID="bglyph-linux-$ARCH_NAME" ;;
        *)            ARTIFACT_ID="bglyph-unix-$ARCH_NAME" ;;
    esac
fi

BLOOD_CMD="${BLOOD_BIN:-blood}"
command -v "$BLOOD_CMD" >/dev/null 2>&1 || {
    echo "ERROR: blood executable '$BLOOD_CMD' not found on PATH" >&2
    exit 1
}

BLOOD_VER=$("$BLOOD_CMD" --version 2>&1 | tr '\n' ' ')
echo "=== Environment: $OS_NAME ($ARCH_NAME) | Artifact: $ARTIFACT_ID | Blood: $BLOOD_VER ==="
case "$BLOOD_VER" in
    *0.0.30*) ;;
    *)
        echo "ERROR: Expected Blood 0.0.30, got: $BLOOD_VER" >&2
        exit 1
        ;;
esac

ARTIFACT_OUT_DIR="$ROOT_DIR/artifacts"
mkdir -p "$ARTIFACT_OUT_DIR"

WORK_TMP=$(mktemp -d "${TMPDIR:-/tmp}/bglyph-ci.XXXXXX")
STAGE_LOG="$WORK_TMP/current_stage.log"
: > "$STAGE_LOG"
CURRENT_STAGE="init"
cleanup() {
    rc=$?
    if [ "$rc" -ne 0 ]; then
        DETAIL=""
        if [ -f "$STAGE_LOG" ]; then
            DETAIL=$(tail -n 30 "$STAGE_LOG" | tr '\n' '|' | sed 's/|/%0A/g')
        fi
        echo "::error title=$ARTIFACT_ID Failure::Failed during stage '$CURRENT_STAGE' (exit code $rc)%0A$DETAIL"
    fi
    rm -rf "$WORK_TMP"
}
trap cleanup EXIT

run_logged() {
    "$@" > "$STAGE_LOG" 2>&1 || {
        rc=$?
        cat "$STAGE_LOG" >&2
        return "$rc"
    }
    cat "$STAGE_LOG"
}

# 0. The font of the tests and examples, which is not part of the repository
CURRENT_STAGE="0/6 example font"
EXAMPLE_FONT="$ROOT_DIR/examples/assets/BIZUDGothic-Regular.ttf"
run_logged python3 "$ROOT_DIR/scripts/fetch_example_font.py"

# 1. Static checks, lint, and full workspace unit/property/fuzz/async-GUI tests
CURRENT_STAGE="1/6 blood check"
echo "=== [1/6] Running blood check, blood lint, and blood test ==="
run_logged "$BLOOD_CMD" check
CURRENT_STAGE="1/6 blood lint"
run_logged "$BLOOD_CMD" lint
CURRENT_STAGE="1/6 blood test"
run_logged "$BLOOD_CMD" test --timeout 120
cp "$STAGE_LOG" "$ARTIFACT_OUT_DIR/test-$ARTIFACT_ID.log"

# 2. Build native binary (and macOS .app bundle on Darwin)
CURRENT_STAGE="2/6 blood build"
echo "=== [2/6] Building native binary ==="
STAGE_BUILD="$WORK_TMP/build"
mkdir -p "$STAGE_BUILD"
if [ "$OS_NAME" = "Darwin" ]; then
    BLOOD_BIN="$BLOOD_CMD" run_logged ./scripts/bundle_macos_app.sh "$STAGE_BUILD"
else
    run_logged "$BLOOD_CMD" build bglyph.main -o "$STAGE_BUILD/bglyph"
fi
BGLYPH_BIN="$STAGE_BUILD/bglyph"
test -x "$BGLYPH_BIN"

# 3. Isolated CLI E2E verification (using directory path with spaces & Japanese characters)
CURRENT_STAGE="3/6 CLI E2E"
echo "=== [3/6] Running isolated CLI E2E & JSON contract verification ==="
SPACE_JA_ROOT="$WORK_TMP/検証 空白"
PROJ_DIR="$SPACE_JA_ROOT/archive"
PROJ_JSON="$PROJ_DIR/project.json"
mkdir -p "$SPACE_JA_ROOT"

"$BGLYPH_BIN" --version
"$BGLYPH_BIN" --version --json > "$WORK_TMP/version.json"
"$BGLYPH_BIN" doctor --json > "$WORK_TMP/doctor.json"
"$BGLYPH_BIN" init "$PROJ_DIR" --font "$EXAMPLE_FONT" --json > "$WORK_TMP/init.json"
"$BGLYPH_BIN" inspect "$PROJ_JSON" --json > "$WORK_TMP/inspect.json"
"$BGLYPH_BIN" --lang en validate "$PROJ_JSON" --json > "$WORK_TMP/val_en.json"
"$BGLYPH_BIN" --lang ja validate "$PROJ_JSON" --json > "$WORK_TMP/val_ja.json"

# Collaborative workflow: propose -> diff -> apply --dry-run -> apply -> stale conflict (exit 4)
PROP_JSON="$PROJ_DIR/ci_test.proposal.json"
"$BGLYPH_BIN" propose "$PROJ_JSON" --changes "$PROJ_DIR/changes.example.json" --out "$PROP_JSON" --json > "$WORK_TMP/propose.json"
"$BGLYPH_BIN" diff "$PROJ_JSON" --proposal "$PROP_JSON" --json > "$WORK_TMP/diff.json"
"$BGLYPH_BIN" apply "$PROJ_JSON" --proposal "$PROP_JSON" --dry-run --json > "$WORK_TMP/apply_dry.json"
"$BGLYPH_BIN" apply "$PROJ_JSON" --proposal "$PROP_JSON" --json > "$WORK_TMP/apply.json"

STALE_RC=0
"$BGLYPH_BIN" apply "$PROJ_JSON" --proposal "$PROP_JSON" --json > "$WORK_TMP/apply_stale.json" 2>/dev/null || STALE_RC=$?
if [ "$STALE_RC" -ne 4 ]; then
    echo "ERROR: Expected exit code 4 on stale proposal re-apply, got $STALE_RC" >&2
    exit 1
fi

# Attachment proposal + in-place asset conflict (exit 4) + project attachment apply
python3 - "$PROJ_DIR" "$WORK_TMP" << 'PYATT_SETUP'
import json, os, struct, sys

proj_dir = sys.argv[1]
work = sys.argv[2]
att_dir = os.path.join(proj_dir, "assets", "attachments")
os.makedirs(att_dir, exist_ok=True)

samples = b"".join(struct.pack("<h", ((i * 7919) % 30000) - 15000) for i in range(1200))
with open(os.path.join(att_dir, "call.wav"), "wb") as f:
    f.write(b"RIFF" + struct.pack("<I", 36 + len(samples)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16) + b"data" + struct.pack("<I", len(samples)) + samples)

with open(os.path.join(att_dir, "report.pdf"), "wb") as f:
    f.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n")

with open(os.path.join(att_dir, "notes.bin"), "wb") as f:
    f.write(bytes(range(256)) + b"\x00CI_ATTACHMENT_NOTES\xff")

with open(os.path.join(work, "revised.wav"), "wb") as f:
    f.write(b"RIFF" + struct.pack("<I", 40) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16) + b"data" + struct.pack("<I", 4) + b"\x10\x20\x30\x40")
PYATT_SETUP

"$BGLYPH_BIN" inspect "$PROJ_JSON" --json > "$WORK_TMP/inspect_pre_att.json"
python3 - "$WORK_TMP/inspect_pre_att.json" "$PROJ_DIR/att_changes.json" << 'PYATT_CHG'
import json, sys
rev = json.load(open(sys.argv[1], "r", encoding="utf-8"))["revision"]
chg = {
    "schemaVersion": 1,
    "baseRevision": rev,
    "operations": [
        {"op": "add_attachment", "attachment": {"id": "call", "path": "assets/attachments/call.wav", "name": "通報 記録.wav", "ruleIds": ["door"]}},
        {"op": "add_attachment", "attachment": {"id": "report", "path": "assets/attachments/report.pdf", "name": "report.pdf", "ruleIds": ["door"]}},
        {"op": "add_attachment", "attachment": {"id": "notes", "path": "assets/attachments/notes.bin", "name": "notes.bin"}}
    ]
}
json.dump(chg, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PYATT_CHG

ATT_PROP_JSON="$PROJ_DIR/ci_att.proposal.json"
"$BGLYPH_BIN" propose "$PROJ_JSON" --changes "$PROJ_DIR/att_changes.json" --out "$ATT_PROP_JSON" --json > "$WORK_TMP/att_propose.json"
"$BGLYPH_BIN" diff "$PROJ_JSON" --proposal "$ATT_PROP_JSON" --json > "$WORK_TMP/att_diff.json"

# Modify newly proposed notes.bin in-place -> apply must reject with exit 4 (ATTACHMENT_ASSET_CONFLICT)
cp "$PROJ_DIR/assets/attachments/notes.bin" "$WORK_TMP/notes.orig.bin"
printf 'TAMPERED' >> "$PROJ_DIR/assets/attachments/notes.bin"
ATT_CONFLICT_RC=0
"$BGLYPH_BIN" apply "$PROJ_JSON" --proposal "$ATT_PROP_JSON" --json > "$WORK_TMP/att_conflict.json" 2>/dev/null || ATT_CONFLICT_RC=$?
if [ "$ATT_CONFLICT_RC" -ne 4 ]; then
    echo "ERROR: Expected exit code 4 on in-place modified attachment asset, got $ATT_CONFLICT_RC" >&2
    exit 1
fi
cp "$WORK_TMP/notes.orig.bin" "$PROJ_DIR/assets/attachments/notes.bin"

"$BGLYPH_BIN" apply "$PROJ_JSON" --proposal "$ATT_PROP_JSON" --dry-run --json > "$WORK_TMP/att_apply_dry.json"
"$BGLYPH_BIN" apply "$PROJ_JSON" --proposal "$ATT_PROP_JSON" --json > "$WORK_TMP/att_apply.json"

# Bilingual build determinism: --lang en and --lang ja must emit byte-identical TTF & WOFF2 (including BGAT v1!)
DIST_EN="$WORK_TMP/dist_en"
DIST_JA="$WORK_TMP/dist_ja"
"$BGLYPH_BIN" --lang en build "$PROJ_JSON" --format ttf,woff2 --out "$DIST_EN" --json > "$WORK_TMP/build_en.json"
"$BGLYPH_BIN" --lang ja build "$PROJ_JSON" --format ttf,woff2 --out "$DIST_JA" --json > "$WORK_TMP/build_ja.json"
cmp -s "$DIST_EN/ArchiveSeven.ttf" "$DIST_JA/ArchiveSeven.ttf"
cmp -s "$DIST_EN/ArchiveSeven.woff2" "$DIST_JA/ArchiveSeven.woff2"
test -f "$DIST_JA/FONT_LICENSE_NOTICE.txt"
test -f "$DIST_JA/OFL.txt"

# Live PNG preview & comprehensive structural/shaping/QR verification
PREVIEW_PNG="$WORK_TMP/preview_qr.png"
"$BGLYPH_BIN" preview "$PROJ_JSON" --text "第七倉庫" --size 256 --out "$PREVIEW_PNG" --json > "$WORK_TMP/preview.json"
test -s "$PREVIEW_PNG"

"$BGLYPH_BIN" verify "$PROJ_JSON" --out "$DIST_JA" --json > "$WORK_TMP/verify.json"

# Isolated font-only recipient extraction + standalone TTF/WOFF2 edit lifecycle
for EXT in ttf woff2; do
    REC_DIR="$WORK_TMP/recipient_only_$EXT"
    mkdir -p "$REC_DIR"
    cp "$DIST_JA/ArchiveSeven.$EXT" "$REC_DIR/lone.$EXT"
    "$BGLYPH_BIN" attachments list "$REC_DIR/lone.$EXT" --json > "$WORK_TMP/att_list_$EXT.json"
    "$BGLYPH_BIN" attachments verify "$REC_DIR/lone.$EXT" --json > "$WORK_TMP/att_verify_$EXT.json"
    "$BGLYPH_BIN" attachments extract "$REC_DIR/lone.$EXT" --id call --out-dir "$REC_DIR/sel" --json > "$WORK_TMP/att_ext_sel_$EXT.json"
    "$BGLYPH_BIN" attachments extract "$REC_DIR/lone.$EXT" --all --out-dir "$REC_DIR/all" --json > "$WORK_TMP/att_ext_all_$EXT.json"

    # Standalone replace + remove on lone font without recompiling rules
    "$BGLYPH_BIN" attachments replace "$REC_DIR/lone.$EXT" --id call --file "$WORK_TMP/revised.wav" --out "$REC_DIR/revised.$EXT" --json > "$WORK_TMP/att_rep_$EXT.json"
    "$BGLYPH_BIN" attachments remove "$REC_DIR/revised.$EXT" --id report --out "$REC_DIR/rem1.$EXT" --json > "$WORK_TMP/att_rem1_$EXT.json"
    "$BGLYPH_BIN" attachments remove "$REC_DIR/rem1.$EXT" --id notes --out "$REC_DIR/rem2.$EXT" --json > "$WORK_TMP/att_rem2_$EXT.json"
    "$BGLYPH_BIN" attachments remove "$REC_DIR/rem2.$EXT" --id call --out "$REC_DIR/stripped.$EXT" --json > "$WORK_TMP/att_strip_$EXT.json"
    "$BGLYPH_BIN" attachments verify "$REC_DIR/stripped.$EXT" --json > "$WORK_TMP/att_ver_strip_$EXT.json"

    # BGAT v2 per-attachment optional passphrase lifecycle via --passphrases-stdin (TTF & WOFF2)
    V2_DIR="$WORK_TMP/v2_standalone_$EXT"
    mkdir -p "$V2_DIR"
    printf '%s' '{"item-01":{"new":"雨の旧市庁舎 第七鍵 #01"}}' | \
        "$BGLYPH_BIN" attachments add "$REC_DIR/stripped.$EXT" --id item-01 --file "$PROJ_DIR/assets/attachments/call.wav" --name "通報記録.wav" --protect --out "$V2_DIR/s1.$EXT" --passphrases-stdin --json > "$WORK_TMP/v2_add1_$EXT.json"
    printf '%s' '{"item-02":{"new":"Midnight Room 404 — 調査票"}}' | \
        "$BGLYPH_BIN" attachments add "$V2_DIR/s1.$EXT" --id item-02 --file "$PROJ_DIR/assets/attachments/report.pdf" --name "調査報告書.pdf" --protect --out "$V2_DIR/s2.$EXT" --passphrases-stdin --json > "$WORK_TMP/v2_add2_$EXT.json"
    "$BGLYPH_BIN" attachments add "$V2_DIR/s2.$EXT" --id item-03 --file "$PROJ_DIR/assets/attachments/notes.bin" --name "案内.bin" --out "$V2_DIR/mixed_v2.$EXT" --json > "$WORK_TMP/v2_add3_$EXT.json"

    "$BGLYPH_BIN" attachments list "$V2_DIR/mixed_v2.$EXT" --json > "$WORK_TMP/v2_list_$EXT.json"
    "$BGLYPH_BIN" attachments extract "$V2_DIR/mixed_v2.$EXT" --id item-03 --out-dir "$V2_DIR/ext_pub" --json > "$WORK_TMP/v2_ext_pub_$EXT.json"
    printf '%s' '{"item-01":{"current":"雨の旧市庁舎 第七鍵 #01"}}' | \
        "$BGLYPH_BIN" attachments extract "$V2_DIR/mixed_v2.$EXT" --id item-01 --out-dir "$V2_DIR/ext_01" --passphrases-stdin --json > "$WORK_TMP/v2_ext_01_$EXT.json"

    WRONG_RC=0
    printf '%s' '{"item-02":{"current":"雨の旧市庁舎 第七鍵 #01"}}' | \
        "$BGLYPH_BIN" attachments extract "$V2_DIR/mixed_v2.$EXT" --id item-02 --out-dir "$V2_DIR/ext_wrong" --passphrases-stdin --json > "$WORK_TMP/v2_ext_wrong_$EXT.json" 2>/dev/null || WRONG_RC=$?
    if [ "$WRONG_RC" -ne 2 ]; then
        echo "ERROR: Expected exit code 2 on wrong passphrase for item-02 ($EXT), got $WRONG_RC" >&2
        exit 1
    fi

    printf '%s' '{"item-01":{"current":"雨の旧市庁舎 第七鍵 #01","new":"改訂後の合言葉 Alpha-2"}}' | \
        "$BGLYPH_BIN" attachments change-passphrase "$V2_DIR/mixed_v2.$EXT" --id item-01 --out "$V2_DIR/rekeyed.$EXT" --passphrases-stdin --json > "$WORK_TMP/v2_rekey_$EXT.json"
    printf '%s' '{"item-01":{"current":"改訂後の合言葉 Alpha-2"}}' | \
        "$BGLYPH_BIN" attachments verify "$V2_DIR/rekeyed.$EXT" --id item-01 --passphrases-stdin --json > "$WORK_TMP/v2_ver_rekey_$EXT.json"
    printf '%s' '{"item-01":{"current":"改訂後の合言葉 Alpha-2"}}' | \
        "$BGLYPH_BIN" attachments unprotect "$V2_DIR/rekeyed.$EXT" --id item-01 --out "$V2_DIR/unp1.$EXT" --passphrases-stdin --json > "$WORK_TMP/v2_unp1_$EXT.json"
    printf '%s' '{"item-02":{"current":"Midnight Room 404 — 調査票"}}' | \
        "$BGLYPH_BIN" attachments unprotect "$V2_DIR/unp1.$EXT" --id item-02 --out "$V2_DIR/back_v1.$EXT" --passphrases-stdin --json > "$WORK_TMP/v2_back_v1_$EXT.json"
done

# SchemaVersion 2 project build + verify via --passphrases-stdin
"$BGLYPH_BIN" inspect "$PROJ_JSON" --json > "$WORK_TMP/inspect_pre_v2.json"
python3 - "$WORK_TMP/inspect_pre_v2.json" "$PROJ_DIR/v2_prot_changes.json" << 'PYV2_CHG'
import json, sys
rev = json.load(open(sys.argv[1], "r", encoding="utf-8"))["revision"]
chg = {
    "schemaVersion": 2,
    "baseRevision": rev,
    "operations": [
        {"op": "update_attachment", "id": "call", "set": {"protection": "passphrase"}}
    ]
}
json.dump(chg, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PYV2_CHG
V2_PROP_JSON="$PROJ_DIR/ci_v2.proposal.json"
"$BGLYPH_BIN" propose "$PROJ_JSON" --changes "$PROJ_DIR/v2_prot_changes.json" --out "$V2_PROP_JSON" --json > "$WORK_TMP/v2_propose.json"
"$BGLYPH_BIN" apply "$PROJ_JSON" --proposal "$V2_PROP_JSON" --json > "$WORK_TMP/v2_apply.json"
DIST_V2="$WORK_TMP/dist_v2_proj"
printf '%s' '{"call":{"new":"プロジェクト配布用パスフレーズ 01"}}' | \
    "$BGLYPH_BIN" build "$PROJ_JSON" --format ttf,woff2 --out "$DIST_V2" --passphrases-stdin --json > "$WORK_TMP/v2_build.json"
printf '%s' '{"call":{"current":"プロジェクト配布用パスフレーズ 01"}}' | \
    "$BGLYPH_BIN" verify "$PROJ_JSON" --out "$DIST_V2" --passphrases-stdin --json > "$WORK_TMP/v2_verify.json"

# Verify standalone browser reference unlocker & single-run shaper against real TTF & WOFF2
SHAPER_PROJ="$WORK_TMP/shaper_mixed_proj"
"$BGLYPH_BIN" init "$SHAPER_PROJ" --font "$EXAMPLE_FONT" --json > "$WORK_TMP/shaper_init.json"
python3 - "$SHAPER_PROJ/project.json" << 'PY_SHAPER_PROJ'
import json, sys
p = sys.argv[1]
doc = json.load(open(p, "r", encoding="utf-8"))
doc["rules"].append({
    "id": "mixed_ascii_cjk",
    "enabled": True,
    "input": "管理番号A-031",
    "output": {"type": "text", "value": "地下二階七番扉"}
})
doc["rules"].append({
    "id": "kanji_kana_blink",
    "enabled": True,
    "input": "あなたは誰ですか",
    "output": {"type": "text", "value": "第七記録官です"}
})
json.dump(doc, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY_SHAPER_PROJ
"$BGLYPH_BIN" build "$SHAPER_PROJ/project.json" --format ttf,woff2 --out "$SHAPER_PROJ/dist" --json > "$WORK_TMP/shaper_build.json"

# Schema v3 3-mode Multi-Segment Composition CLI E2E (slices, overlay, reveal, zoom crop, custom keyhole suite)
COMP_DIST="$WORK_TMP/comp_dist"
for SAMPLE_PAIR in "01-slices:slices" "02-overlay:overlay" "03-reveal:reveal" "04-etch:etch" "05-custom-keyhole:keyhole"; do
    S_FILE="${SAMPLE_PAIR%%:*}"
    S_SLUG="${SAMPLE_PAIR##*:}"
    "$BGLYPH_BIN" validate "$ROOT_DIR/examples/$S_FILE.json" --json > "$WORK_TMP/comp_val_$S_SLUG.json"
    "$BGLYPH_BIN" inspect "$ROOT_DIR/examples/$S_FILE.json" --json > "$WORK_TMP/comp_ins_$S_SLUG.json"
    "$BGLYPH_BIN" build "$ROOT_DIR/examples/$S_FILE.json" --format ttf,woff2 --out "$COMP_DIST/$S_SLUG" --json > "$WORK_TMP/comp_bld_$S_SLUG.json"
    "$BGLYPH_BIN" verify "$ROOT_DIR/examples/$S_FILE.json" --out "$COMP_DIST/$S_SLUG" --json > "$WORK_TMP/comp_ver_$S_SLUG.json"
done
"$BGLYPH_BIN" preview "$ROOT_DIR/examples/03-reveal.json" --text "最後の通報" --run-mode natural --size 128 --bg light --out "$WORK_TMP/comp_rev_natural.png" --json > "$WORK_TMP/comp_pv_nat.json"
"$BGLYPH_BIN" preview "$ROOT_DIR/examples/03-reveal.json" --text "最後の通報" --segments-json '["最後","の","通報"]' --size 128 --bg light --out "$WORK_TMP/comp_rev_split.png" --json > "$WORK_TMP/comp_pv_split.json"
"$BGLYPH_BIN" preview "$ROOT_DIR/examples/03-reveal.json" --text "最後を通報" --segments-json '["最後","を","通報"]' --zoom-rule 03-reveal --zoom-em-px 2560 --out "$WORK_TMP/comp_rev_control.png" --json > "$WORK_TMP/comp_pv_ctrl.json"
MISMATCH_RC=0
"$BGLYPH_BIN" preview "$ROOT_DIR/examples/03-reveal.json" --text "最後の通報" --segments-json '["最後","通報"]' --out "$WORK_TMP/comp_bad.png" --json > "$WORK_TMP/comp_pv_bad.json" 2>/dev/null || MISMATCH_RC=$?
if [ "$MISMATCH_RC" -ne 2 ]; then
    echo "ERROR: Expected exit code 2 on mismatched --segments-json, got $MISMATCH_RC" >&2
    exit 1
fi

# Text, URL, image, and QR code, each in all four drawing modes: one font each, then all in one font
CURRENT_STAGE="3/6 outputs x drawing modes"
MODES_SUMMARY="$ARTIFACT_OUT_DIR/output-modes-$ARTIFACT_ID.md"
: > "$MODES_SUMMARY"
run_logged python3 "$ROOT_DIR/scripts/check_output_modes.py" "$BGLYPH_BIN" \
    --pictures "$ARTIFACT_OUT_DIR/output-modes-$ARTIFACT_ID" --summary "$MODES_SUMMARY"
CURRENT_STAGE="3/6 CLI E2E"

if command -v node >/dev/null 2>&1; then
    node - "$ROOT_DIR/examples/browser-unlocker/bgat-unlocker.js" "$ROOT_DIR/examples/browser-unlocker/bglyph-shaper.js" "$WORK_TMP" "$PROJ_DIR" "$SHAPER_PROJ/dist" "$COMP_DIST" << 'NODE_EOF'
const fs = require("fs");
const crypto = require("crypto");
const BgatUnlocker = require(process.argv[2]);
const BglyphShaper = require(process.argv[3]);
const work = process.argv[4];
const proj = process.argv[5];
const shaperDist = process.argv[6];
const compDist = process.argv[7];
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
(async () => {
  const wavSha = sha(fs.readFileSync(proj + "/assets/attachments/call.wav"));
  const binSha = sha(fs.readFileSync(proj + "/assets/attachments/notes.bin"));
  for (const ext of ["ttf", "woff2"]) {
    const v1Bytes = new Uint8Array(fs.readFileSync(`${work}/v2_standalone_${ext}/back_v1.${ext}`));
    const v1Info = BgatUnlocker.inspectFont(v1Bytes);
    if (v1Info.bgatVersion !== 1 || v1Info.attachmentCount !== 3) throw new Error("browser v1 inspect failed");
    const v2Bytes = new Uint8Array(fs.readFileSync(`${work}/v2_standalone_${ext}/mixed_v2.${ext}`));
    const v2Info = BgatUnlocker.inspectFont(v2Bytes);
    if (v2Info.bgatVersion !== 2 || !v2Info.entries[0].locked || "name" in v2Info.entries[0]) throw new Error("browser v2 inspect failed");
    const pub = await BgatUnlocker.extractAttachment(v2Bytes, "item-03");
    if (pub.name !== "案内.bin" || sha(pub.bytes) !== binSha) throw new Error("browser v2 public extract failed");
    const dec = await BgatUnlocker.extractAttachment(v2Bytes, "item-01", "雨の旧市庁舎 第七鍵 #01");
    if (dec.name !== "通報記録.wav" || sha(dec.bytes) !== wavSha) throw new Error("browser v2 protected extract failed");
  }

  // Verify single-run OpenType shaping parity between .ttf and .woff2 for mixed CJK+ASCII and Kanji+Kana
  const shaperTtf = await BglyphShaper.loadFont(new Uint8Array(fs.readFileSync(`${shaperDist}/ArchiveSeven.ttf`)));
  const shaperW2 = await BglyphShaper.loadFont(new Uint8Array(fs.readFileSync(`${shaperDist}/ArchiveSeven.woff2`)));
  const sampleLine = "記録：管理番号A-031 / あなたは誰ですか / 旧市庁舎 / 第七倉庫";
  const rTtf = shaperTtf.shapeLine(sampleLine);
  const rW2 = shaperW2.shapeLine(sampleLine);
  const gTtf = rTtf.glyphs.map((g) => `${g.gid}+${g.advance}`).join("|");
  const gW2 = rW2.glyphs.map((g) => `${g.gid}+${g.advance}`).join("|");
  if (gTtf !== gW2) throw new Error("TTF vs WOFF2 single-run shaping mismatch");

  const expected1 = shaperTtf.shapeLine("地下二階七番扉", { liga: false }).glyphs.map((g) => g.gid).join(",");
  const actual1 = shaperW2.shapeLine("管理番号A-031").glyphs.map((g) => g.gid).join(",");
  if (actual1 !== expected1) throw new Error(`Mixed-script trigger failed: ${actual1} !== ${expected1}`);

  const expected2 = shaperTtf.shapeLine("第七記録官です", { liga: false }).glyphs.map((g) => g.gid).join(",");
  const actual2 = shaperW2.shapeLine("あなたは誰ですか").glyphs.map((g) => g.gid).join(",");
  if (actual2 !== expected2) throw new Error(`Kanji+Kana trigger failed: ${actual2} !== ${expected2}`);

  const subSegs = rW2.segments.filter((s) => s.kind === "substituted");
  if (subSegs.length !== 4) throw new Error(`Expected 4 substituted segments, got ${subSegs.length}`);
  for (const seg of subSegs) {
    if (!seg.svg || !seg.svg.pathData || !seg.svg.pathData.startsWith("M")) {
      throw new Error(`Missing SVG pathData on substituted segment '${seg.sourceText}'`);
    }
  }
  const rOff = shaperW2.shapeLine(sampleLine, { liga: false });
  if (rOff.hasSubstitutions) throw new Error("Expected 0 substitutions when liga: false");
  const fullSvg = shaperW2.renderToSVGString(sampleLine);
  if (!fullSvg.startsWith("<svg ") || !fullSvg.includes("<path d=\"M")) {
    throw new Error("renderToSVGString produced invalid SVG");
  }

  // Verify bglyph-shaper.js COLR v0 / CPAL v0 color layer rendering on 03-reveal WOFF2
  const revFont = await BglyphShaper.loadFont(new Uint8Array(fs.readFileSync(`${compDist}/reveal/CompositionReveal.woff2`)));
  if (!revFont.hasColrV0) throw new Error("Expected hasColrV0=true on CompositionReveal.woff2");
  const revSvg = revFont.renderToSVGString("最後の通報");
  if (!revSvg.includes('fill="#FFFFFF"')) {
    throw new Error("Expected COLR v0 #FFFFFF layer path in CompositionReveal.woff2 SVG");
  }
})();
NODE_EOF
fi

VERIFY_INFO=$(python3 - "$OS_NAME" "$WORK_TMP" "$PROJ_DIR" "$DIST_JA" << 'PYEOF'
import hashlib, json, os, sys

os_name = sys.argv[1]
work = sys.argv[2]
proj_dir = sys.argv[3]
dist_ja = sys.argv[4]

def sha256_path(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()

def load_ok(name, expected_code=0):
    with open(os.path.join(work, name), "r", encoding="utf-8") as f:
        obj = json.load(f)
    assert obj["exitCode"] == expected_code, f"{name}: exitCode {obj['exitCode']} != {expected_code}"
    if expected_code == 0:
        assert obj["ok"] is True, f"{name}: ok is not True"
    return obj

load_ok("version.json")
doc = load_ok("doctor.json")
assert any(c["name"] == "libsodium-crypto" and c["available"] is True and "1.0.20" in c["detail"] for c in doc["data"]["dependencies"]), f"libsodium check missing in doctor: {doc}"
load_ok("init.json")
ins = load_ok("inspect.json")
assert "OFL" in ins["data"]["baseFont"]["license"] or "Open Font License" in ins["data"]["baseFont"]["license"]
load_ok("val_en.json")
load_ok("val_ja.json")
load_ok("propose.json")
load_ok("diff.json")
load_ok("apply_dry.json")
load_ok("apply.json")
load_ok("apply_stale.json", expected_code=4)
load_ok("att_propose.json")
load_ok("att_diff.json")
att_conf = load_ok("att_conflict.json", expected_code=4)
assert any(d["code"] == "ATTACHMENT_ASSET_CONFLICT" for d in att_conf["diagnostics"])
load_ok("att_apply_dry.json")
load_ok("att_apply.json")

b_en = load_ok("build_en.json")
b_ja = load_ok("build_ja.json")
assert b_en["data"]["ttfBytes"] > 10000 and b_en["data"]["woff2Bytes"] > 5000
assert b_ja["data"]["attachmentCount"] == 3
assert "zlib License" not in b_en["data"]["baseFontLicense"]
for raw_leak in ("call.wav", "通報 記録.wav", "report.pdf", "notes.bin", "project.json"):
    assert not os.path.exists(os.path.join(dist_ja, raw_leak)), f"dist leaked {raw_leak}"
load_ok("preview.json")

ver = load_ok("verify.json")
vd = ver["data"]
assert vd["licensePreserved"] is True, "licensePreserved failed"
assert vd["ttfWoff2ShapingEqual"] is True, "ttfWoff2ShapingEqual failed"
assert vd["attachmentsVerified"] is True and vd["attachmentCount"] == 3, f"attachmentsVerified failed: {vd}"
assert vd["rulesVerifiedCount"] >= 5, f"vacuous rulesVerifiedCount: {vd['rulesVerifiedCount']}"

sha_call = sha256_path(os.path.join(proj_dir, "assets", "attachments", "call.wav"))
sha_pdf = sha256_path(os.path.join(proj_dir, "assets", "attachments", "report.pdf"))
sha_notes = sha256_path(os.path.join(proj_dir, "assets", "attachments", "notes.bin"))

for ext in ("ttf", "woff2"):
    lst = load_ok(f"att_list_{ext}.json")
    assert lst["data"]["attachmentCount"] == 3 and lst["data"]["verified"] is False
    v_att = load_ok(f"att_verify_{ext}.json")
    assert v_att["data"]["attachmentCount"] == 3 and v_att["data"]["verified"] is True
    load_ok(f"att_ext_sel_{ext}.json")
    load_ok(f"att_ext_all_{ext}.json")
    rec_dir = os.path.join(work, f"recipient_only_{ext}")
    assert sha256_path(os.path.join(rec_dir, "sel", "通報 記録.wav")) == sha_call
    assert not os.path.exists(os.path.join(rec_dir, "sel", "report.pdf"))
    assert sha256_path(os.path.join(rec_dir, "all", "通報 記録.wav")) == sha_call
    assert sha256_path(os.path.join(rec_dir, "all", "report.pdf")) == sha_pdf
    assert sha256_path(os.path.join(rec_dir, "all", "notes.bin")) == sha_notes
    v_strip = load_ok(f"att_ver_strip_{ext}.json")
    assert v_strip["data"]["attachmentCount"] == 0 and v_strip["data"]["hasBgatTable"] is False

    v2_lst = load_ok(f"v2_list_{ext}.json")
    assert v2_lst["data"]["bgatVersion"] == 2 and v2_lst["data"]["attachmentCount"] == 3
    for e_it in v2_lst["data"]["attachments"]:
        if e_it["id"] in ("item-01", "item-02"):
            assert e_it["protection"] == "passphrase" and e_it["locked"] is True and "name" not in e_it and "sha256" not in e_it
        else:
            assert e_it["protection"] == "none" and e_it["name"] == "案内.bin"
    load_ok(f"v2_ext_pub_{ext}.json")
    load_ok(f"v2_ext_01_{ext}.json")
    v2_wrong = load_ok(f"v2_ext_wrong_{ext}.json", expected_code=2)
    assert any(d["code"] == "ATTACHMENT_AUTH_FAILED" for d in v2_wrong["diagnostics"])
    v2_dir = os.path.join(work, f"v2_standalone_{ext}")
    assert sha256_path(os.path.join(v2_dir, "ext_pub", "案内.bin")) == sha_notes
    assert sha256_path(os.path.join(v2_dir, "ext_01", "通報記録.wav")) == sha_call
    assert not os.path.exists(os.path.join(v2_dir, "ext_wrong"))
    load_ok(f"v2_rekey_{ext}.json")
    v2_vr = load_ok(f"v2_ver_rekey_{ext}.json")
    assert v2_vr["data"]["verified"] is True
    load_ok(f"v2_unp1_{ext}.json")
    v2_b1 = load_ok(f"v2_back_v1_{ext}.json")
    assert v2_b1["data"]["bgatVersion"] == 1

load_ok("v2_propose.json")
load_ok("v2_apply.json")
v2_b = load_ok("v2_build.json")
assert v2_b["data"]["bgatVersion"] == 2
v2_v = load_ok("v2_verify.json")
assert v2_v["data"]["attachmentsVerified"] is True

for slug in ("slices", "overlay", "reveal", "etch", "keyhole"):
    load_ok(f"comp_val_{slug}.json")
    load_ok(f"comp_ins_{slug}.json")
    load_ok(f"comp_bld_{slug}.json")
    cv = load_ok(f"comp_ver_{slug}.json")
    assert len(cv["data"]["compositionChecks"]) >= 1
    assert all(c["renderedEffectVerified"] is True for c in cv["data"]["compositionChecks"])
load_ok("comp_pv_nat.json")
pv_sp = load_ok("comp_pv_split.json")
assert pv_sp["data"]["runMode"] == "split" and len(pv_sp["data"]["segmentShaping"]) == 3
pv_zc = load_ok("comp_pv_ctrl.json")
assert pv_zc["data"]["zoom"]["emPx"] == 2560
pv_bad = load_ok("comp_pv_bad.json", expected_code=2)
assert any(d["code"] == "SEGMENT_TEXT_MISMATCH" for d in pv_bad["diagnostics"])

backend = vd["rendererBackend"]
in_proc = vd["inProcessPreview"]
if os_name == "Darwin":
    assert backend == "coretext" and in_proc is True, f"macOS must use in-process Core Text, got {backend}"
if vd["harfbuzzChecked"]:
    assert vd["harfbuzzCheckedCount"] >= 5, f"vacuous harfbuzzCheckedCount: {vd['harfbuzzCheckedCount']}"

qr_checks = vd["qrChecks"]
door_qr = [q for q in qr_checks if q["ruleId"] == "door"]
assert len(door_qr) == 1, f"missing QR check for rule 'door': {qr_checks}"
dq = door_qr[0]
assert dq["expected"] == "https://example.com/archive/7"
assert dq["px256"] is True and dq["px512"] is True and dq["recommendedMinPx"] > 0, f"QR decode failed: {dq}"

print(f"{backend}|{in_proc}|{vd['rulesVerifiedCount']}|{vd['harfbuzzChecked']}|{dq['recommendedMinPx']}px")
PYEOF
)

RENDER_BACKEND=$(printf '%s' "$VERIFY_INFO" | cut -d'|' -f1)
IN_PROC_PREVIEW=$(printf '%s' "$VERIFY_INFO" | cut -d'|' -f2)
RULES_VERIFIED=$(printf '%s' "$VERIFY_INFO" | cut -d'|' -f3)
HB_CHECKED=$(printf '%s' "$VERIFY_INFO" | cut -d'|' -f4)
QR_MIN_PX=$(printf '%s' "$VERIFY_INFO" | cut -d'|' -f5)
echo "Verified JSON contracts: backend=$RENDER_BACKEND inProcess=$IN_PROC_PREVIEW rules=$RULES_VERIFIED hb=$HB_CHECKED qrMin=$QR_MIN_PX"

# 4. Native GUI first-frame launch check (bounded by 20s timeout so CI can never hang)
echo "=== [4/6] Running native GUI window first-frame smoke check ==="
GUI_SMOKE_STATUS="skipped (headless CI environment)"
GUI_SMOKE_OUT="$WORK_TMP/gui_smoke.log"
GUI_RC=0
if [ "$OS_NAME" = "Linux" ] && [ -z "${DISPLAY:-}" ] && command -v xvfb-run >/dev/null 2>&1; then
    python3 -c '
import subprocess, sys
p = subprocess.run(["xvfb-run", "-a", sys.argv[1], "gui", sys.argv[2], "--smoke-first-frame"], capture_output=True, text=True, timeout=25)
sys.stdout.write(p.stdout)
sys.stderr.write(p.stderr)
sys.exit(p.returncode)
' "$BGLYPH_BIN" "$PROJ_JSON" > "$GUI_SMOKE_OUT" 2>&1 || GUI_RC=$?
else
    python3 -c '
import subprocess, sys
p = subprocess.run([sys.argv[1], "gui", sys.argv[2], "--smoke-first-frame"], capture_output=True, text=True, timeout=25)
sys.stdout.write(p.stdout)
sys.stderr.write(p.stderr)
sys.exit(p.returncode)
' "$BGLYPH_BIN" "$PROJ_JSON" > "$GUI_SMOKE_OUT" 2>&1 || GUI_RC=$?
fi

cat "$GUI_SMOKE_OUT"
if [ "$GUI_RC" -eq 0 ] && grep -q "GUI_SMOKE_OK" "$GUI_SMOKE_OUT"; then
    # Also verify standalone BGAT v2 locked font window presentation (`mixed_v2.woff2`)
    GUI_V2_OUT="$WORK_TMP/gui_smoke_v2.log"
    V2_SMOKE_FONT="$WORK_TMP/v2_standalone_woff2/mixed_v2.woff2"
    if [ "$OS_NAME" = "Linux" ] && [ -z "${DISPLAY:-}" ] && command -v xvfb-run >/dev/null 2>&1; then
        python3 -c '
import subprocess, sys
p = subprocess.run(["xvfb-run", "-a", sys.argv[1], "gui", sys.argv[2], "--smoke-first-frame"], capture_output=True, text=True, timeout=25)
sys.stdout.write(p.stdout)
sys.stderr.write(p.stderr)
sys.exit(p.returncode)
' "$BGLYPH_BIN" "$V2_SMOKE_FONT" > "$GUI_V2_OUT" 2>&1 || GUI_RC=$?
    else
        python3 -c '
import subprocess, sys
p = subprocess.run([sys.argv[1], "gui", sys.argv[2], "--smoke-first-frame"], capture_output=True, text=True, timeout=25)
sys.stdout.write(p.stdout)
sys.stderr.write(p.stderr)
sys.exit(p.returncode)
' "$BGLYPH_BIN" "$V2_SMOKE_FONT" > "$GUI_V2_OUT" 2>&1 || GUI_RC=$?
    fi
    cat "$GUI_V2_OUT"
    grep -q "standalone_entries=3" "$GUI_V2_OUT" || {
        echo "ERROR: Standalone BGAT v2 GUI smoke did not load 3 entries" >&2
        exit 1
    }
    GUI_SMOKE_STATUS="pass (project + standalone BGAT v2 locked window opened, 0 WOFF2)"
elif [ "$GUI_RC" -eq 3 ]; then
    GUI_SMOKE_STATUS="skipped cleanly (exit 3: no display/GPU surface available in runner)"
else
    echo "ERROR: Native GUI smoke exited unexpectedly with code $GUI_RC" >&2
    exit 1
fi

# 5. UI benchmark trend snapshot
echo "=== [5/6] Recording UI latency benchmark snapshot ==="
"$BLOOD_CMD" build bglyph.ui_bench.main -o "$STAGE_BUILD/bglyph-ui-bench"
"$STAGE_BUILD/bglyph-ui-bench" | tee "$ARTIFACT_OUT_DIR/ui-bench-$ARTIFACT_ID.txt"

# 6. Package release archive (preserving +x permissions) & verify extracted archive outside repository
echo "=== [6/6] Packaging $ARTIFACT_ID.tar.gz and re-verifying outside repository ==="
PKG_ROOT="$WORK_TMP/pkg/$ARTIFACT_ID"
mkdir -p "$PKG_ROOT/licenses"

cp "$BGLYPH_BIN" "$PKG_ROOT/bglyph"
chmod +x "$PKG_ROOT/bglyph"

if [ "$OS_NAME" = "Darwin" ] && [ -d "$STAGE_BUILD/BloodyGlyphantom.app" ]; then
    test -f "$STAGE_BUILD/BloodyGlyphantom.app/Contents/Resources/AppIcon.icns"
    cp -R "$STAGE_BUILD/BloodyGlyphantom.app" "$PKG_ROOT/"
    chmod +x "$PKG_ROOT/BloodyGlyphantom.app/Contents/MacOS/BloodyGlyphantom"
    chmod +x "$PKG_ROOT/BloodyGlyphantom.app/Contents/MacOS/bglyph-bin"
fi

if [ "$OS_NAME" = "Linux" ]; then
    mkdir -p "$PKG_ROOT/share/icons/hicolor/256x256/apps" "$PKG_ROOT/share/icons/hicolor/scalable/apps" "$PKG_ROOT/share/applications"
    cp "$ROOT_DIR/assets/icons/bglyph-icon-256.png" "$PKG_ROOT/share/icons/hicolor/256x256/apps/bglyph.png"
    cp "$ROOT_DIR/BloodyGlyphantom-Logo-Kit/BloodyGlyphantom-Mark.svg" "$PKG_ROOT/share/icons/hicolor/scalable/apps/bglyph.svg"
    cp "$ROOT_DIR/assets/icons/BloodyGlyphantom.desktop" "$PKG_ROOT/share/applications/"
    if [ -n "${WGPU_NATIVE_PREFIX:-}" ] && [ -f "$WGPU_NATIVE_PREFIX/lib/libwgpu_native.so" ]; then
        mkdir -p "$PKG_ROOT/lib"
        cp "$WGPU_NATIVE_PREFIX/lib/libwgpu_native.so" "$PKG_ROOT/lib/"
    fi
fi

cp "$ROOT_DIR/LICENSE" "$PKG_ROOT/LICENSE"
cp "$ROOT_DIR/third_party/quirc/LICENSE" "$PKG_ROOT/licenses/quirc-ISC-LICENSE.txt"
cp "$ROOT_DIR/third_party/libsodium/LICENSE" "$PKG_ROOT/licenses/libsodium-ISC-LICENSE.txt"
cp "$ROOT_DIR/README.md" "$PKG_ROOT/README.md"
cp "$ROOT_DIR/README.ja.md" "$PKG_ROOT/README.ja.md"
mkdir -p "$PKG_ROOT/BloodyGlyphantom-Logo-Kit"
cp "$ROOT_DIR"/BloodyGlyphantom-Logo-Kit/*.svg "$ROOT_DIR/BloodyGlyphantom-Logo-Kit/LOGO-TERMS.md" "$PKG_ROOT/BloodyGlyphantom-Logo-Kit/"
mkdir -p "$PKG_ROOT/docs"
cp "$ROOT_DIR/docs/STORY_EMBEDDING_GUIDE.md" "$PKG_ROOT/docs/"
cp "$ROOT_DIR/docs/STORY_EMBEDDING_GUIDE.ja.md" "$PKG_ROOT/docs/"
mkdir -p "$PKG_ROOT/docs/images"
cp "$ROOT_DIR/docs/images/"*.png "$PKG_ROOT/docs/images/"
mkdir -p "$PKG_ROOT/examples/browser-unlocker" "$PKG_ROOT/examples/assets" "$PKG_ROOT/examples/composition-browser"
cp "$ROOT_DIR"/examples/0*.json "$PKG_ROOT/examples/"
cp "$ROOT_DIR/examples/assets/031.png" "$ROOT_DIR/examples/assets/tape.png" "$ROOT_DIR/examples/assets/keyhole.png" "$PKG_ROOT/examples/assets/"
cp "$ROOT_DIR/examples/composition-browser/index.html" "$PKG_ROOT/examples/composition-browser/"
cp "$ROOT_DIR/examples/browser-unlocker/bgat-unlocker.js" "$PKG_ROOT/examples/browser-unlocker/"
cp "$ROOT_DIR/examples/browser-unlocker/bglyph-shaper.js" "$PKG_ROOT/examples/browser-unlocker/"
cp "$ROOT_DIR/examples/browser-unlocker/favicon.svg" "$PKG_ROOT/examples/browser-unlocker/"
cp "$ROOT_DIR/examples/browser-unlocker/tokens.css" "$PKG_ROOT/examples/browser-unlocker/"
cp "$ROOT_DIR/examples/browser-unlocker/styles.css" "$PKG_ROOT/examples/browser-unlocker/"
cp "$ROOT_DIR/examples/browser-unlocker/index.html" "$PKG_ROOT/examples/browser-unlocker/"
cp "$ROOT_DIR/examples/browser-unlocker/README.md" "$PKG_ROOT/examples/browser-unlocker/"

# People choose their own font, so none may be passed on with the app
STRAY_FONTS=$(find "$PKG_ROOT" -iname '*.ttf' -o -iname '*.otf' -o -iname '*.ttc' -o -iname '*.woff2')
if [ -n "$STRAY_FONTS" ]; then
    echo "ERROR: The release archive contains a font: $STRAY_FONTS" >&2
    exit 1
fi

ARCHIVE_PATH="$ARTIFACT_OUT_DIR/$ARTIFACT_ID.tar.gz"
rm -f "$ARCHIVE_PATH"
tar -C "$WORK_TMP/pkg" -czf "$ARCHIVE_PATH" "$ARTIFACT_ID"

# Extract to an external directory outside the repository and re-run init + build + verify!
EXT_RUN=$(mktemp -d "${TMPDIR:-/tmp}/bglyph-ext-verify.XXXXXX")
tar -C "$EXT_RUN" -xzf "$ARCHIVE_PATH"
(
    cd "$EXT_RUN"
    test -x "./$ARTIFACT_ID/bglyph"
    "./$ARTIFACT_ID/bglyph" init "./ext_sample" --font "$EXAMPLE_FONT"
    "./$ARTIFACT_ID/bglyph" build "./ext_sample/project.json" --format ttf,woff2 --out "./ext_sample/dist"
    "./$ARTIFACT_ID/bglyph" verify "./ext_sample/project.json" --out "./ext_sample/dist" --json > "./ext_verify.json"
    test -f "./ext_sample/dist/ArchiveSeven.ttf"
    test -f "./ext_sample/dist/ArchiveSeven.woff2"
    test -f "./ext_sample/dist/FONT_LICENSE_NOTICE.txt"
)
rm -rf "$EXT_RUN"

ARCHIVE_SHA=$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$ARCHIVE_PATH")
ARCHIVE_BYTES=$(wc -c < "$ARCHIVE_PATH" | tr -d ' ')

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    cat << EOF >> "$GITHUB_STEP_SUMMARY"
## $ARTIFACT_ID Verification Summary

| Item | Result |
|---|---|
| OS / CPU | \`$OS_NAME\` / \`$ARCH_NAME\` |
| Blood Toolchain | \`$BLOOD_VER\` |
| Static Check / Lint / Unit & Fuzz Tests | Pass (\`blood check\`, \`blood lint\`, \`blood test\`) |
| CLI E2E + Proposal Conflict + Bilingual Parity | Pass (including spaces & Japanese path \`検証 空白/archive\`) |
| BGAT v1 / v2 Embedded Attachments (TTF & WOFF2) | Pass (unprotected BGAT v1 + Argon2id13/XChaCha20-Poly1305 BGAT v2, independent triggers vs passphrases, font-only list/verify/extract/rekey/unprotect) |
| GUI State / Async Coalescing / Zero-WOFF2 Counter Tests | Pass (\`0\` TTF rebuilds on preview-only edits, \`0\` WOFF2 in live preview) |
| Font Shaping & Raster Backend | \`$RENDER_BACKEND\` (in-process preview: \`$IN_PROC_PREVIEW\`, rules verified: \`$RULES_VERIFIED\`, \`hb-shape\`: \`$HB_CHECKED\`) |
| Native Window First-Frame Smoke | $GUI_SMOKE_STATUS |
| QR Render & \`quirc\` Decode (\`第七倉庫\`) | Pass (\`https://example.com/archive/7\`, recommended >= \`$QR_MIN_PX\`) |
| Unverified in Headless CI | Live interactive human Japanese OS IME candidate-window composition |
| Release Artifact | \`$ARTIFACT_ID.tar.gz\` ($ARCHIVE_BYTES bytes, SHA-256: \`$ARCHIVE_SHA\`) |
EOF
    cat "$MODES_SUMMARY" >> "$GITHUB_STEP_SUMMARY"
fi

echo "::notice title=$ARTIFACT_ID Verified::backend=$RENDER_BACKEND inProcess=$IN_PROC_PREVIEW rules=$RULES_VERIFIED hb=$HB_CHECKED qrMin=$QR_MIN_PX gui=$GUI_SMOKE_STATUS size=${ARCHIVE_BYTES}B"
echo "=== SUCCESS: $ARTIFACT_ID ($ARCHIVE_BYTES bytes, sha256=$ARCHIVE_SHA) ==="

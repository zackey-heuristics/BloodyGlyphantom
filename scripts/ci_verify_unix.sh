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
    *0.0.26*) ;;
    *)
        echo "ERROR: Expected Blood 0.0.26, got: $BLOOD_VER" >&2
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

# 1. Static checks, lint, and full workspace unit/property/fuzz/async-GUI tests
CURRENT_STAGE="1/6 blood check"
echo "=== [1/6] Running blood check, blood lint, and blood test ==="
run_logged "$BLOOD_CMD" check
CURRENT_STAGE="1/6 blood lint"
run_logged "$BLOOD_CMD" lint
CURRENT_STAGE="1/6 blood test"
run_logged "$BLOOD_CMD" test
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
"$BGLYPH_BIN" init "$PROJ_DIR" --json > "$WORK_TMP/init.json"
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

# Bilingual build determinism: --lang en and --lang ja must emit byte-identical TTF & WOFF2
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

VERIFY_INFO=$(python3 - "$OS_NAME" "$WORK_TMP" << 'PYEOF'
import json, os, sys

os_name = sys.argv[1]
work = sys.argv[2]

def load_ok(name, expected_code=0):
    with open(os.path.join(work, name), "r", encoding="utf-8") as f:
        obj = json.load(f)
    assert obj["exitCode"] == expected_code, f"{name}: exitCode {obj['exitCode']} != {expected_code}"
    if expected_code == 0:
        assert obj["ok"] is True, f"{name}: ok is not True"
    return obj

load_ok("version.json")
load_ok("doctor.json")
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
b_en = load_ok("build_en.json")
b_ja = load_ok("build_ja.json")
assert b_en["data"]["ttfBytes"] > 10000 and b_en["data"]["woff2Bytes"] > 5000
assert "MIT License" not in b_en["data"]["baseFontLicense"]
load_ok("preview.json")

ver = load_ok("verify.json")
vd = ver["data"]
assert vd["licensePreserved"] is True, "licensePreserved failed"
assert vd["ttfWoff2ShapingEqual"] is True, "ttfWoff2ShapingEqual failed"
assert vd["rulesVerifiedCount"] >= 5, f"vacuous rulesVerifiedCount: {vd['rulesVerifiedCount']}"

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
    GUI_SMOKE_STATUS="pass (window opened + first preview texture uploaded, 0 WOFF2)"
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
mkdir -p "$PKG_ROOT/assets/sample" "$PKG_ROOT/licenses"

cp "$BGLYPH_BIN" "$PKG_ROOT/bglyph"
chmod +x "$PKG_ROOT/bglyph"

if [ "$OS_NAME" = "Darwin" ] && [ -d "$STAGE_BUILD/BloodyGlyphantom.app" ]; then
    cp -R "$STAGE_BUILD/BloodyGlyphantom.app" "$PKG_ROOT/"
    chmod +x "$PKG_ROOT/BloodyGlyphantom.app/Contents/MacOS/BloodyGlyphantom"
    chmod +x "$PKG_ROOT/BloodyGlyphantom.app/Contents/MacOS/bglyph-bin"
fi

if [ "$OS_NAME" = "Linux" ] && [ -n "${WGPU_NATIVE_PREFIX:-}" ] && [ -f "$WGPU_NATIVE_PREFIX/lib/libwgpu_native.so" ]; then
    mkdir -p "$PKG_ROOT/lib"
    cp "$WGPU_NATIVE_PREFIX/lib/libwgpu_native.so" "$PKG_ROOT/lib/"
fi

cp "$ROOT_DIR/assets/sample/BIZUDGothic-Regular.ttf" "$PKG_ROOT/assets/sample/"
cp "$ROOT_DIR/assets/sample/OFL.txt" "$PKG_ROOT/assets/sample/"
cp "$ROOT_DIR/LICENSE" "$PKG_ROOT/LICENSE"
cp "$ROOT_DIR/assets/sample/OFL.txt" "$PKG_ROOT/licenses/BIZUDGothic-OFL.txt"
cp "$ROOT_DIR/third_party/quirc/LICENSE" "$PKG_ROOT/licenses/quirc-ISC-LICENSE.txt"
cp "$ROOT_DIR/README.md" "$PKG_ROOT/README.md"
cp "$ROOT_DIR/README.ja.md" "$PKG_ROOT/README.ja.md"

ARCHIVE_PATH="$ARTIFACT_OUT_DIR/$ARTIFACT_ID.tar.gz"
rm -f "$ARCHIVE_PATH"
tar -C "$WORK_TMP/pkg" -czf "$ARCHIVE_PATH" "$ARTIFACT_ID"

# Extract to an external directory outside the repository and re-run init + build + verify!
EXT_RUN=$(mktemp -d "${TMPDIR:-/tmp}/bglyph-ext-verify.XXXXXX")
tar -C "$EXT_RUN" -xzf "$ARCHIVE_PATH"
(
    cd "$EXT_RUN"
    test -x "./$ARTIFACT_ID/bglyph"
    "./$ARTIFACT_ID/bglyph" init "./ext_sample"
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
| GUI State / Async Coalescing / Zero-WOFF2 Counter Tests | Pass (\`0\` TTF rebuilds on preview-only edits, \`0\` WOFF2 in live preview) |
| Font Shaping & Raster Backend | \`$RENDER_BACKEND\` (in-process preview: \`$IN_PROC_PREVIEW\`, rules verified: \`$RULES_VERIFIED\`, \`hb-shape\`: \`$HB_CHECKED\`) |
| Native Window First-Frame Smoke | $GUI_SMOKE_STATUS |
| QR Render & \`quirc\` Decode (\`第七倉庫\`) | Pass (\`https://example.com/archive/7\`, recommended >= \`$QR_MIN_PX\`) |
| Unverified in Headless CI | Live interactive human Japanese OS IME candidate-window composition |
| Release Artifact | \`$ARTIFACT_ID.tar.gz\` ($ARCHIVE_BYTES bytes, SHA-256: \`$ARCHIVE_SHA\`) |
EOF
fi

echo "::notice title=$ARTIFACT_ID Verified::backend=$RENDER_BACKEND inProcess=$IN_PROC_PREVIEW rules=$RULES_VERIFIED hb=$HB_CHECKED qrMin=$QR_MIN_PX gui=$GUI_SMOKE_STATUS size=${ARCHIVE_BYTES}B"
echo "=== SUCCESS: $ARTIFACT_ID ($ARCHIVE_BYTES bytes, sha256=$ARCHIVE_SHA) ==="

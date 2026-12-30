#!/bin/sh
# Builds the native Blood binary `bglyph` and packages `BloodyGlyphantom.app` for macOS.
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

OUT_DIR="${1:-build}"
BIN_PATH="$OUT_DIR/bglyph"
APP_DIR="$OUT_DIR/BloodyGlyphantom.app"

mkdir -p "$OUT_DIR"
"${BLOOD_BIN:-blood}" build bglyph.main -o "$BIN_PATH"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS"
mkdir -p "$APP_DIR/Contents/Resources/assets/sample"

cp "$BIN_PATH" "$APP_DIR/Contents/MacOS/bglyph-bin"
chmod +x "$APP_DIR/Contents/MacOS/bglyph-bin"

cat << 'EOF' > "$APP_DIR/Contents/MacOS/BloodyGlyphantom"
#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export BGLYPH_ASSETS_DIR="$DIR/../Resources/assets/sample"
exec "$DIR/bglyph-bin" gui "$@"
EOF
chmod +x "$APP_DIR/Contents/MacOS/BloodyGlyphantom"

if [ -f "assets/sample/BIZUDGothic-Regular.ttf" ]; then
    cp "assets/sample/BIZUDGothic-Regular.ttf" "$APP_DIR/Contents/Resources/assets/sample/"
fi
if [ -f "assets/sample/OFL.txt" ]; then
    cp "assets/sample/OFL.txt" "$APP_DIR/Contents/Resources/assets/sample/"
fi
if [ -f "assets/icons/AppIcon.icns" ]; then
    cp "assets/icons/AppIcon.icns" "$APP_DIR/Contents/Resources/AppIcon.icns"
fi

cat << 'EOF' > "$APP_DIR/Contents/Info.plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>en</string>
    <key>CFBundleLocalizations</key>
    <array>
        <string>en</string>
        <string>ja</string>
    </array>
    <key>CFBundleDisplayName</key>
    <string>BloodyGlyphantom</string>
    <key>CFBundleExecutable</key>
    <string>BloodyGlyphantom</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundleIconName</key>
    <string>AppIcon</string>
    <key>CFBundleIdentifier</key>
    <string>org.bloodyglyphantom.app</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>BloodyGlyphantom</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>0.1.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
    <key>NSHighResolutionCapable</key>
    <true/>
</dict>
</plist>
EOF

printf 'Built CLI binary: %s\nBuilt macOS app:  %s\n' "$BIN_PATH" "$APP_DIR"

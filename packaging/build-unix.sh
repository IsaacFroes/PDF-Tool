#!/bin/bash
# Builds PDF Tool for macOS (run it on a Mac) or Linux (run it on Linux) into dist/:
#   macOS   PDF-Tool-<version>-mac-arm64.zip (Apple silicon) and -mac-x64.zip (Intel)
#   Linux   PDF-Tool-<version>-linux-x64.deb and -linux-x64.tar.gz
# It downloads Electron, the engine that draws PDF Tool's window, and checks it against
# packaging/electron.json. .github/workflows/packages.yml runs this on GitHub's machines.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(tr -d '[:space:]' < packaging/VERSION)
electron=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' packaging/electron.json)
mkdir -p .cache build dist

# Download Electron for a system ($1, such as linux-x64), only with the checksum it must have.
fetch() {
    zip=".cache/electron-v$electron-$1.zip"
    [ -f "$zip" ] || curl -fL --retry 3 -o "$zip" "https://github.com/electron/electron/releases/download/v$electron/electron-v$electron-$1.zip"
    expected=$(sed -n "s/^    \"$1\": \"\([0-9a-f]*\)\",*$/\1/p" packaging/electron.json)
    if command -v sha256sum > /dev/null; then actual=$(sha256sum "$zip"); else actual=$(shasum -a 256 "$zip"); fi
    [ -n "$expected" ] && [ "${actual%% *}" = "$expected" ] || { echo "$zip doesn't have the checksum in packaging/electron.json." >&2; exit 1; }
}

# The app itself, into Electron's resources folder ($1).
add_app() {
    rm -f "$1/default_app.asar"
    mkdir -p "$1/app"
    cp desktop/*.js "$1/app/"
    cp packaging/eu-authorities.txt "$1/app/"  # the EU's authorities, for signer.js
    sed "s/\"version\": \"0.0.0\"/\"version\": \"$version\"/" desktop/package.json > "$1/app/package.json"
    cp -R app "$1/app/www"
}

# Switch off what PDF Tool doesn't need of Electron's program, as build.ps1 does.
turn_off_fuses() {
    python3 - "$1" <<'PYTHON'
import sys
path = sys.argv[1]
data = bytearray(open(path, 'rb').read())
mark = b'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
at = data.find(mark)
if at < 0 or data.find(mark, at + 1) >= 0 or data[at + 32] != 1:
    sys.exit("The fuses weren't found, or are of a kind this script doesn't know.")
for fuse in (0, 2, 3, 7):  # run as Node, NODE_OPTIONS, --inspect, extra rights for file://
    if fuse >= data[at + 33] or data[at + 34 + fuse] not in b'01':
        sys.exit(f"Fuse {fuse} isn't there.")
    data[at + 34 + fuse] = ord('0')
open(path, 'r+b').write(data)
PYTHON
}

build_mac() {
    fetch "darwin-$1"
    rm -rf "build/mac-$1"
    mkdir -p "build/mac-$1"
    ditto -xk ".cache/electron-v$electron-darwin-$1.zip" "build/mac-$1"
    (
        cd "build/mac-$1"
        mkdir 'PDF Tool'
        mv Electron.app 'PDF Tool/PDF Tool.app'
        mv LICENSE 'PDF Tool/LICENSE.electron.txt'
        mv LICENSES.chromium.html 'PDF Tool/'
    )
    cp README.md LICENSE "build/mac-$1/PDF Tool/"
    bundle="build/mac-$1/PDF Tool/PDF Tool.app"
    contents="$bundle/Contents"

    # Electron looks for its helpers by the program's name.
    mv "$contents/MacOS/Electron" "$contents/MacOS/PDF Tool"
    for helper in "$contents/Frameworks/Electron Helper"*.app; do
        name=$(basename "$helper" .app)
        new="PDF Tool${name#Electron}"
        mv "$helper/Contents/MacOS/$name" "$helper/Contents/MacOS/$new"
        kind=$(printf '%s' "${name#Electron Helper}" | tr -d ' ()' | tr '[:upper:]' '[:lower:]')
        plutil -replace CFBundleExecutable -string "$new" "$helper/Contents/Info.plist"
        plutil -replace CFBundleName -string "$new" "$helper/Contents/Info.plist"
        plutil -replace CFBundleDisplayName -string "$new" "$helper/Contents/Info.plist"
        plutil -replace CFBundleIdentifier -string "io.github.isaacfroes.pdftool.helper${kind:+.$kind}" "$helper/Contents/Info.plist"
        mv "$helper" "$contents/Frameworks/$new.app"
    done

    plist="$contents/Info.plist"
    plutil -replace CFBundleExecutable -string 'PDF Tool' "$plist"
    plutil -replace CFBundleName -string 'PDF Tool' "$plist"
    plutil -replace CFBundleDisplayName -string 'PDF Tool' "$plist"
    plutil -replace CFBundleIdentifier -string 'io.github.isaacfroes.pdftool' "$plist"
    plutil -replace CFBundleShortVersionString -string "$version" "$plist"
    plutil -replace CFBundleVersion -string "$version" "$plist"
    plutil -replace CFBundleIconFile -string 'pdftool.icns' "$plist"
    plutil -remove CFBundleIconName "$plist" 2> /dev/null || true
    plutil -replace LSApplicationCategoryType -string 'public.app-category.productivity' "$plist"
    # What "Open With" offers PDF Tool for. It doesn't take over opening them.
    plutil -replace CFBundleDocumentTypes -json '[{
        "CFBundleTypeName": "Documents and images", "CFBundleTypeRole": "Editor", "LSHandlerRank": "Alternate",
        "LSItemContentTypes": ["com.adobe.pdf", "public.jpeg", "public.png", "com.compuserve.gif", "org.webmproject.webp", "com.microsoft.bmp", "public.avif",
            "public.heic", "public.heif", "org.openxmlformats.wordprocessingml.document"]
    }]' "$plist"
    # PDF Tool uses none of these.
    for key in NSMicrophoneUsageDescription NSCameraUsageDescription NSBluetoothAlwaysUsageDescription NSBluetoothPeripheralUsageDescription NSAudioCaptureUsageDescription; do
        plutil -remove "$key" "$plist" 2> /dev/null || true
    done
    rm -f "$contents/Resources/electron.icns"
    cp packaging/pdftool.icns "$contents/Resources/"
    add_app "$contents/Resources"
    turn_off_fuses "$contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework"

    # Signed without an Apple certificate: the program is whole, but macOS still asks the
    # first time (see README.md).
    codesign --force --deep --sign - "$bundle"
    codesign --verify --deep --strict "$bundle"
    rm -f "dist/PDF-Tool-$version-mac-$1.zip"
    ditto -ck --sequesterRsrc "build/mac-$1" "dist/PDF-Tool-$version-mac-$1.zip"
}

build_linux() {
    fetch linux-x64
    rm -rf build/linux
    tree=build/linux/deb
    home="$tree/opt/pdf-tool"
    mkdir -p "$home" "$tree/DEBIAN" "$tree/usr/bin" "$tree/usr/share/applications" "$tree/usr/share/icons/hicolor/512x512/apps" "$tree/usr/share/doc/pdf-tool"
    unzip -q ".cache/electron-v$electron-linux-x64.zip" -d "$home"
    mv "$home/electron" "$home/pdf-tool"
    mv "$home/LICENSE" "$home/LICENSE.electron.txt"
    find "$home/locales" -type f ! -name 'en-*.pak' ! -name 'es*.pak' ! -name 'pt-*.pak' -delete
    turn_off_fuses "$home/pdf-tool"
    add_app "$home/resources"
    cp packaging/icon.png "$home/resources/app/icon.png"
    cp README.md LICENSE "$home/"

    # Without installing: the folder as it is.
    mkdir -p "build/linux/PDF Tool"
    cp -R "$home/." "build/linux/PDF Tool/"
    tar -C build/linux --owner=0 --group=0 -czf "dist/PDF-Tool-$version-linux-x64.tar.gz" 'PDF Tool'

    ln -s /opt/pdf-tool/pdf-tool "$tree/usr/bin/pdf-tool"
    cp packaging/icon.png "$tree/usr/share/icons/hicolor/512x512/apps/pdf-tool.png"
    cp LICENSE "$tree/usr/share/doc/pdf-tool/copyright"
    cat > "$tree/usr/share/applications/pdf-tool.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=PDF Tool
Comment=Merge, split, reorder and rotate PDF pages
Comment[es]=Une, divide, reordena y gira páginas de PDF
Comment[pt_BR]=Junte, divida, reordene e gire páginas de PDF
Exec=/opt/pdf-tool/pdf-tool %F
Icon=pdf-tool
Terminal=false
StartupWMClass=PDF Tool
Categories=Office;
MimeType=application/pdf;image/jpeg;image/png;image/gif;image/webp;image/bmp;image/avif;image/heic;image/heif;application/vnd.openxmlformats-officedocument.wordprocessingml.document;
DESKTOP
    cat > "$tree/DEBIAN/control" <<CONTROL
Package: pdf-tool
Version: $version
Architecture: amd64
Maintainer: IsaacFroes <35942216+IsaacFroes@users.noreply.github.com>
Homepage: https://github.com/IsaacFroes/PDF-Tool
Section: utils
Priority: optional
Installed-Size: $(du -sk "$home" | cut -f1)
Depends: libgtk-3-0t64 | libgtk-3-0, libnss3, libxss1, libxtst6, libatspi2.0-0t64 | libatspi2.0-0, libdrm2, libgbm1, libasound2t64 | libasound2, libsecret-1-0, xdg-utils
Description: Merge, split, reorder and rotate PDF pages
 Also fills in forms, turns images and Word documents into pages, adds page
 numbers and passwords. Files never leave the computer.
CONTROL
    # The engine's sandbox, which keeps the files opened away from the rest of the
    # computer, needs this where the system doesn't let programs set one up themselves.
    cat > "$tree/DEBIAN/postinst" <<'POSTINST'
#!/bin/sh
set -e
chown root:root /opt/pdf-tool/chrome-sandbox
chmod 4755 /opt/pdf-tool/chrome-sandbox
POSTINST
    chmod 755 "$tree/DEBIAN/postinst"
    dpkg-deb --root-owner-group -Zxz --build "$tree" "dist/PDF-Tool-$version-linux-x64.deb"
}

case "$(uname -s)" in
    Darwin) build_mac arm64; build_mac x64 ;;
    Linux) build_linux ;;
    *) echo 'Run this on a Mac or on Linux. On Windows, build.ps1 builds the Windows version.' >&2; exit 1 ;;
esac
ls -l dist

#!/bin/bash
set -euo pipefail
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
script_dir="$(cd "$(dirname "$0")" && pwd)"
test -f "$script_dir/macos-release.py"
test ! -e "Horizon Studio.app"
mkdir Horizon.iconset
for i in 16 32 128 256 512;do
 sips -z "$i" "$i" icon.png --out "Horizon.iconset/icon_${i}x${i}.png" >/dev/null
 n=$((2*i));sips -z "$n" "$n" icon.png --out "Horizon.iconset/icon_${i}x${i}@2x.png" >/dev/null
done
iconutil -c icns Horizon.iconset -o Horizon.icns
bundle="Horizon Studio.app"
mv ElectronRuntime/Electron.app "$bundle"
res="$bundle/Contents/Resources"
mv "$res/default_app.asar" ElectronRuntime/
mv hz-stage3 "$res/app"
cp Horizon.icns "$res/electron.icns"
cp icon.png "$res/icon.png"
mv "$bundle/Contents/MacOS/Electron" "$bundle/Contents/MacOS/Horizon Studio"
python3 - <<'PY'
from pathlib import Path
import plistlib
root=Path("Horizon Studio.app/Contents")
file=root/"Info.plist"
info=plistlib.loads(file.read_bytes())
info.update(CFBundleDisplayName="Horizon Studio",CFBundleName="Horizon Studio",CFBundleExecutable="Horizon Studio",CFBundleIdentifier="io.thetwistytie.horizonstudio",CFBundleIconFile="electron.icns",CFBundleShortVersionString="0.2.0",CFBundleVersion="203",NSMicrophoneUsageDescription="Horizon Studio uses the microphone when you dictate a message.",NSLocalNetworkUsageDescription="Connect to your development environments on your local network.")
info.pop("CFBundleIconName",None)
file.write_bytes(plistlib.dumps(info))
for f in (root/'Resources').glob('*.lproj/InfoPlist.strings'):
 f.write_text('"CFBundleDisplayName" = "Horizon Studio";\n"CFBundleName" = "Horizon Studio";\n')
for f in (root/'Frameworks').glob('*.app/Contents/Info.plist'):
 info=plistlib.loads(f.read_bytes())
 info['CFBundleIdentifier']=info['CFBundleIdentifier'].replace('com.github.Electron','io.thetwistytie.horizonstudio')
 info['CFBundleDisplayName']=info.get('CFBundleName','Electron Helper').replace('Electron','Horizon Studio')
 f.write_bytes(plistlib.dumps(info))
PY
plutil -lint "$bundle/Contents/Info.plist"
python3 "$script_dir/macos-release.py" release

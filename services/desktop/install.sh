#!/usr/bin/env bash
# Build CyberLife Assistant as an AppImage and install it for this user: the AppImage in
# ~/Applications, icons in the hicolor theme, a launcher in the app list (pin it to the dock) and
# a copy of the launcher on the desktop. Re-run after changing the app's code.
#   services/desktop/install.sh
# The packaged app still reads characters, voice services and scene assets from this checkout
# (its path is baked in at build time; override with AVATAR_HOME).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
app="$repo/apps/desktop"
id="cyberlife-assistant"

cd "$app"
npm run build
# Use the system 7-Zip instead of downloading electron-builder's copy.
if command -v 7za >/dev/null; then export ELECTRON_BUILDER_7ZIP_PATH="$(command -v 7za)"; fi
npx electron-builder --linux AppImage
image="$(ls -t dist/CyberLife_Assistant-*.AppImage | head -1)"

mkdir -p "$HOME/Applications"
dest="$HOME/Applications/CyberLife_Assistant.AppImage"
# Copy, then rename over the old one: works while the installed app is running ("Text file busy").
cp "$image" "$dest.new"
mv -f "$dest.new" "$dest"
chmod +x "$dest"

for png in "$app"/build/icons/*.png; do
  size="$(basename "$png" .png)"
  mkdir -p "$HOME/.local/share/icons/hicolor/$size/apps"
  cp "$png" "$HOME/.local/share/icons/hicolor/$size/apps/$id.png"
done

desktop="$HOME/.local/share/applications/$id.desktop"
mkdir -p "$(dirname "$desktop")"
cat >"$desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=CyberLife Assistant
Comment=AI coding agents and chat with a CyberLife android host
Exec="$dest" %U
Icon=$id
Terminal=false
Categories=Development;
StartupWMClass=$id
ENTRY
chmod +x "$desktop"
if [ -d "$HOME/Desktop" ]; then
  cp "$desktop" "$HOME/Desktop/$id.desktop"
  chmod +x "$HOME/Desktop/$id.desktop"
fi
command -v update-desktop-database >/dev/null && update-desktop-database "$HOME/.local/share/applications" || true
if [ -f "$HOME/.local/share/icons/hicolor/index.theme" ] && command -v gtk-update-icon-cache >/dev/null; then
  gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" || true
fi
echo "[desktop] installed $dest"

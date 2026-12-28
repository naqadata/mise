#!/bin/sh
set -eu

asset_dir="$(CDPATH= cd -- "$(dirname -- "$0")/../assets" && pwd)"

# macOS ships sips; the SVG masters remain the editable source of truth.
sips -s format png "$asset_dir/mise-icon.svg" --resampleHeightWidth 1024 1024 --out "$asset_dir/mise-icon-legacy.png" >/dev/null
sips -s format png "$asset_dir/mise-icon-foreground.svg" --resampleHeightWidth 432 432 --out "$asset_dir/mise-icon-foreground.png" >/dev/null
sips -s format png "$asset_dir/mise-icon-monochrome.svg" --resampleHeightWidth 432 432 --out "$asset_dir/mise-icon-monochrome.png" >/dev/null
sips -s format png "$asset_dir/mise-splash.svg" --resampleHeightWidth 600 600 --out "$asset_dir/mise-splash.png" >/dev/null

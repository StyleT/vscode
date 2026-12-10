#!/usr/bin/env bash
# Local arm64 distribution. Run in a dependency-installed checkout with its pinned Node.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
stage=${1:?pass an empty staging directory outside the checkout}
icon=${2:?pass the local Tono .icns file}
[[ $(uname -sm) == "Darwin arm64" && -f "$icon" ]]
mkdir -p "$stage"
stage=$(cd "$stage" && pwd -P)
case "$stage/" in "$root/"*) echo "Stage outside the checkout" >&2; exit 1;; esac
[[ ! -e "$stage/source" && ! -e "$stage/VSCode-darwin-arm64" ]]
cp -cR "$root" "$stage/source"
cp "$icon" "$stage/source/resources/darwin/code.icns"
cd "$stage/source"
export BUILD_SOURCEVERSION
BUILD_SOURCEVERSION=$(git rev-parse HEAD)
export VSCODE_QUALITY=stable
node --input-type=module <<'JS'
import fs from 'node:fs';
const read = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const product = { ...read('product.json'), ...read('build/tono/product.json') };
product.nameLong = product.nameShort + ' v' + read('package.json').version;
fs.writeFileSync('product.json', JSON.stringify(product, null, '\t') + '\n');
JS
pnpm run gulp vscode-darwin-arm64-min
bundle="$stage/VSCode-darwin-arm64/$(node -p "require('./product.json').nameLong").app"
for sdk in codex claude; do
	node build/agent-sdk/package.ts --sdk="$sdk" --target=darwin-arm64 --out="$stage/archives"
	destination="$bundle/Contents/Resources/tono-sdks/$sdk"
	mkdir -p "$destination"
	tar -xzf "$stage/archives/$sdk"-*-darwin-arm64.tgz -C "$destination"
done
codesign --force --deep --sign - --timestamp=none "$bundle"
codesign --verify --deep --strict "$bundle"
echo "$bundle"

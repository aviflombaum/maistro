#!/bin/bash
set -euo pipefail
version=$(bun -p 'require("./package.json").version')
arch=$(bun -p 'process.arch')
out=$PWD/dist/mAIstro-$version-$arch.dmg
stage=$(mktemp -d)
ditto dist/mAIstro.app "$stage/mAIstro.app"
ln -s /Applications "$stage/Applications"
hdiutil create -quiet -ov -fs HFS+ -format UDZO -volname mAIstro -srcfolder "$stage" "$out"
echo "$out"

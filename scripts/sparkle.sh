#!/bin/bash
set -euo pipefail
mkdir -p dist/sparkle
curl -fLsS --retry 3 https://github.com/sparkle-project/Sparkle/releases/download/2.11.0/Sparkle-2.11.0.tar.xz -o dist/sparkle.tar.xz
echo '34940e60a4f8a0b1c3bcbb8a6ecc15a0708b55d0b667e9a3bfc732df354bb89e  dist/sparkle.tar.xz' | shasum -a 256 -c -
tar -xf dist/sparkle.tar.xz -C dist/sparkle

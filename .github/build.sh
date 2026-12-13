#!/usr/bin/env bash

set -euo pipefail

bun run build
node_modules/.bin/swipt project source

# API 4 reads every platform as an object before checking minimumAPILevel.
# Swipt itself requires a jailbreak below iOS 17.
jq '
  (.swiplets[].platforms.ios | select(. == [
    {minimumVersion: "17"},
    {minimumVersion: "16.4", jailbroken: true}
  ])) = {minimumVersion: "16.4"}
' dist/swiplets.json > dist/index.json
mv dist/index.json dist/swiplets.json

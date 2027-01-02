#!/usr/bin/env bash
# Capture-only (not for merge): the steps around capture-d2.ts on the hosted Mac.
# check | app-get <run id> | app-pack
set -euo pipefail
DIR=apps/mobile/.showcase/ios-derived-data/Build/Products/Release-iphonesimulator

check() {
  echo "macOS $(sw_vers -productVersion) $(uname -m), $(xcodebuild -version | tr '\n' ' '), image ${ImageOS:-} ${ImageVersion:-}"
  echo "processors and memory $(sysctl -n hw.ncpu hw.memsize | tr '\n' ' ')"; df -h / | tail -1; date -u
  xcrun simctl list runtimes
  xcrun simctl list devicetypes | grep -E "iPhone (SE|13 mini|15|16|17)" || true
}

app_get() { # The JavaScript is inside the app, so everything but the scripts must be equal.
  local t="$RUNNER_TEMP/capture-app" from changed
  rm -rf "$t"; mkdir -p "$t"
  gh run download "$1" -R "$GITHUB_REPOSITORY" -n capture-d2-app -D "$t"
  (cd "$t" && shasum -a 256 -c app.sha256)
  grep -qx "release $(uname -m)" "$t/APP" || { echo "not an app for $(uname -m)"; return 1; }
  from=$(sed -n 's/^commit //p' "$t/APP")
  git fetch --depth 1 origin "$from"
  changed=$(git diff --name-only "$from" "$GITHUB_SHA" -- . ':(exclude)scripts' ':(exclude).github')
  [ -z "$changed" ] || { echo "sources differ from $from:"; echo "$changed"; return 1; }
  mkdir -p "$DIR"; rm -rf "$DIR/Lecturn.app"; tar -xzf "$t/app.tgz" -C "$DIR"
  echo "app of run $1, commit $from"
}

app_pack() {
  local t="$RUNNER_TEMP/capture-app-out"; rm -rf "$t"; mkdir -p "$t"
  [ -s "$DIR/Lecturn.app/main.jsbundle" ] || { echo "the app has no JavaScript inside"; ls -la "$DIR/Lecturn.app" | head -40; return 1; }
  tar -czf "$t/app.tgz" -C "$DIR" Lecturn.app
  (cd "$t" && shasum -a 256 app.tgz > app.sha256)
  { echo "commit $GITHUB_SHA"; echo "release $(uname -m)"; } > "$t/APP"
  cat "$t/APP"; ls -la "$t"
}

case "$1" in
  check) check ;;
  app-get) app_get "$2" ;;
  app-pack) app_pack ;;
  *) exit 2 ;;
esac

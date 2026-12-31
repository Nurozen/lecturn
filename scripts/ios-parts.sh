#!/usr/bin/env bash
# Capture-only (not for merge): iOS jobs that keep what they made.
# select-xcode | app-get <run id> | app-pack | capture <part>. CAPTURE_SCENES may hold the word PART between groups.
# A group may name its own device and appearance with a word such as ipad-13:dark.
set -euo pipefail
DIR=apps/mobile/.showcase/ios-derived-data/Build/Products/Debug-iphonesimulator
plist() { /usr/libexec/PlistBuddy -c "Print $2" "$1/Info.plist"; }

select_xcode() { # macos-15 starts with Xcode 16.4; macos-26 keeps its default
  if [ "$(sw_vers -productVersion | cut -d. -f1)" = 15 ]; then
    ls -d /Applications/Xcode_26*.app
    sudo xcode-select -s /Applications/Xcode_26.3.app
    # Older simulators would only add candidates for the same device names.
    xcrun simctl list runtimes
  fi
  echo "G1 image macOS $(sw_vers -productVersion) $(uname -m), $(xcodebuild -version | tr '\n' ' ')"
}

app_get() { # reuse the simulator app of an earlier run; any doubt means: build
  local t="$RUNNER_TEMP/showcase-app" from changed min newest
  rm -rf "$t"; mkdir -p "$t"
  gh run download "$1" -R "$GITHUB_REPOSITORY" -n ios-showcase-app -D "$t" || { echo "APP no artifact in run $1"; return 1; }
  (cd "$t" && shasum -a 256 -c app.sha256) || return 1
  from=$(sed -n 's/^commit //p' "$t/APP"); cat "$t/APP"
  git fetch --depth 1 origin "$from" || return 1
  # Metro serves the JavaScript from this checkout, so only native inputs must be equal. packages/, infra/ and
  # apps/marketing hold no native source; a new native dependency also changes pnpm-lock.yaml.
  changed=$(git diff --name-only "$from" "$GITHUB_SHA" -- . ':(exclude)scripts' ':(exclude).github' ':(exclude)docs' ':(exclude)apps/web' ':(exclude)apps/server' ':(exclude)apps/desktop' ':(exclude)apps/marketing' ':(exclude)infra' ':(exclude)packages' ':(exclude)apps/mobile/src' ':(exclude)apps/mobile/index.ts' ':(exclude)apps/mobile/app.config.test.ts')
  [ -z "$changed" ] || { echo "APP native inputs differ from $from:"; echo "$changed"; return 1; }
  mkdir -p "$DIR"; rm -rf "$DIR/Lecturn.app"; tar -xzf "$t/app.tgz" -C "$DIR"
  min=$(plist "$DIR/Lecturn.app" MinimumOSVersion)
  newest=$(xcrun simctl list runtimes -j | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).runtimes.filter(r=>r.isAvailable&&r.identifier.includes("iOS")).map(r=>r.version).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).at(-1)')
  [ "$(printf '%s\n%s\n' "$min" "$newest" | sort -V | head -1)" = "$min" ] || { echo "APP needs iOS $min, the simulator has $newest"; rm -rf "$DIR/Lecturn.app"; return 1; }
  echo "APP reused from run $1 (commit $from), minimum iOS $min, simulator iOS $newest"
}

app_pack() {
  local t="$RUNNER_TEMP/showcase-app-out"; rm -rf "$t"; mkdir -p "$t"
  tar -czf "$t/app.tgz" -C "$DIR" Lecturn.app
  (cd "$t" && shasum -a 256 app.tgz > app.sha256)
  { echo "commit $GITHUB_SHA"; echo "run $GITHUB_RUN_ID"; for k in MinimumOSVersion DTXcode DTSDKName; do echo "$k $(plist "$DIR/Lecturn.app" "$k")"; done; } > "$t/APP"
  cat "$t/APP" "$t/app.sha256"; ls -la "$t"
}

capture() { # one group of scenes; groups after the first start from the thread list
  # The fixture has no GitHub login; the job's token would load real pull requests.
  unset GH_TOKEN GITHUB_TOKEN
  local n=1 s list=() flags=() devices=$SHOWCASE_IOS_DEVICES look=$APPEARANCE profile=0 code=0 prewarm=on
  for s in $CAPTURE_SCENES; do if [ "$s" = PART ]; then n=$((n+1)); elif [ "$n" = "$1" ]; then case "$s" in profile:page) profile=page ;; rest:1) export F9_REST=1 ;; prewarm:off) prewarm=off ;; *:*) devices="--device ${s%%:*}"; look=${s##*:} ;; *) list+=("$s") ;; esac; fi; done
  [ ${#list[@]} -gt 0 ] || { echo "PART $1 is empty"; return 0; }
  [[ "${list[0]}" =~ ^(threads|device-approval)$ ]] || list=("threads~9$1" "${list[@]}")
  for s in "${list[@]}"; do flags+=(--scene "$s"); done
  # Fixtures are seeded for every scene named in CAPTURE_SCENES; the approval prompt would cover all other parts.
  case " ${list[*]} " in *" device-approval "*) ;; *) export CAPTURE_SCENES="${CAPTURE_SCENES//device-approval/}" ;; esac
  echo "PART $1 ($devices, $look): ${list[*]}"; echo "ran=1" >> "$GITHUB_OUTPUT"; date -u
  # Memory question (F9): the same Mac with and without the tabs that are built ahead. Metro reads this checkout, so the
  # file with one other line is enough; every part puts the branch's own file back first.
  local tabs=apps/mobile/src/features/layout/workspace/WorkspaceNativeTabs.ios.tsx
  git checkout -q "$GITHUB_SHA" -- "$tabs"
  [ "$prewarm" = on ] || cp scripts/f9/tabs-without-prewarm.txt "$tabs"
  echo "PREWARM $prewarm: $(grep 'const prewarmReady' "$tabs")"
  # A running job has no readable log; the check lines go up with the frames.
  local log=artifacts/app-store/screenshots/apple/log-part$1.txt; mkdir -p "$(dirname "$log")"
  # F9: a watcher beside the capture records why the app stands still. A CPU profile costs time itself, so only a part
  # with the word profile:page has one, and only for the first 35 s of each timed opening.
  local f9=artifacts/app-store/screenshots/apple/f9-part$1; mkdir -p "$f9"
  node scripts/capture-f9-watch.mjs "$f9" 8199 "$profile" > "$f9/stdout.txt" 2>&1 &
  WATCHER=$!
  # The time once a second from this shell and from each server: a gap in all of them is the Mac, not the app.
  while :; do date -u +%H:%M:%S; sleep 1; done > "$f9/host-seconds.txt" &
  CLOCK=$!; trap 'kill "$WATCHER" "$CLOCK" 2>/dev/null || true; sudo -n chmod -R a+rX "$F9_DIR" || true' EXIT
  export F9_DIR="$PWD/$f9" NODE_OPTIONS="${NODE_OPTIONS:-} --import=$PWD/scripts/capture-tick.mjs"
  # shellcheck disable=SC2086
  LECTURN_SHOWCASE_KEEP_OUTPUT=1 pnpm screenshots:mobile $devices --skip-build "${flags[@]}" --appearance "$look" --theme "$THEME" 2>&1 | tee "$log" |
    perl -MPOSIX -ne 'BEGIN { $| = 1 } print strftime("%H:%M:%S ", gmtime), $_' | tee "$f9/output.txt" || code=$?
  node scripts/capture-openings.mjs "$F9_DIR" || true # after the run, so that comparing pictures costs the app nothing
  return "$code"
}

case "$1" in
  select-xcode) select_xcode ;;
  app-get) app_get "$2" ;;
  app-pack) app_pack ;;
  capture) capture "$2" ;;
esac

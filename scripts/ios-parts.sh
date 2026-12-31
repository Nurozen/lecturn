#!/usr/bin/env bash
# Capture-only (not for merge): iOS jobs that keep what they made. This variant builds and watches a RELEASE app (F9).
# select-xcode | app-get <run id> | app-pack | capture <part>. CAPTURE_SCENES may hold the word PART between groups.
# A group may name its own device and appearance with a word such as ipad-13:dark; the word file-error:1 makes the
# made-up GitHub fail each time the app asks for a full file.
set -euo pipefail
PRODUCTS=apps/mobile/.showcase/ios-derived-data/Build/Products
DIR=$PRODUCTS/Release-iphonesimulator
plist() { /usr/libexec/PlistBuddy -c "Print $2" "$1/Info.plist"; }

select_xcode() {
  echo "LECTURN_SHOWCASE_RELEASE=1" >> "$GITHUB_ENV" # all later steps
  echo "G1 image macOS $(sw_vers -productVersion) $(uname -m), $(xcodebuild -version | tr '\n' ' '), image ${ImageOS:-} ${ImageVersion:-}"
  echo "G1 processors and memory $(sysctl -n hw.ncpu hw.memsize machdep.cpu.brand_string | tr '\n' ' ')"
  df -h / | tail -1; date -u
  xcrun simctl list runtimes -j | node -e '
    const all = JSON.parse(require("fs").readFileSync(0, "utf8")).runtimes.filter((r) => r.identifier.includes("iOS"));
    for (const r of all) console.log("G1 runtime", r.version, r.buildversion, "available", r.isAvailable, (r.supportedArchitectures ?? []).join("+"));
    const mine = process.arch === "x64" ? "x86_64" : "arm64";
    if (!all.some((r) => r.isAvailable && (!r.supportedArchitectures || r.supportedArchitectures.includes(mine)))) { console.log("G1 no iOS simulator for", mine); process.exit(1); }'
}

fetch_app() { # <run> <folder>: the app of an earlier run; the network of a runner can fail for a while
  local i
  for i in 1 2 3 4; do
    rm -rf "$2"; mkdir -p "$2"
    gh run download "$1" -R "$GITHUB_REPOSITORY" -n ios-showcase-app -D "$2" && return 0
    echo "APP download $i of run $1 failed"; sleep 20
  done
  return 1
}

app_get() { # reuse the app of an earlier run. Its JavaScript is inside, so everything but the scripts must be equal.
  local t="$RUNNER_TEMP/showcase-app" from changed
  fetch_app "$1" "$t" || { echo "APP no artifact in run $1"; return 1; }
  (cd "$t" && shasum -a 256 -c app.sha256) || return 1
  cat "$t/APP"; grep -qx "release $(uname -m)" "$t/APP" || { echo "APP is not a release app for $(uname -m)"; return 1; }
  from=$(sed -n 's/^commit //p' "$t/APP")
  git fetch --depth 1 origin "$from" || return 1
  changed=$(git diff --name-only "$from" "$GITHUB_SHA" -- . ':(exclude)scripts' ':(exclude).github')
  [ -z "$changed" ] || { echo "APP sources differ from $from:"; echo "$changed"; return 1; }
  mkdir -p "$DIR"; rm -rf "$DIR/Lecturn.app"; tar -xzf "$t/app.tgz" -C "$DIR"
  ln -sfn Release-iphonesimulator "$PRODUCTS/Debug-iphonesimulator" # a later step reads the version there
  echo "APP reused from run $1 (commit $from)"
}

app_pack() {
  local t="$RUNNER_TEMP/showcase-app-out"; rm -rf "$t"; mkdir -p "$t"
  [ -s "$DIR/Lecturn.app/main.jsbundle" ] || { echo "APP has no JavaScript inside"; ls -la "$DIR/Lecturn.app" | head -40; return 1; }
  ln -sfn Release-iphonesimulator "$PRODUCTS/Debug-iphonesimulator"
  tar -czf "$t/app.tgz" -C "$DIR" Lecturn.app
  (cd "$t" && shasum -a 256 app.tgz > app.sha256)
  { echo "commit $GITHUB_SHA"; echo "run $GITHUB_RUN_ID"; echo "release $(uname -m)"; for k in MinimumOSVersion DTXcode DTSDKName; do echo "$k $(plist "$DIR/Lecturn.app" "$k")"; done; } > "$t/APP"
  cat "$t/APP" "$t/app.sha256"; ls -la "$t"
}

main_tree() { # <commit> <run with main's app>: main's sources, servers and finished app beside this checkout
  local sha=$1 from=$2 t="$RUNNER_TEMP/main-app" tree="$RUNNER_TEMP/main-tree" i built changed f
  [ ! -e "$tree/ready" ] || return 0
  fetch_app "$from" "$t"
  (cd "$t" && shasum -a 256 -c app.sha256); cat "$t/APP"; grep -qx "release $(uname -m)" "$t/APP"
  for i in 1 2 3; do
    rm -rf "$tree"; git worktree prune
    git fetch --depth 1 origin "$sha" && git worktree add --detach "$tree" "$sha" 2>&1 | tail -1 && break
    [ "$i" -lt 3 ] || exit 1; sleep 20
  done
  built=$(sed -n 's/^commit //p' "$t/APP"); git fetch --depth 1 origin "$built"
  changed=$(git diff --name-only "$built" "$sha" -- . ':(exclude)scripts' ':(exclude).github')
  [ -z "$changed" ] || { echo "MAIN sources differ from its app:"; echo "$changed"; exit 1; }
  for f in mobile-showcase.ts capture-openings.mjs capture-tick.mjs capture-f9-beat.mjs capture-github.ts; do cmp "scripts/$f" "$tree/scripts/$f"; done
  mkdir -p "$tree/$DIR"; tar -xzf "$t/app.tgz" -C "$tree/$DIR"
  (cd "$tree" && vp install --filter=@lecturn/mobile... --filter=@lecturn/scripts... --filter=lecturn...)
  touch "$tree/ready"; echo "MAIN ready in $tree, app of run $from (commit $built)"; date -u
}

calm() { # a part starts on a quiet machine, so that the part before it is not counted into its load
  local i now
  for i in $(seq 1 24); do now=$(sysctl -n vm.loadavg | awk '{print $2}'); awk -v l="$now" 'BEGIN { exit !(l < 6) }' && break; sleep 10; done
  echo "CALM load $now after $((i - 1)) waits of 10 s"
}

capture() { # one group of scenes; groups after the first start from the thread list
  local n=1 s list=() flags=() devices=$SHOWCASE_IOS_DEVICES look=$APPEARANCE variant="" main="" text="" root=$PWD here=$PWD
  for s in $CAPTURE_SCENES; do
    if [ "$s" = PART ]; then n=$((n+1)); continue; fi
    [ "$n" = "$1" ] || continue
    case "$s" in
      file-error:*) export CAPTURE_FILE_ERROR=1 ;;
      run:*) variant=${s#*:} ;;             # M main, N both changes, O the branch as it is, T the tab change only
      main:*) main=${s#*:} ;;               # main:<commit>:<run>, once in the first part of a job with M parts
      text:*) text=" text=${s#*:}" ;;       # the app's own text size
      look:*) export CAPTURE_LOOK=${s#*:} ;; # video or stream: pictures of the timed steps
      long:*) export CAPTURE_LONG_TITLE=1 ;;
      *:*) devices="--device ${s%%:*}"; look=${s##*:} ;;
      *) list+=("$s") ;;
    esac
  done
  [ ${#list[@]} -gt 0 ] || { echo "PART $1 is empty"; return 0; }
  echo "ran=1" >> "$GITHUB_OUTPUT"
  [ -z "$main" ] || main_tree "${main%%:*}" "${main##*:}"
  # The fixture has no GitHub login; the job's token would load real pull requests.
  unset GH_TOKEN GITHUB_TOKEN F9_SWITCHES
  case "$variant" in
    "") ;;
    M) root="$RUNNER_TEMP/main-tree"; [ -e "$root/ready" ] ;;
    N) export F9_SWITCHES="tabs=new rows=new$text" ;;
    O) export F9_SWITCHES="tabs=old rows=old$text" ;;
    T) export F9_SWITCHES="tabs=new rows=old$text" ;;
    F) ;; # the final head's own app, it has no switches
    *) echo "unknown variant $variant"; exit 1 ;;
  esac
  [[ "${list[0]}" =~ ^(threads|device-approval)$ ]] || list=("threads~9$1" "${list[@]}")
  for s in "${list[@]}"; do flags+=(--scene "$s"); done
  # Fixtures are seeded for every scene named in CAPTURE_SCENES; the approval prompt would cover all other parts.
  case " ${list[*]} " in *" device-approval "*) ;; *) export CAPTURE_SCENES="${CAPTURE_SCENES//device-approval/}" ;; esac
  [ -z "$variant" ] || calm
  echo "PART $1 variant ${variant:--} switches '${F9_SWITCHES:-}' ($devices, $look, file error ${CAPTURE_FILE_ERROR:-0}): ${list[*]}"; date -u
  # A running job has no readable log; the check lines go up with the frames.
  local shots=artifacts/app-store/screenshots/apple log f9 code=0; log=$here/$shots/log-part$1.txt; f9=$here/$shots/f9-part$1; mkdir -p "$f9"
  { echo "part $1 variant $variant switches ${F9_SWITCHES:-} devices $devices $look run ${GITHUB_RUN_ID:-}"; sw_vers -productVersion; xcodebuild -version; echo "image ${ImageOS:-} ${ImageVersion:-}"; git -C "$root" rev-parse HEAD; shasum -a 256 "$root/$DIR/Lecturn.app/main.jsbundle" "$root/$DIR/Lecturn.app/Lecturn"; date -u; } > "$f9/variant.txt"; cat "$f9/variant.txt"
  cd "$root"
  node scripts/capture-f9-beat.mjs "$f9" > "$f9/stdout.txt" 2>&1 &
  WATCHER=$!
  # The time once a second from this shell and from each server: a gap in all of them is the Mac, not the app.
  while :; do date -u +%H:%M:%S; sleep 1; done > "$f9/host-seconds.txt" &
  CLOCK=$!; trap 'kill "$WATCHER" "$CLOCK" 2>/dev/null || true' EXIT
  export F9_DIR="$f9" NODE_OPTIONS="${NODE_OPTIONS:-} --import=$root/scripts/capture-tick.mjs"
  # shellcheck disable=SC2086
  LECTURN_SHOWCASE_KEEP_OUTPUT=1 pnpm screenshots:mobile $devices --skip-build "${flags[@]}" --appearance "$look" --theme "$THEME" 2>&1 | tee "$log" |
    perl -MPOSIX -ne 'BEGIN { $| = 1 } print strftime("%H:%M:%S ", gmtime), $_' | tee "$f9/output.txt" || code=$?
  # The next part of the same device writes over the pictures.
  mkdir -p "$f9/pictures"; cp -R "$root/$shots/$(sed 's/.*--device //' <<< "$devices")" "$f9/pictures/" || true
  return "$code"
}

case "$1" in
  select-xcode) select_xcode ;;
  app-get) app_get "$2" ;;
  app-pack) app_pack ;;
  capture) capture "$2" ;;
esac

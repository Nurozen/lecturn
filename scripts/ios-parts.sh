#!/usr/bin/env bash
# Capture-only (not for merge): iOS jobs that keep what they made. This variant builds and watches a RELEASE app (F9).
# starts:<minutes> in a group runs the start job (F9) with both sides' apps instead of pictures.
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

app_get() { # reuse the app of an earlier run. Its JavaScript is inside, so everything but the scripts must be equal.
  local t="$RUNNER_TEMP/showcase-app" from changed
  rm -rf "$t"; mkdir -p "$t"
  gh run download "$1" -R "$GITHUB_REPOSITORY" -n ios-showcase-app -D "$t" || { echo "APP no artifact in run $1"; return 1; }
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

starts() { # F9 start job. Words: starts:<minutes>, main:<commit>:<run with main's app>
  local w minutes=60 sha="" from="" t="$RUNNER_TEMP/main-app" tree="$RUNNER_TEMP/main-tree" out shots=artifacts/app-store/screenshots/apple
  for w in "$@"; do case "$w" in starts:*) minutes=${w#*:} ;; main:*) sha=$(cut -d: -f2 <<< "$w"); from=$(cut -d: -f3 <<< "$w") ;; esac; done
  echo "ran=1" >> "$GITHUB_OUTPUT"; date -u; echo "STARTS $minutes min, main $sha, its app from run $from"
  if [ ! -e "$tree/ready" ]; then # main's sources for main's servers, and main's finished app
    rm -rf "$t"; mkdir -p "$t"; gh run download "$from" -R "$GITHUB_REPOSITORY" -n ios-showcase-app -D "$t"
    (cd "$t" && shasum -a 256 -c app.sha256 && tar -xzf app.tgz); cat "$t/APP"; grep -qx "release $(uname -m)" "$t/APP"
    # A plain worktree gets all files in one download and leaves .repos out like this checkout ("checkout <sha> -- ." fetched
    # them one by one, 45 minutes in run 52894431469). The left-over of a failed try is removed first.
    for i in 1 2 3; do
      rm -rf "$tree"; git worktree prune
      git fetch --depth 1 origin "$sha" && git worktree add --detach "$tree" "$sha" 2>&1 | tail -1 && break
      [ "$i" -lt 3 ] || exit 1; sleep 20
    done
    date -u; ls "$tree"; [ ! -e "$tree/.repos" ]
    (cd "$tree" && vp install --filter=@lecturn/scripts... --filter=lecturn...); date -u
    cp scripts/capture-servers.ts "$tree/scripts/"; cmp scripts/capture-tick.mjs "$tree/scripts/capture-tick.mjs"
    touch "$tree/ready"
  fi
  unset GH_TOKEN GITHUB_TOKEN
  out=$PWD/$shots/starts-$PART_NUMBER; mkdir -p "$out"
  { sw_vers -productVersion; xcodebuild -version; echo "${ImageOS:-} ${ImageVersion:-}"; date -u; git rev-parse HEAD; echo "$sha"; cat "$RUNNER_TEMP/showcase-app/APP" "$t/APP"; } > "$out/versions.txt"
  export SIDES="[{\"side\":\"branch\",\"tree\":\"$PWD\",\"source\":\"$PWD/$DIR/Lecturn.app\"},{\"side\":\"main\",\"tree\":\"$tree\",\"source\":\"$t/Lecturn.app\"}]"
  node scripts/capture-starts.mjs "$out" "$minutes" 2>&1 | tee "$out/output.txt"
}

capture() { # one group of scenes; groups after the first start from the thread list
  local words; words=$(awk -v n="$1" 'BEGIN { RS = "PART" } NR == n' <<< "$CAPTURE_SCENES" | tr '\n' ' ')
  # shellcheck disable=SC2086
  case "$words" in *starts:*) CAPTURE_SCENES=threads PART_NUMBER=$1 starts $words; return ;; esac
  # The fixture has no GitHub login; the job's token would load real pull requests.
  unset GH_TOKEN GITHUB_TOKEN
  local n=1 s list=() flags=() devices=$SHOWCASE_IOS_DEVICES look=$APPEARANCE
  for s in $CAPTURE_SCENES; do if [ "$s" = PART ]; then n=$((n+1)); elif [ "$n" = "$1" ]; then case "$s" in file-error:*) export CAPTURE_FILE_ERROR=1 ;; *:*) devices="--device ${s%%:*}"; look=${s##*:} ;; *) list+=("$s") ;; esac; fi; done
  [ ${#list[@]} -gt 0 ] || { echo "PART $1 is empty"; return 0; }
  [[ "${list[0]}" =~ ^(threads|device-approval)$ ]] || list=("threads~9$1" "${list[@]}")
  for s in "${list[@]}"; do flags+=(--scene "$s"); done
  # Fixtures are seeded for every scene named in CAPTURE_SCENES; the approval prompt would cover all other parts.
  case " ${list[*]} " in *" device-approval "*) ;; *) export CAPTURE_SCENES="${CAPTURE_SCENES//device-approval/}" ;; esac
  echo "PART $1 ($devices, $look, file error ${CAPTURE_FILE_ERROR:-0}): ${list[*]}"; echo "ran=1" >> "$GITHUB_OUTPUT"; date -u
  # A running job has no readable log; the check lines go up with the frames.
  local shots=artifacts/app-store/screenshots/apple log f9 code=0; log=$shots/log-part$1.txt; f9=$shots/f9-part$1; mkdir -p "$f9"
  node scripts/capture-f9-beat.mjs "$f9" > "$f9/stdout.txt" 2>&1 &
  WATCHER=$!
  # The time once a second from this shell and from each server: a gap in all of them is the Mac, not the app.
  while :; do date -u +%H:%M:%S; sleep 1; done > "$f9/host-seconds.txt" &
  CLOCK=$!; trap 'kill "$WATCHER" "$CLOCK" 2>/dev/null || true' EXIT
  export F9_DIR="$PWD/$f9" NODE_OPTIONS="${NODE_OPTIONS:-} --import=$PWD/scripts/capture-tick.mjs"
  # shellcheck disable=SC2086
  LECTURN_SHOWCASE_KEEP_OUTPUT=1 pnpm screenshots:mobile $devices --skip-build "${flags[@]}" --appearance "$look" --theme "$THEME" 2>&1 | tee "$log" |
    perl -MPOSIX -ne 'BEGIN { $| = 1 } print strftime("%H:%M:%S ", gmtime), $_' | tee "$f9/output.txt" || code=$?
  node scripts/capture-openings.mjs "$F9_DIR" || true # after the run, so that comparing pictures costs the app nothing
  # The next part of the same device writes over the pictures.
  mkdir -p "$f9/pictures"; cp -R "$shots/$(sed 's/.*--device //' <<< "$devices")" "$f9/pictures/" || true
  return "$code"
}

case "$1" in
  select-xcode) select_xcode ;;
  app-get) app_get "$2" ;;
  app-pack) app_pack ;;
  capture) capture "$2" ;;
esac

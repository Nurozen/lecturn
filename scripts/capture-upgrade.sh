#!/usr/bin/env bash
# Capture-only (not for merge): stored secure entries across a real app update.
# android-build <old|new> <sha> | android-check <apk dir> | ios-new <head sha>, ios-app, ios-old <base sha>, ios-check (in this order)
set -euo pipefail
PKG=com.cloudgatherer.lecturn
OUT="$RUNNER_TEMP/upgrade-out"
mkdir -p "$OUT"
export APP_VARIANT=production EXPO_NO_GIT_STATUS=1 LECTURN_MOBILE_UPDATES_ENABLED=0 MOBILE_VERSION_POLICY=appVersion

set_mode() { # old|new, sha
  local mode=read; [ "$1" = old ] && mode=write
  printf 'export const UPGRADE_PROBE: string = "%s";\nexport const UPGRADE_LABEL: string = "%s %s";\n' "$mode" "$1" "${2:0:10}" \
    > apps/mobile/src/features/showcase/upgradeProbeMode.ts
}

android_build() {
  set_mode "$1" "$2"
  (cd apps/mobile && pnpm exec expo prebuild --clean --platform android)
  cd apps/mobile/android
  local ok=0
  for _ in 1 2 3 4; do
    ./gradlew app:assembleRelease -PreactNativeArchitectures=x86_64 -x lintVitalRelease -x lintVitalAnalyzeRelease && { ok=1; break; }
    sleep 45
  done
  [ $ok = 1 ]
  cp app/build/outputs/apk/release/app-release.apk "$OUT/$1.apk"
  "$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2" dump badging "$OUT/$1.apk" | grep -E "^package|minSdk|targetSdk|sdkVersion" | sed "s/^/G1 $1 /" | tee "$OUT/$1-badging.txt"
}

verdict() { # json files
  local bad=0 f
  for f in "$@"; do
    echo "== $(basename "$f")"
    node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const l of r.lines)console.log("[upgrade]",l.ok===null?"INFO":l.ok?"PASS":"FAIL",l.text);process.exit(r.failed===0?0:1)' "$f" || bad=1
  done
  return $bad
}

# --- Android ---
android_wait() { # result name
  local i
  for i in $(seq 1 90); do
    if adb shell "ls /data/data/$PKG/files" 2>/dev/null | tr -d '\r' | grep -qE "^$1\.json$|-stopped\.json$"; then
      sleep 2
      adb shell "ls /data/data/$PKG/files" | tr -d '\r' | grep -E '^upgrade-(write|read)' | while read -r f; do adb exec-out cat "/data/data/$PKG/files/$f" < /dev/null > "$OUT/$f"; done
      adb exec-out screencap -p > "$OUT/$1.png"
      [ -s "$OUT/$1.json" ] && return 0
      verdict "$OUT"/*-stopped.json || true
      return 1
    fi
    sleep 2
  done
  echo "no $1.json after 180s"; adb exec-out screencap -p > "$OUT/$1-missing.png"; adb logcat -d -b crash | tail -60; return 1
}
android_pid() { adb shell pidof "$PKG" | tr -d '\r' || true; }
android_launch() { adb shell am start -W -n "$(adb shell cmd package resolve-activity --brief "$PKG" | tr -d '\r' | tail -1)" > /dev/null; }
android_info() { adb shell dumpsys package "$PKG" | grep -E "versionName|firstInstallTime|lastUpdateTime|minSdk" | sed "s/^ */$1 /" | tee -a "$OUT/processes.txt"; }

android_check() {
  adb root; sleep 5; adb wait-for-device; adb logcat -G 16M
  adb install "$1/old.apk"; android_info "old"
  android_launch; android_wait upgrade-write; local p0; p0=$(android_pid)
  adb install -r "$1/new.apk"; android_info "new"
  android_launch; android_wait upgrade-read-1; local p1; p1=$(android_pid)
  adb shell am force-stop "$PKG"
  for _ in $(seq 1 30); do [ -z "$(android_pid)" ] && break; sleep 1; done
  [ -z "$(android_pid)" ]
  echo "pid $p1 is gone" | tee -a "$OUT/processes.txt"
  android_launch; android_wait upgrade-read-2; local p2; p2=$(android_pid)
  echo "pids: main $p0, first start after the update $p1, after the restart $p2" | tee -a "$OUT/processes.txt"
  adb logcat -d | grep -E "UnsatisfiedLinkError|NitroModules|LecturnNativeControls|NoSuchMethodError|FATAL EXCEPTION" > "$OUT/logcat.txt" || true
  echo "logcat hits: $(wc -l < "$OUT/logcat.txt")"
  [ -n "$p0" ] && [ -n "$p1" ] && [ -n "$p2" ] && [ "$p0" != "$p1" ] && [ "$p1" != "$p2" ]
  verdict "$OUT/upgrade-write.json" "$OUT/upgrade-read-1.json" "$OUT/upgrade-read-2.json"
}

# --- iOS ---
ios_get() { # old|new, sha: the release app an earlier run built from exactly this commit
  local f; f=$(find "$RUNNER_TEMP/upgrade-get" -name "$1-$2.tgz" 2>/dev/null | head -1)
  [ -n "$f" ] || { echo "APP $1 release app of ${2:0:10}: not in the earlier run"; return 0; }
  mkdir -p "$RUNNER_TEMP/upgrade-apps/$1"; tar -xzf "$f" -C "$RUNNER_TEMP/upgrade-apps/$1"
  echo "G1 $1 release app reused, commit $2" | tee -a "$OUT/ios-info.txt"
}
ios_versions() { # old|new
  local k; for k in MinimumOSVersion DTXcode DTSDKName CFBundleShortVersionString; do
    echo "G1 $1 $k $(/usr/libexec/PlistBuddy -c "Print $k" "$RUNNER_TEMP/upgrade-apps/$1/Lecturn.app/Info.plist")" | tee -a "$OUT/ios-info.txt"
  done
}
ios_build() { # old|new, sha
  set_mode "$1" "$2"
  (cd apps/mobile && pnpm exec expo prebuild --clean --platform ios)
  local dd="$RUNNER_TEMP/upgrade-dd-$1"
  echo "G1 $1 XCFramework switches: $(grep -oE '\[Expo\] Switch [A-Za-z0-9_]+ XCFramework' apps/mobile/ios/Pods/Pods.xcodeproj/project.pbxproj | sort -u | awk '{print $3}' | tr '\n' ' ')" | tee -a "$OUT/ios-info.txt"
  SECONDS=0
  (cd apps/mobile && NODE_ENV=production xcodebuild -workspace ios/Lecturn.xcworkspace -scheme Lecturn -configuration Release -sdk iphonesimulator \
    -derivedDataPath "$dd" -quiet ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES build)
  echo "G1 $1 release xcodebuild ${SECONDS}s" | tee -a "$OUT/ios-info.txt"
  mkdir -p "$RUNNER_TEMP/upgrade-apps/$1"
  cp -R "$dd/Build/Products/Release-iphonesimulator/Lecturn.app" "$RUNNER_TEMP/upgrade-apps/$1/"
  rm -rf "$dd"
  mkdir -p "$RUNNER_TEMP/upgrade-pack"
  tar -czf "$RUNNER_TEMP/upgrade-pack/$1-$2.tgz" -C "$RUNNER_TEMP/upgrade-apps/$1" Lecturn.app
  ios_versions "$1"
}
ios_wait() { # udid, result name
  local dir; dir="$(xcrun simctl get_app_container "$1" "$PKG" data)/Documents"
  for _ in $(seq 1 90); do
    if [ -s "$dir/$2.json" ] || ls "$dir" 2>/dev/null | grep -q -- "-stopped.json"; then
      sleep 2; cp "$dir"/upgrade-write*.json "$dir"/upgrade-read*.json "$OUT/" 2>/dev/null || true
      xcrun simctl io "$1" screenshot "$OUT/$2.png" > /dev/null 2>&1 || true
      [ -s "$OUT/$2.json" ] && return 0
      verdict "$OUT"/*-stopped.json || true
      return 1
    fi
    sleep 2
  done
  echo "no $2.json after 180s"; xcrun simctl io "$1" screenshot "$OUT/$2-missing.png" || true
  xcrun simctl spawn "$1" log show --last 4m --style compact --predicate 'process == "Lecturn"' 2>/dev/null | tail -80
  return 1
}
ios_launch() { xcrun simctl launch "$1" "$PKG" | awk '{print $NF}'; }

ios_crash() { # newest crash report: why the app stopped
  local f; f=$(ls -t ~/Library/Logs/DiagnosticReports/Lecturn*.ips 2>/dev/null | head -1) || true
  [ -n "$f" ] || { echo "no crash report"; return 0; }
  cp "$f" "$OUT/" || true
  echo "CRASH REPORT $(basename "$f")"
  sed 1d "$f" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(JSON.stringify({exception:r.exception,termination:r.termination,asi:r.asi,procLaunch:r.procLaunch},null,1).slice(0,4000))' || head -c 3000 "$f"
}
ios_sim() { # name -> udid of a new booted simulator
  local type runtime udid
  runtime=$(xcrun simctl list runtimes -j | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).runtimes.filter(r=>r.isAvailable&&r.identifier.includes("iOS")).sort((a,b)=>a.version.localeCompare(b.version,undefined,{numeric:true})).at(-1).identifier')
  type=$(xcrun simctl list runtimes -j | RT="$runtime" node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).runtimes.find(r=>r.identifier===process.env.RT).supportedDeviceTypes.filter(d=>d.productFamily==="iPhone"&&/Pro$/.test(d.name)).at(-1).identifier')
  udid=$(xcrun simctl create "$1" "$type" "$runtime")
  xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b > /dev/null
  echo "simulator $type $runtime" >> "$OUT/processes.txt"
  echo "$udid"
}
# Prints the centre of the smallest element whose label matches, or nothing.
ios_find() { axe describe-ui --udid "$1" 2>/dev/null | RE="$2" node -e 'const re=new RegExp(process.env.RE);const hits=[];const walk=(n)=>{if(Array.isArray(n))return n.forEach(walk);if(!n||typeof n!=="object")return;if(re.test(String(n.AXLabel??""))&&n.frame?.width>0)hits.push(n.frame);walk(n.children)};walk(JSON.parse(require("fs").readFileSync(0,"utf8")));hits.sort((a,b)=>a.width*a.height-b.width*b.height);if(hits[0])console.log(Math.round(hits[0].x+hits[0].width/2),Math.round(hits[0].y+hits[0].height/2))' 2>/dev/null || true; }
ios_tap() { # udid, label pattern, seconds to look
  local at; for _ in $(seq 1 "$3"); do at=$(ios_find "$1" "$2"); [ -n "$at" ] && break; sleep 1; done
  echo "tap $2 at ${at:-none}"
  [ -n "$at" ] || return 1
  axe tap -x "${at% *}" -y "${at#* }" --udid "$1" > /dev/null; sleep 3
}
ios_shot() { xcrun simctl io "$1" screenshot "$OUT/$2.png" > /dev/null 2>&1 || true; }

ios_frameworks() { # every @rpath library a binary loads is in the app, or is Swift's own
  local app="$RUNNER_TEMP/upgrade-apps/$1/Lecturn.app" f lib weak total=0 missing=0 files
  files=$(find "$app" -type f \( -perm -u+x -o -name '*.dylib' \) | while read -r f; do file -b "$f" | grep -q "Mach-O" && echo "$f"; done; true)
  while read -r f; do
    weak=$(otool -l "$f" 2>/dev/null | awk '/LC_LOAD_WEAK_DYLIB/{w=1} w&&/ name /{print $2; w=0}' || true)
    while read -r lib; do
      [ -n "$lib" ] || continue; total=$((total+1))
      [ -e "$app/Frameworks/${lib#@rpath/}" ] || [ -e "$(dirname "$f")/Frameworks/${lib#@rpath/}" ] && continue
      [ "$(basename "$f")" = "$(basename "$lib")" ] && continue
      case "$lib" in @rpath/libswift*) continue ;; esac
      grep -qxF "$lib" <<< "$weak" && { echo "FRAMEWORKS $1 weak and absent: ${f#"$app"/} -> $lib"; continue; }
      missing=$((missing+1)); echo "FRAMEWORKS $1 MISSING: ${f#"$app"/} -> $lib"
    done < <(otool -L "$f" 2>/dev/null | sed -nE 's/^[[:space:]]+(@rpath.*) \(compatibility.*/\1/p' | sort -u)
  done <<< "$files"
  echo "FRAMEWORKS $1: $(wc -l <<< "$files" | tr -d ' ') binaries, $total @rpath loads, $missing missing"
  echo "FRAMEWORKS $1 in the app: $(ls "$app/Frameworks" | tr '\n' ' ')"
}

ios_app() { # the new release build as the real app: starts, stays up, opens the QR scanner
  ios_frameworks new | tee -a "$OUT/ios-info.txt"
  local udid pid bad=0; udid=$(ios_sim "App iPhone")
  xcrun simctl install "$udid" "$RUNNER_TEMP/upgrade-apps/new/Lecturn.app"
  mkdir -p "$(xcrun simctl get_app_container "$udid" "$PKG" data)/Documents"
  touch "$(xcrun simctl get_app_container "$udid" "$PKG" data)/Documents/upgrade-open-app"
  pid=$(ios_launch "$udid") || { echo "APP did not launch"; ios_crash; return 1; }
  sleep 25; ios_shot "$udid" app-start
  kill -0 "$pid" 2>/dev/null || { echo "APP stopped at launch (pid $pid)"; sleep 10; ios_crash; return 1; }
  echo "APP started, pid $pid is up after 25s" | tee -a "$OUT/ios-info.txt"
  axe describe-ui --udid "$udid" > "$OUT/app-start.json" 2>/dev/null || true
  ios_tap "$udid" "^(Allow|Don.t Allow|Not Now)$" 3 || true
  for _ in 1 2 3; do [ -n "$(ios_find "$udid" '^Scan QR code$')" ] && break; ios_tap "$udid" "^Add environment$" 15 || break; done
  ios_shot "$udid" app-add-environment
  if ios_tap "$udid" "^Scan QR code$" 10; then
    ios_shot "$udid" app-camera-question
    ios_tap "$udid" "^(OK|Allow|Allow While Using App|While Using the App)$" 10 || true
    sleep 8; ios_shot "$udid" app-qr-scanner
    axe describe-ui --udid "$udid" > "$OUT/app-qr-scanner.json" 2>/dev/null || true
  else bad=1; axe describe-ui --udid "$udid" > "$OUT/app-no-scanner.json" 2>/dev/null || true; fi
  if kill -0 "$pid" 2>/dev/null; then echo "APP pid $pid is up after the scanner step, scanner reached: $([ $bad = 0 ] && echo yes || echo no)" | tee -a "$OUT/ios-info.txt"
  else echo "APP stopped at the scanner"; sleep 10; ios_crash; return 1; fi
  xcrun simctl shutdown "$udid" || true
}

ios_tree() { # checks a commit out and installs its packages
  git fetch --depth 1 origin "$1"
  git checkout -f "$1"
  vp install --filter=@lecturn/mobile... --filter=@lecturn/scripts... --filter=lecturn...
  local d ok=0
  d=$(node -p "require('path').dirname(require.resolve('react-native-enriched-markdown/package.json',{paths:['apps/mobile']}))")
  for _ in $(seq 1 12); do
    if ! (cd "$d" && npm run postinstall 2>&1) | grep -q "WARNING: vendor-grammars" && [ -d "$d/ios/vendor/RaTeX.xcframework" ]; then ok=1; break; fi
    sleep 30
  done
  [ $ok = 1 ]
}

ios_old() { # main's build, from the base commit
  if [ -d "$RUNNER_TEMP/upgrade-apps/old/Lecturn.app" ]; then ios_versions old
  else ios_tree "$1"; ios_build old "$1"; fi
  ios_frameworks old | tee -a "$OUT/ios-info.txt"
}

ios_restore() { # this head again, for the pictures
  xcrun simctl shutdown all || true
  if [ "$(git rev-parse HEAD)" = "$1" ]; then git checkout -f "$1" -- apps/mobile/src/features/showcase/upgradeProbeMode.ts
  else ios_tree "$1"; fi
  git status --short | head -20
}

ios_check() { # the update itself
  local udid p0 p1 p2 apps="$RUNNER_TEMP/upgrade-apps"
  udid=$(ios_sim "Upgrade iPhone")
  xcrun simctl install "$udid" "$apps/old/Lecturn.app"
  p0=$(ios_launch "$udid"); ios_wait "$udid" upgrade-write
  xcrun simctl terminate "$udid" "$PKG"
  while kill -0 "$p0" 2>/dev/null; do sleep 1; done
  echo "main's process $p0 is gone; installing the new app over it" | tee -a "$OUT/processes.txt"
  xcrun simctl install "$udid" "$apps/new/Lecturn.app"
  p1=$(ios_launch "$udid"); ios_wait "$udid" upgrade-read-1 || { ios_crash; return 1; }
  xcrun simctl terminate "$udid" "$PKG"
  for _ in $(seq 1 60); do kill -0 "$p1" 2>/dev/null || break; sleep 1; done
  if kill -0 "$p1" 2>/dev/null; then echo "pid $p1 did not end"; return 1; fi
  echo "pid $p1 is gone" | tee -a "$OUT/processes.txt"
  p2=$(ios_launch "$udid"); ios_wait "$udid" upgrade-read-2
  echo "pids: main $p0, first start after the update $p1, after the restart $p2" | tee -a "$OUT/processes.txt"
  [ -n "$p2" ] && [ "$p1" != "$p2" ] && [ "$p0" != "$p1" ]
  verdict "$OUT/upgrade-write.json" "$OUT/upgrade-read-1.json" "$OUT/upgrade-read-2.json"
}

case "$1" in
  android-build) android_build "$2" "$3" ;;
  android-check) android_check "$2" ;;
  ios-new) if [ -d "$RUNNER_TEMP/upgrade-apps/new/Lecturn.app" ]; then ios_versions new; else ios_build new "$2"; fi ;;
  ios-get) ios_get "$2" "$3" ;;
  ios-restore) ios_restore "$2" ;;
  ios-app) ios_app ;;
  ios-old) ios_old "$2" ;;
  ios-check) ios_check ;;
esac

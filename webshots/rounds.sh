#!/bin/bash
# usage: rounds.sh <group> <tree of main> <tree of head> : makes one home of made-up data with main, then shows the
# same copy of it, at the same path, first with main (before) and then with head (after).
# Needs SHOTS_WORK (scratch) and SHOTS_OUT (what is uploaded). SIDES can name one side only.
set -u
group=$1 main=$2 head=$3
here=$(cd "$(dirname "$0")" && pwd)
port=${SHOTS_PORT:-21810}
mkdir -p "$SHOTS_WORK" "$SHOTS_OUT"
failed=0

node "$here/refuse.mjs" $((port + 9)) "$SHOTS_OUT/outside-server.txt" &
proxy=$!

# Pictures of one language, colour scheme and width.
look() {
  local out="$SHOTS_OUT/$side/$1-$3-$2"
  echo "== $side $1 $2 $3, $(date +%T)"
  node "$here/shots.mjs" "$out" "$1" "$2" "$3" 2>&1 | tee "$SHOTS_OUT/$side/$1-$3-$2.log"
  [ "${PIPESTATUS[0]}" = 0 ] || { echo "ROUND FAILED"; failed=1; }
}

seed() {
  node "$here/stage1.mjs" "$main" > "$SHOTS_OUT/seed.log" 2>&1 || { tail -30 "$SHOTS_OUT/seed.log"; return 1; }
  tail -1 "$SHOTS_OUT/seed.log"
  rm -rf "$SHOTS_WORK/home.seed"
  cp -a "$SHOTS_WORK/home" "$SHOTS_WORK/home.seed"
}

if seed; then
  : > "$SHOTS_OUT/outside-server.txt"
  for side in ${SIDES:-before after}; do
    tree=$main
    [ "$side" = after ] && tree=$head
    mkdir -p "$SHOTS_OUT/$side"
    rm -rf "$SHOTS_WORK/home" "$SHOTS_WORK/server.log" "$SHOTS_WORK/server.pid"
    cp -a "$SHOTS_WORK/home.seed" "$SHOTS_WORK/home"
    echo "== $side starts, $(date +%T)"
    if node "$here/stage2.mjs" "$tree" 2>&1 | tee "$SHOTS_OUT/$side/states.log"; [ -s "$SHOTS_WORK/server.pid" ]; then
      case $group in
        en-wide) look en light wide; look en dark wide ;;
        en-phone) look en light phone; look en dark phone ;;
        de) look de light wide; look de dark phone ;;
        ja) look ja dark wide; look ja light phone ;;
        live)
          node "$here/live.mjs" "$SHOTS_OUT/$side/live" 2>&1 | tee "$SHOTS_OUT/$side/live.log"
          node "$here/scan.mjs" "$SHOTS_OUT/$side/live" 2>&1 | tee "$SHOTS_OUT/$side/scan.txt" || failed=1
          ;;
      esac
    else
      failed=1
    fi
    node "$here/stop.mjs"
    cp "$SHOTS_WORK/server.log" "$SHOTS_OUT/$side/server.log" 2>/dev/null
    # Which outside hosts this side asked for.
    sort "$SHOTS_OUT/outside-server.txt" | uniq -c > "$SHOTS_OUT/$side/outside-server.txt"
    : > "$SHOTS_OUT/outside-server.txt"
  done
else
  failed=1
fi
kill "$proxy"
exit $failed

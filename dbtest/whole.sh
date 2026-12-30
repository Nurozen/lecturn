# whole.sh <main|v52|nightly> <items> <bytes> <threads with events> <deleted threads> : one start version from beginning to end
set -u
START=$1; BIG=big$1; RUN="$NODE"
step() { echo; echo "### $* ($(date +%H:%M:%S), free $(df -k "$WORK" | tail -1 | awk '{printf "%.1f GiB", $4/1048576}'))"; }
step "live data by the server of $START"
$RUN "$D/seed-live.mjs" "$START" "$BIG" > "$WORK/out/$BIG-seed.txt" 2>&1 || { tail -30 "$WORK/out/$BIG-seed.txt"; exit 1; }
step "bulk data"
$RUN "$D/seed-sql.mjs" "$BIG" "$2" "$3" "$4" "$5" || exit 1
step "copies for the kill tests"
sh "$D/fresh.sh" "$BIG" "$BIG-k"
sh "$D/fresh.sh" "$BIG" "$BIG-r"
step "upgrade without interruption, then opened again"
$RUN "$D/upgrade.mjs" "$BIG"
grep -E "Running database migrations|migrations" "$WORK/out/$BIG-open1.log" | sed -n '1,3p'
step "killed inside every migration"
POINTS=${POINTS:-a,m,b,c} QUICK=${QUICK:-1} $RUN "$D/kills.mjs" "$BIG-k" "$BIG"
rm -rf "$WORK/homes/$BIG-k"
step "killed from outside at changing moments"
$RUN "$D/randomkills.mjs" "$BIG-r" "$BIG" "${LONGEST:-20000}"
rm -rf "$WORK/homes/$BIG-r"
for OLD in ${OLDER_BIG:-}; do step "$OLD on the result, a plain start included"; $RUN "$D/older.mjs" "$BIG" "$OLD"; rm -rf "$WORK/homes/$BIG-o"; done
step "the head's server on the result"
$RUN "$D/read.mjs" head "$BIG" big act
step "its cleanup with default settings"
$RUN "$D/watch.mjs" "$BIG" cleanup "${WATCH:-300}"
step "its cleanup with both erase settings"
rm -f "$WORK/homes/$BIG/lecturn/userdata/compacted-at-v2"
$RUN "$D/watch.mjs" "$BIG" erase "${WATCH:-300}" LECTURN_ERASE_OLD_DELETED_THREADS=1 LECTURN_ERASE_NEW_DELETED_THREADS=1
step "its cleanup with covered events pruned (first the mark, then a day later)"
rm -f "$WORK/homes/$BIG/lecturn/userdata/compacted-at-v2"
$RUN "$D/watch.mjs" "$BIG" prune1 "${WATCH:-300}" LECTURN_PRUNE_COVERED_EVENTS=1
rm -f "$WORK/homes/$BIG/lecturn/userdata/compacted-at-v2"
$RUN "$D/age.mjs" "$BIG"
$RUN "$D/watch.mjs" "$BIG" prune2 "${WATCH:-300}" LECTURN_PRUNE_COVERED_EVENTS=1
step "threads after all of it"
$RUN "$D/read.mjs" head "$BIG" end
$RUN "$D/diff.mjs" "$BIG" big end
rm -rf "$WORK/homes/$BIG"
step "end"

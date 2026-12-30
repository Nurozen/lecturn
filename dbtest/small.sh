# small.sh <main|v52|nightly> : everything that needs no size, on a home of 2,000 items
set -u
S=$1; RUN="$NODE"
case $S in main) LAST=110 ;; *) LAST=99 ;; esac
step() { echo; echo "### $* ($(date +%H:%M:%S))"; }
step "live data by the server of $S"
$RUN "$D/seed-live.mjs" "$S" "$S" > "$WORK/out/$S-seed.txt" 2>&1 || { tail -30 "$WORK/out/$S-seed.txt"; exit 1; }
$RUN "$D/seed-sql.mjs" "$S" 2000 4096 || exit 1
sh "$D/fresh.sh" "$S" "ref$S"; sh "$D/fresh.sh" "$S" "k$S"; sh "$D/fresh.sh" "$S" "r$S"
step "upgrade"; $RUN "$D/upgrade.mjs" "ref$S"
step "killed inside every migration"; $RUN "$D/kills.mjs" "k$S" "ref$S"
step "a database that already has upstream's tables"
sh "$D/fresh.sh" "ref$S" "up$S"; $RUN "$D/forget.mjs" "up$S" "$LAST"; $RUN "$D/upgrade.mjs" "up$S"
step "answers before and after"
$RUN "$D/read.mjs" "$S" "r$S" before > "$WORK/out/r$S-before.txt" 2>&1; $RUN "$D/read.mjs" head "r$S" after act; $RUN "$D/diff.mjs" "r$S" before after
step "erase settings"; $RUN "$D/erase.mjs" "r$S"
step "covered events"; $RUN "$D/prune.mjs" "ref$S"
for OLD in ${OLDER:-v52 main}; do step "$OLD on the result"; $RUN "$D/older.mjs" "ref$S" "$OLD"; rm -rf "$WORK/homes/ref$S-o"; done
rm -rf "$WORK/homes/ref$S" "$WORK/homes/k$S" "$WORK/homes/up$S" "$WORK/homes/r$S"
step "end"

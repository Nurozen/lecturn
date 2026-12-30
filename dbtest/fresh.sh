# fresh.sh <from home> <to home> : a copy that shares blocks where the disk can (macOS), a full one elsewhere
set -e
rm -rf "$WORK/homes/$2"
if [ "$(uname)" = Darwin ]; then cp -c -R "$WORK/homes/$1" "$WORK/homes/$2"; else cp -R --reflink=auto "$WORK/homes/$1" "$WORK/homes/$2"; fi
if [ -f "$WORK/out/$1-ids.json" ]; then cp "$WORK/out/$1-ids.json" "$WORK/out/$2-ids.json"; fi
if [ -f "$WORK/out/$1-words.json" ]; then cp "$WORK/out/$1-words.json" "$WORK/out/$2-words.json"; fi

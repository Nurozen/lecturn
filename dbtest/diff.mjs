// diff.mjs <home> <label a> <label b>: what the API answered differently between two readings of one home.
import { load, say } from "./lib.mjs";
const [name, a, b] = process.argv.slice(2);
const before = load(`${name}-read-${a}.json`), after = load(`${name}-read-${b}.json`);
let same = 0;
for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
  if (JSON.stringify(before[key]) === JSON.stringify(after[key])) { same++; continue; }
  say(" differs", key, "\n    before", JSON.stringify(before[key])?.slice(0, 900), "\n    after ", JSON.stringify(after[key])?.slice(0, 900));
}
say(name, a, "->", b, same, "answers the same");

// Which made-up words a database still holds, by table, column and the kind of thread they belong to.
import { load, open, tablesOf } from "./lib.mjs";
export const wordsIn = (path) => {
  const db = open(path), found = new Map();
  try {
    for (const table of tablesOf(db)) for (const { name: column } of db.prepare("SELECT name FROM pragma_table_info(?)").all(table)) {
      for (const row of db.prepare(`SELECT CAST("${column}" AS TEXT) AS text FROM "${table}" WHERE typeof("${column}") IN ('text', 'blob') AND "${column}" LIKE '%zq%z%'`).iterate()) {
        for (const match of row.text.matchAll(/zq[A-Za-z0-9]+?z/g)) { const places = found.get(match[0]) ?? new Set(); places.add(`${table}.${column}`); found.set(match[0], places); }
      }
    }
  } finally { db.close(); }
  return found;
};
/** Table.column -> number of words still there, for each kind of thread. */
export const byThread = (name, found) => {
  const owner = new Map(load(`${name}-words.json`).map((entry) => [entry.word, entry.thread]));
  const result = {};
  for (const [word, places] of found) {
    const thread = owner.get(word) ?? word.replace(/^zq(title|text)/, "").replace(/z$/, "");
    for (const place of places) { result[thread] ??= {}; result[thread][place] = (result[thread][place] ?? 0) + 1; }
  }
  return result;
};

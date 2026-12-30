// What an installed app carries: scan.mjs <resources> [resources of the older version]
import { existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const [now, old] = process.argv.slice(2);
const headerOf = (file) => {
  const fd = openSync(file, "r"); const size = Buffer.alloc(16); readSync(fd, size, 0, 16, 0);
  const json = Buffer.alloc(size.readUInt32LE(12)); readSync(fd, json, 0, json.length, 16);
  return JSON.parse(json.toString("utf8"));
};
// Whole keys: the code itself has the bare words pk_live_ and pk_test_ where it checks a key.
// The privacy page names the relay in a sentence, "... and relay.cloudgatherer.net"; that is no setting.
const keys = { "relay.cloudgatherer.net": /(?<!and )relay\.cloudgatherer\.net/g, "Clerk keys": /pk_(?:live|test)_[A-Za-z0-9+/=$]{16,}/g, "PostHog keys": /phc_[A-Za-z0-9]{20,}/g };
const markers = ["relay.lecturn.cloudgatherer.net", "clerk.lecturn.cloudgatherer.net", "t3.codes", "ingest.t3"];
const inside = (resources) => {
  const packages = new Map(); const folders = new Map(); const programs = []; const marks = {};
  for (const archive of ["app.asar", "server.asar"]) {
    const file = join(resources, archive);
    if (!existsSync(file)) continue;
    const root = headerOf(file);
    const sizeOf = (node) => node.files ? Object.values(node.files).reduce((sum, child) => sum + sizeOf(child), 0) : (node.size ?? 0);
    const walk = (node, path) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const next = `${path}/${name}`;
        if (/\/apps\/server\/dist\/[^/]+\.mjs$/.test(next) && (/(launcher|worker|bin)\.mjs$/.test(next) || !/-[\w-]{8}\.mjs$/.test(next))) programs.push(`${archive}${next}`);
        if (path.endsWith("/node_modules") && child.files) {
          if (name.startsWith("@")) { for (const [part, sub] of Object.entries(child.files)) packages.set(`${name}/${part}`, (packages.get(`${name}/${part}`) ?? 0) + sizeOf(sub)); }
          else if (name !== ".pnpm") packages.set(name, (packages.get(name) ?? 0) + sizeOf(child));
        }
        if (child.files) walk(child, next);
        else if (!next.includes("/node_modules/")) {
          const group = `${archive}${next.split("/").slice(0, 7).slice(0, -1).join("/")}/*${/\.[a-z0-9]+$/i.exec(name)?.[0] ?? ""}`;
          folders.set(group, (folders.get(group) ?? 0) + (child.size ?? 0));
        }
      }
    };
    walk(root, "");
    const bytes = readFileSync(file);
    const text = bytes.toString("latin1");
    for (const [name, pattern] of Object.entries(keys)) marks[name] = (marks[name] ?? 0) + (text.match(pattern)?.length ?? 0);
    for (const marker of markers) { let n = 0; for (let i = bytes.indexOf(marker); i >= 0; i = bytes.indexOf(marker, i + 1)) n++; marks[marker] = (marks[marker] ?? 0) + n; }
  }
  return { packages, folders, programs, marks };
};
const mb = (bytes) => (bytes / 1e6).toFixed(1);
const a = inside(now);
const b = old ? inside(old) : undefined;
console.log("server programs:", a.programs.join(", "));
console.log("addresses and keys inside:", JSON.stringify(a.marks));
if (b) console.log("the same in the older version:", JSON.stringify(b.marks));
for (const file of ["app-update.yml"]) console.log(file, existsSync(join(now, file)) ? JSON.stringify(readFileSync(join(now, file), "utf8")) : "is not there");
if (b) {
  const all = [...new Set([...a.folders.keys(), ...b.folders.keys()])].map((name) => ({ name, now: a.folders.get(name) ?? 0, was: b.folders.get(name) ?? 0 })).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was));
  console.log("files outside the packages that changed most (MB, 0.0.52 -> now):");
  for (const row of all.slice(0, 15)) console.log(`  ${row.name} ${mb(row.was)} -> ${mb(row.now)}`);
  const names = new Set([...a.packages.keys(), ...b.packages.keys()]);
  const list = [...names].map((name) => ({ name, now: a.packages.get(name) ?? 0, was: b.packages.get(name) ?? 0 })).filter((row) => Math.abs(row.now - row.was) > 100_000 || !row.now || !row.was).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was));
  console.log("packages that differ by more than 0.1 MB, or came or went (MB, 0.0.52 -> now):");
  for (const row of list.slice(0, 60)) console.log(`  ${row.name} ${row.was ? mb(row.was) : "-"} -> ${row.now ? mb(row.now) : "-"}`);
}
const sizes = (resources) => Object.fromEntries(readdirSync(resources).map((entry) => {
  const total = (path) => { const stat = statSync(path); return stat.isDirectory() ? readdirSync(path).reduce((sum, child) => sum + total(join(path, child)), 0) : stat.size; };
  return [entry, total(join(resources, entry))];
}));
const s = sizes(now), t = old ? sizes(old) : {};
console.log("resources in MB (0.0.52 -> now):");
for (const entry of new Set([...Object.keys(s), ...Object.keys(t)])) if ((s[entry] ?? 0) + (t[entry] ?? 0) > 200_000) console.log(`  ${entry} ${mb(t[entry] ?? 0)} -> ${mb(s[entry] ?? 0)}`);
const live = Object.entries(a.marks).filter(([marker, n]) => n > 0 && marker !== "t3.codes");
if (live.length > 0) { console.log(`::error::the test build carries ${JSON.stringify(live)}`); process.exit(1); }

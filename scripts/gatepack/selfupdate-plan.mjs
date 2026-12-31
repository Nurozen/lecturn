// Checked before a Mac is asked for: are both versions public, and will the app find the new one?
// Reads the public feed the way the app does, without a token. Writes the matrix of the Mac jobs.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const { OLD = "", NEW = "newest", ARCH = "arm64", GITHUB_REPOSITORY: repository, GITHUB_OUTPUT } = process.env;
const NIGHTLY = /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;
const problems = [];
const release = (version) => {
  const answer = execFileSync("gh", ["release", "view", `v${version}`, "-R", repository, "--json", "isDraft,isPrerelease,publishedAt,targetCommitish,assets"], { encoding: "utf8" });
  return JSON.parse(answer);
};
const order = (version) => version.split(/[.-]/).filter((part) => /^\d+$/.test(part)).map(Number);
const later = (a, b) => { const [x, y] = [order(a), order(b)]; for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

const feed = await (await fetch(`https://github.com/${repository}/releases.atom`)).text();
const listed = [...feed.matchAll(/\/releases\/tag\/v([^"<]+)"/g)].map((match) => match[1]).filter((version) => NIGHTLY.test(version));
const newest = listed.reduce((best, version) => (best === undefined || later(version, best) ? version : best), undefined);
console.log(`nightlies in the public feed: ${listed.join(", ")}`);
// Newer apps also read a pointer file and take the newer of the two. There was none on 2026-12-31.
const pointerAnswer = await fetch(`https://github.com/${repository}/releases/download/update-feed/nightly.json`);
const pointer = pointerAnswer.ok ? String((await pointerAnswer.json()).tag_name).replace(/^v/, "") : undefined;
console.log(`pointer file: ${pointer ?? `none (${pointerAnswer.status})`}`);
if (pointer && NIGHTLY.test(pointer)) listed.push(pointer);
if (!newest) throw new Error("no nightly in the public feed");
const target = NEW === "newest" ? newest : NEW;
if (!NIGHTLY.test(target)) throw new Error(`not a nightly: ${target}`);
if (target !== newest) problems.push(`the app takes the newest nightly, ${newest}, not ${target}`);

const arches = ARCH === "both" ? ["arm64", "x64"] : [ARCH];
const next = release(target);
console.log(`new ${target}: published ${next.publishedAt}, built from ${next.targetCommitish}`);
if (next.isDraft || !next.isPrerelease) problems.push(`${target} is a draft or not a nightly release`);
const answer = await fetch(`https://github.com/${repository}/releases/download/v${target}/nightly-mac.yml`);
const manifest = answer.ok ? await answer.text() : "";
if (!answer.ok) problems.push(`nightly-mac.yml of ${target}: ${answer.status}`);
console.log(manifest);
if (!manifest.includes(target)) problems.push("nightly-mac.yml names another version");
for (const arch of arches) {
  const file = `Lecturn-${target}-${arch}.zip`;
  const size = next.assets.find((asset) => asset.name === file)?.size;
  if (!size || !manifest.includes(file) || !manifest.includes(`size: ${size}`)) problems.push(`${file} is missing in the release or in nightly-mac.yml`);
}

const olds = OLD.split(",").map((version) => version.trim()).filter(Boolean);
if (olds.length === 0) problems.push("no old version given");
for (const old of olds) {
  if (!NIGHTLY.test(old)) { problems.push(`not a nightly: ${old}`); continue; }
  if (!later(target, old)) problems.push(`${target} is not newer than ${old}`);
  const { assets, isDraft } = release(old);
  for (const arch of arches) if (isDraft || !assets.some((asset) => asset.name === `Lecturn-${old}-${arch}.dmg`)) problems.push(`Lecturn-${old}-${arch}.dmg is not public`);
}
for (const problem of problems) console.log(`::error::${problem}`);
if (problems.length > 0) process.exit(1);
const matrix = olds.flatMap((old) => arches.map((arch) => ({ old, arch, runner: arch === "arm64" ? "macos-26" : "macos-26-intel" })));
console.log("Mac jobs:", JSON.stringify(matrix, null, 1));
if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `new=${target}\nmatrix=${JSON.stringify(matrix)}\n`);

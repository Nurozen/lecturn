const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

const directory = join(__dirname, "../workflows");
const read = (file) => fs.readFileSync(join(directory, file), "utf8");
const files = fs.readdirSync(directory).filter((file) => file.endsWith(".yml"));
const SECRET = /secrets\.(?!GITHUB_TOKEN\b)\w+/;
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

// Workflows whose top-level `permissions` may include a write scope, with the reason.
const WORKFLOW_WRITES = {
  "deploy-relay.yml": ["statuses"], // Its only job reports the deploy as a commit status.
  "issue-labels.yml": ["issues"], // Its only job creates and updates the managed labels.
  "pr-vouch.yml": ["issues", "pull-requests"], // Its `label` job manages labels on pull requests.
  "thread-transfer-report.yml": ["pull-requests"], // Its only job comments on pull requests.
  "upstream-mirror-sync.yml": ["contents"], // Its only job pushes the mirror branch.
};

// The repository formats workflows with two-space indents, so no YAML parser is needed.
function jobsOf(text) {
  return text
    .slice(text.indexOf("\njobs:\n"))
    .split(/\n(?=  [\w-]+:\n)/)
    .slice(1)
    .map((job) => {
      const [settings, ...rest] = job.split(/\n    steps:\n/);
      const steps = `\n${rest.join("\n")}`.split(/\n(?=      - )/).slice(1);
      return { name: job.match(/^  ([\w-]+):/)[1], settings, steps };
    });
}
const job = (file, name) => jobsOf(read(file)).find((entry) => entry.name === name);
const step = (steps, name) => steps.find((entry) => entry.includes(`name: ${name}\n`));

for (const file of files) {
  test(`${file}: secrets go to steps, not to the workflow or a whole job`, () => {
    const text = read(file);
    assert.doesNotMatch(text.slice(0, text.indexOf("\njobs:\n")), SECRET);
    for (const { name, settings } of jobsOf(text)) assert.doesNotMatch(settings, SECRET, name);
  });

  test(`${file}: a whole workflow gets no write permission unless listed`, () => {
    const text = read(file);
    const [, inline, block] = text.match(/^permissions:(.*)\n((?:  .*\n)*)/m) ?? [];
    if (inline === undefined) {
      // Without either block, the repository's default permissions apply.
      for (const { name, settings } of jobsOf(text)) {
        assert.match(settings, /\n    permissions:/, name);
      }
      return;
    }
    assert.match(inline.trim(), /^(?:\{\}|read-all)?$/);
    const writes = Array.from(block.matchAll(/^  ([\w-]+): write\b/gm), (match) => match[1]);
    assert.deepEqual(writes.sort(), WORKFLOW_WRITES[file] ?? []);
  });

  test(`${file}: actions, Expo tools and the Vercel CLI have fixed versions`, () => {
    for (const [, ref] of read(file).matchAll(/^\s+(?:- )?uses: (\S+)/gm)) {
      if (!ref.startsWith("./")) assert.match(ref, /@[0-9a-f]{40}$/);
    }
    for (const [, version] of read(file).matchAll(/^\s+(?:eas|expo)-version: (\S+)/gm)) {
      assert.match(version, EXACT_VERSION);
    }
    for (const [, version] of read(file).matchAll(/\b(?:dlx|npx)(?: --?\w+)* vercel(?:@(\S+))?/g)) {
      assert.match(version ?? "", EXACT_VERSION);
    }
  });
}

test("web-preview.yml: only the Vercel steps get the deployment variables", () => {
  const steps = jobsOf(read("web-preview.yml")).flatMap((entry) => entry.steps);
  assert.deepEqual(
    steps.filter((entry) => SECRET.test(entry)).map((entry) => entry.match(/name: (.*)/)[1]),
    ["Deploy preview", "Assign the PR preview domain"],
  );
});

test("web-preview.yml: the deploy job takes its tools and scripts from main", () => {
  const { settings, steps } = job("web-preview.yml", "deploy");
  assert.match(settings, /\n    needs: config\n/);
  // A new step here must not run files of `source/`: check that before you extend the list.
  assert.deepEqual(
    steps.map((entry) => entry.match(/^ {6}(?:- |  )name: (.*)$/m)?.[1]),
    [
      "Checkout main",
      "Checkout the pull request",
      "Setup Vite+",
      "Write the compiled web config",
      "Deploy preview",
      "Assign the PR preview domain",
      "Comment deployment URL",
    ],
  );
  assert.match(
    step(steps, "Checkout main"),
    /ref: \$\{\{ github\.event\.repository\.default_branch \}\}\n          path: main\n/,
  );
  assert.match(step(steps, "Checkout the pull request"), /\n          path: source\n/);
  assert.match(
    step(steps, "Setup Vite+"),
    /working-directory: main\n[^]*cache: false\n          run-install: false\n/,
  );
  assert.match(step(steps, "Deploy preview"), /\n        working-directory: main\n/);
  assert.match(
    step(steps, "Assign the PR preview domain"),
    /\n        run: node main\/scripts\/assign-web-preview\.ts\n/,
  );
});

test("web-preview.yml: the uploaded source has one compiled config and no config script", () => {
  const { steps } = job("web-preview.yml", "deploy");
  const script = step(steps, "Write the compiled web config")
    .split("        run: |\n")[1]
    .replace(/^          /gm, "");
  const root = fs.mkdtempSync(join(tmpdir(), "lecturn-web-config-"));
  const run = (config) =>
    spawnSync("bash", ["-c", script], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, WEB_CONFIG: config },
    });
  try {
    for (const folder of ["source", "source/apps/web"]) {
      fs.mkdirSync(join(root, folder, ".vercel"), { recursive: true });
      for (const name of ["vercel.ts", "vercel.mjs", "vercel.json", "now.json", "index.html"]) {
        fs.writeFileSync(join(root, folder, name), "old");
      }
    }
    const result = run('{"buildCommand":"build"}');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readdirSync(join(root, "source")).sort(), ["apps", "index.html"]);
    assert.deepEqual(fs.readdirSync(join(root, "source/apps/web")).sort(), [
      "index.html",
      "vercel.json",
    ]);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(join(root, "source/apps/web/vercel.json"), "utf8")),
      { buildCommand: "build" },
    );
    assert.notEqual(run("").status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("label-started previews with secrets run for branches of this repository", () => {
  const condition = "github.event.pull_request.head.repo.full_name == github.repository &&";
  assert.ok(job("web-preview.yml", "config").settings.includes(condition));
  assert.ok(job("mobile-eas-preview.yml", "preview").settings.includes(condition));
});

for (const [file, name] of [
  ["mobile-eas-preview.yml", "preview"],
  ["mobile-eas-production.yml", "production"],
]) {
  test(`${file}: each step that calls EAS gets EXPO_TOKEN itself`, () => {
    const { steps } = job(file, name);
    assert.doesNotMatch(step(steps, "Setup EAS"), SECRET);
    for (const entry of steps) {
      if (!/\beas (?:build|update|env|fingerprint)|continuous-deploy-fingerprint@/.test(entry)) {
        continue;
      }
      assert.match(entry, /\n          EXPO_TOKEN: \$\{\{ secrets\.EXPO_TOKEN \}\}\n/);
    }
  });
}

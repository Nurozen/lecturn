import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const mobileRoot = NodePath.resolve(import.meta.dirname, "../..");
const modulesRoot = NodePath.join(mobileRoot, "modules");
const read = (path: string) => NodeFS.readFileSync(path, "utf8");
const filesUnder = (directory: string) =>
  NodeFS.readdirSync(directory, { recursive: true, encoding: "utf8" }).map((path) =>
    NodePath.join(directory, path),
  );

describe("native modules", () => {
  it("names every module after Lecturn, so Expo finds and links it", () => {
    const names = NodeFS.readdirSync(modulesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !name.startsWith("lecturn-"))).toEqual([]);
  });

  // An event a view sends but its module does not declare never reaches JavaScript.
  it.each([
    ["ios", ".swift", /(?:let|var) (on[A-Z]\w*) = EventDispatcher\(\)/g],
    ["android", ".kt", /val (on[A-Z]\w*) by EventDispatcher/g],
  ])("declares every view event on %s", (platform, extension, dispatcher) => {
    const events = NodeFS.readdirSync(modulesRoot).flatMap((name) => {
      const directory = NodePath.join(modulesRoot, name, platform);
      if (!NodeFS.existsSync(directory)) return [];
      const sources = filesUnder(directory).filter((path) => path.endsWith(extension));
      const declarations = sources
        .filter((path) => path.endsWith(`Module${extension}`))
        .map(read)
        .join("\n");
      return sources.flatMap((path) =>
        [...read(path).matchAll(dispatcher)].map((match) => ({
          event: `${name}: ${match[1]}`,
          declared: declarations.includes(`"${match[1]}"`),
        })),
      );
    });
    expect(events.map(({ event }) => event)).toContain("lecturn-review-diff: onPressNotice");
    expect(events.filter(({ declared }) => !declared)).toEqual([]);
  });

  it("defines every Lecturn module the app asks for by name", () => {
    const sources = (root: string, extensions: ReadonlyArray<string>) =>
      filesUnder(root)
        .filter((path) => extensions.includes(NodePath.extname(path)) && !path.includes(".test."))
        .map(read)
        .join("\n");
    const asked = sources(NodePath.join(mobileRoot, "src"), [".ts", ".tsx"]).matchAll(
      /requireNative(?:Module|View)\b[^"]*?\(\s*"(Lecturn\w+)"/g,
    );
    const names = new Set([...asked].map((match) => match[1]!));
    expect(names).toContain("LecturnPreviewTunnel");
    const native = sources(modulesRoot, [".swift", ".kt"]);
    expect([...names].filter((name) => !native.includes(`Name("${name}")`))).toEqual([]);
  });

  it("ships every drawable the Android widget names", () => {
    const resources = filesUnder(
      NodePath.join(modulesRoot, "lecturn-widget-expiry/android/src/main/res"),
    ).filter((path) => NodePath.basename(NodePath.dirname(path)).startsWith("drawable"));
    const shipped = resources.map((path) => NodePath.basename(path, NodePath.extname(path)));
    const named = [
      ...read(NodePath.join(mobileRoot, "src/widgets/SubscriptionUsage.android.tsx")).matchAll(
        /uri: "(\w+)"/g,
      ),
      ...resources
        .filter((path) => path.endsWith(".xml"))
        .flatMap((path) => [...read(path).matchAll(/@drawable\/(\w+)/g)]),
    ].map((match) => match[1]!);
    expect(named.length).toBeGreaterThan(1);
    expect(named.filter((name) => !shipped.includes(name))).toEqual([]);
  });
});

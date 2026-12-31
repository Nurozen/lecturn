// @effect-diagnostics nodeBuiltinImport:off
/**
 * Every field a connected app, its embed or a guest can be sent, put through the server's filters,
 * and every input an app or embed may send. A new one fails here until somebody decides on it;
 * `HOW_TO_DECIDE` says how.
 */
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import {
  GuestStreamEvent,
  OrchestrationV2Command,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadTranscript,
  OrchestrationV2TurnItem,
  ProjectSnapshot,
  WsRpcGroup,
} from "@lecturn/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as AST from "effect/SchemaAST";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

import * as GuestView from "../guest/guestView.ts";
import { outsideMessage, outsideTurnItem } from "../orchestration-v2/outsideView.ts";
import { APP_RPC_RULES, EMBED_COMMAND_TYPES } from "./appAuthorization.ts";
import * as Filter from "./appStreamFilter.ts";
import { formatEmbedSubject, parseAppSubject } from "./subjects.ts";

const fixture = (name: string) =>
  NodeURL.fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
const OWN_PROJECT = "project-1";
const structNames = new Map<AST.AST, string>();

const tagOf = (ast: AST.AST): string | undefined =>
  ast._tag === "Declaration" && ast.typeParameters.length === 1
    ? tagOf(ast.typeParameters[0]!)
    : ast._tag === "Objects"
      ? ast.propertySignatures
          .filter(({ name }) => ["type", "kind", "_tag"].includes(String(name)))
          .map(({ type }) =>
            type._tag === "Literal" ? `{${String(type.literal).replaceAll(".", "/")}}` : "",
          )[0]
      : "";

const ADDRESS_FIELD =
  /(?:url|uri|href|link|remote|origin|host|hostname|endpoint|address)s?(?:\[\])?$/i;

/** An address with a user part and a query, and three that no parser reads as one. */
const addresses = (marker: string) => [
  `https://user@host/${marker}?query`,
  `https://us/er@host/${marker}`,
  `https:/user@host/${marker}`,
  `user@host/${marker}`,
];

const textAt = (path: string) =>
  ADDRESS_FIELD.test(path) ? addresses(`<<${path}>>`) : [`<<${path}>>`];

/** Numbers and switches cannot name their field, so each gets a number of its own. */
const FIRST_NUMBER = 1_000_000_000;
const numberedPaths: Array<string> = [];
const numberAt = (path: string) => FIRST_NUMBER + numberedPaths.push(path) - 1;
/** The fixed words of the schemas; a filter's own wording is not among them. */
const words = new Set<unknown>();

/** One value per variant of a schema; a text reads `<<struct.field>>`. */
const fill = (ast: AST.AST, path: string, seen: ReadonlyArray<AST.AST> = []): Array<any> => {
  switch (ast._tag) {
    case "String":
    case "TemplateLiteral":
    case "Any":
    case "ObjectKeyword":
      // A sign-in label is shown for the drivers whose label is a plan.
      return path.endsWith("providers[].driver") ? [...textAt(path), "codex"] : textAt(path);
    case "Unknown": {
      // A provider's config is open, and the filter names the keys it keeps.
      if (!path.endsWith("providerInstances.*.config")) return textAt(path);
      const keys = ["other", ...Filter.SHOWN_PROVIDER_CONFIG];
      return Array.from({ length: 4 }, (_, index) =>
        Object.fromEntries(
          keys.map((key) => {
            const values = textAt(`${path}.${key}`);
            return [key, values[index % values.length]];
          }),
        ),
      );
    }
    case "Number":
    case "Boolean":
      return [numberAt(path)];
    case "Literal":
      if (typeof ast.literal !== "string") return [numberAt(path)];
      if (ast.literal !== "") words.add(ast.literal);
      return [ast.literal];
    case "Suspend": {
      const inner = ast.thunk();
      return seen.includes(inner) ? [] : fill(inner, path, [...seen, inner]);
    }
    case "Union":
      return ast.types.flatMap((type) => fill(type, `${path}${tagOf(type) ?? ""}`, seen));
    case "Arrays":
      return [[...ast.elements, ...ast.rest].flatMap((type) => fill(type, `${path}[]`, seen))];
    case "Declaration":
      return ast.typeParameters.length === 0
        ? textAt(path)
        : ast.typeParameters.flatMap((type) => fill(type, path, seen));
    case "Objects": {
      // A struct is named after the place it is first met in, so its uses share one entry.
      const name = structNames.get(ast) ?? path.split(".").slice(-2).join(".");
      structNames.set(ast, name);
      const fields = ast.propertySignatures.map(({ name: field, type }) => {
        const values = fill(type, `${name}.${String(field)}`, seen).filter(
          (value) => value != null,
        );
        return [field, values.length > 0 ? values : [null]] as const;
      });
      // An entry of another project, and one of the embed's own.
      const keyed = ast.indexSignatures.flatMap(({ type }) => {
        const values = fill(type, `${name}.*`, seen);
        return values.length > 0 ? [`<<${name}.*>>`, OWN_PROJECT].map((key) => [key, values]) : [];
      }) as Array<readonly [string, Array<any>]>;
      const entries = [...keyed, ...fields];
      const count = Math.max(1, ...entries.map(([, values]) => values.length));
      return Array.from({ length: count }, (_, index) =>
        Object.fromEntries(entries.map(([key, values]) => [key, values[index % values.length]])),
      );
    }
    case "Null":
    case "Undefined":
    case "Void":
    case "Never":
      return [];
    default:
      return textAt(path);
  }
};
const filled = (schema: Schema.Top, path: string) =>
  fill(AST.toType(schema.ast), path.replaceAll(".", "/"));

const splitPath = (path: string) => {
  const dot = path.lastIndexOf(".");
  return [path.slice(0, dot), path.slice(dot + 1)] as const;
};

/** Paths as `struct: fields`. */
const byStruct = (paths: Iterable<string>) => {
  const groups = Object.groupBy([...new Set(paths)].toSorted(), (path) => splitPath(path)[0]);
  return Object.fromEntries(
    Object.entries(groups).map(([struct, own]) => [
      struct,
      own!.map((path) => splitPath(path)[1]).join(" "),
    ]),
  );
};

/** The fields a value was filled for; a fixed word names none. */
const pathsIn = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value.flatMap(pathsIn)
    : typeof value === "string"
      ? [...value.matchAll(/<<(.*?)>>/g)].map(([, path]) => path!)
      : typeof value === "number" && value >= FIRST_NUMBER
        ? [numberedPaths[value - FIRST_NUMBER]!]
        : [];

/**
 * What is left of the filled values. A fixed word belongs to the struct its neighbors name; a
 * struct of fixed words alone is named after its own field, wherever it is used.
 */
const shownFields = (answers: ReadonlyArray<readonly [name: string, value: unknown]>) => {
  const paths = new Set<string>();
  /** Whether anything of the value is left. */
  const visit = (value: unknown, path: string): boolean => {
    if (Array.isArray(value)) {
      return value.map((entry) => visit(entry, `${path}[]`)).includes(true);
    }
    if (value === null || typeof value !== "object") {
      const found = pathsIn(value);
      for (const field of words.has(value) ? [path] : found) paths.add(field);
      return found.length > 0 || words.has(value);
    }
    const entries = Object.entries(value);
    const named = entries.flatMap(([key, entry]) =>
      key.startsWith("<<")
        ? pathsIn(key)
        : pathsIn(entry).filter((found) => splitPath(found.replaceAll("[]", ""))[1] === key),
    )[0];
    const kind = entries.find(([key]) => ["type", "kind", "_tag"].includes(key))?.[1];
    const tag = words.has(kind) ? `{${String(kind).replaceAll(".", "/")}}` : "";
    const struct = named === undefined ? `${splitPath(path)[1]}${tag}` : splitPath(named)[0];
    const left = entries.filter(([key, entry]) => {
      for (const field of pathsIn(key)) paths.add(field);
      const field = `${struct}.${key.startsWith("<<") || key === OWN_PROJECT ? "*" : key}`;
      if (!visit(entry, field)) return false;
      // Its own fields can be listed under another place that uses the same struct.
      if (typeof entry === "object") paths.add(Array.isArray(entry) ? `${field}[]` : field);
      return true;
    });
    return left.length > 0;
  };
  for (const [name, value] of answers) visit(value, name.replaceAll(".", "/"));
  return byStruct(paths);
};

const declares = process.env.DECLARE_OUTSIDE_FIELDS !== undefined;
type Sections = Readonly<Record<string, Readonly<Record<string, string>>>>;
/** The fields of `sections` that `known` does not have, as `section struct.field`. */
const fieldsMissingFrom = (known: Sections, sections: Sections) =>
  Object.entries(sections).flatMap(([section, structs]) =>
    Object.entries(structs).flatMap(([struct, fields]) => {
      const listed = new Set(known[section]?.[struct]?.split(" "));
      return fields
        .split(" ")
        .filter((field) => !listed.has(field))
        .map((field) => `${section} ${struct}.${field}`);
    }),
  );

const HOW_TO_DECIDE = `Outside readers are sent the \`app\` and \`guest\` fields already, apps and embeds may send the
\`accepted\` ones, and \`refused\` calls are refused. Withhold a field in outsideFields.ts,
outsideView.ts or appStreamFilter.ts; refuse an input in appAuthorization.ts. Then declare the rest:
  DECLARE_OUTSIDE_FIELDS=1 vp test run src/apps/outsideFields.test.ts
and check every line that changed in fixtures/outsideFields.json.`;

/**
 * `outsideReasons.json` is written by hand. A folder without a reason there counts as another
 * project's, and an address without one is not checked to be plain.
 */
const PLAIN = "in its plain form: scheme, host and path";
const LOADED = "without its user part; the page or picture is loaded with the rest";
const FOLDER_FIELD = /(?:cwd|path|root|dir|directory|folder)s?(?:\[\])?$/i;

const embed = formatEmbedSubject("dev.example.app" as never, OWN_PROJECT as never);
const own = "own-environment" as never;
const projection = Filter.filterThreadProjectionForSubject(embed, own);
/** The filters as `ws.ts` applies them; a method that is not here sends what it has. */
const FILTERS: Readonly<Record<string, (value: any) => unknown>> = {
  "apps.exportThreads": ({ projects, ...rest }) => [
    rest,
    projects.map(({ threads, ...project }: any) => [
      project,
      threads.map(({ messages, turnItems, ...thread }: any) => [
        thread,
        messages.map((message: any) => outsideMessage(message, own)),
        turnItems.map((item: any) => outsideTurnItem(item, own)),
      ]),
    ]),
  ],
  "orchestration.getThreadProjection": projection,
  "orchestration.launchThread": (r) => ({ ...r, projection: projection(r.projection) }),
  "orchestration.getTurnItem": Filter.filterTurnItemForSubject(embed, own),
  "orchestration.getTurnDiff": Filter.filterTurnDiffForSubject(embed),
  "assets.createUrl": Filter.filterAssetForSubject(embed),
  "contextual.status": Filter.filterContextualStatusForSubject(embed),
  "server.getConfig": Filter.filterServerConfigForSubject(embed),
  "server.refreshProviders": ({ providers, ...rest }) => [
    rest,
    Filter.filterProvidersForSubject(embed)(providers),
  ],
  "provider.install.subscribe": Filter.filterProviderInstallForSubject(embed),
  subscribeServerConfig: Filter.filterServerConfigEventForSubject(embed),
  subscribeServerLifecycle: Filter.filterLifecycleEventForSubject(embed),
  subscribeVcsStatus: Filter.filterVcsStatusForSubject(embed),
};
const STREAM_FILTERS: Readonly<Record<string, (items: Array<any>) => Effect.Effect<unknown>>> = {
  "orchestration.subscribeThread": (items) =>
    Stream.fromIterable(items).pipe(
      Filter.filterThreadStream({ subject: embed } as never, own),
      Stream.runCollect,
    ),
  "orchestration.subscribeShell": (items) =>
    Effect.forEach(inOwnProject(items) as typeof items, (item) =>
      Filter.filterShellItem(parseAppSubject(embed)!, item, () => Effect.succeed(true)),
    ),
};
const timeline = Filter.filterTimelineForSubject(embed, own);
/** The HTTP routes an embed reads, with the filters `http.ts` applies. */
const ROUTES: ReadonlyArray<readonly [string, Schema.Top, (value: any) => unknown]> = [
  [
    "projects",
    ProjectSnapshot,
    (r) => Filter.filterProjectSnapshotForSubject(embed)(inOwnProject(r)),
  ],
  [
    "shell",
    OrchestrationV2ShellSnapshot,
    (r) => Filter.filterShellSnapshotForSubject(embed)(inOwnProject(r)),
  ],
  [
    "thread",
    OrchestrationV2ThreadDetailSnapshot,
    (r) => ({ ...r, projection: projection(r.projection) }),
  ],
  [
    "bounded",
    OrchestrationV2ThreadBoundedSnapshot,
    (r) => ({ ...r, projection: projection(r.projection) }),
  ],
  ["transcript", OrchestrationV2ThreadTranscript, timeline],
  ["history", OrchestrationV2ThreadHistoryPage, timeline],
];

/** Shell rows as rows of the embed's project, which are the ones it is sent. */
const inOwnProject = (value: any): any => {
  if (Array.isArray(value)) return value.map(inOwnProject);
  if (value === null || typeof value !== "object") return value;
  const row = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, inOwnProject(v)]));
  if ("projectId" in row) row.projectId = OWN_PROJECT;
  if (!("workspaceRoot" in row && "id" in row)) return row;
  return { ...row, id: OWN_PROJECT, appBinding: { ...row.appBinding, appId: "dev.example.app" } };
};

it.effect("sends outside readers the declared fields and no others", () =>
  Effect.gen(function* () {
    const { requests } = WsRpcGroup as unknown as { requests: ReadonlyMap<string, any> };
    const app: Array<readonly [string, unknown]> = [];
    for (const method of Object.keys(APP_RPC_RULES).toSorted()) {
      const { successSchema, errorSchema } = requests.get(method)!;
      for (const schema of [successSchema.error, errorSchema]) {
        if (!schema) continue;
        const name = `error${tagOf(AST.toType(schema.ast)) ?? ""}`;
        app.push([name, filled(schema, name).map(Filter.filterCallError)]);
      }
      const results = filled(successSchema.success ?? successSchema, method);
      const filterStream = STREAM_FILTERS[method];
      app.push([
        method,
        filterStream ? yield* filterStream(results) : results.map(FILTERS[method] ?? ((v) => v)),
      ]);
    }
    for (const [name, schema, filter] of ROUTES) app.push([name, filled(schema, name).map(filter)]);
    const guest = [
      filled(GuestStreamEvent, "guest").map(({ item, ...rest }) => [
        rest,
        item?.projection && GuestView.guestThreadProjection(item.projection),
        item?.event && GuestView.guestDomainEvent(item.event),
        item && Struct.omit(item, ["projection", "event"]),
      ]),
      filled(OrchestrationV2TurnItem, "item").map((item) => GuestView.guestTurnItem(item, own)),
      filled(OrchestrationV2ThreadHistoryPage, "history").map(({ items, subagents, ...page }) => [
        { ...page, subagents: subagents.map(GuestView.guestSubagent) },
        items.map((row: any) => ({ ...row, item: GuestView.guestTurnItem(row.item, own) })),
      ]),
    ].map((value) => ["guest", value] as const);
    const commands = filled(OrchestrationV2Command, "command").map(({ type }) => type);
    const refused = byStruct([
      ...[...requests.keys()]
        .filter((method) => !Object.hasOwn(APP_RPC_RULES, method))
        .map((method) => (method.includes(".") ? method : `stream.${method}`)),
      ...commands.filter((type) => !EMBED_COMMAND_TYPES.has(type)).map((type) => `command ${type}`),
    ]);
    const inputs = Object.keys(APP_RPC_RULES)
      .toSorted()
      .map((method) => {
        const values = filled(requests.get(method)!.payloadSchema, method);
        const isCommand = method === "orchestration.dispatchCommand";
        return [
          method,
          isCommand ? values.filter(({ type }) => EMBED_COMMAND_TYPES.has(type)) : values,
        ] as const;
      });
    const shown = {
      app: shownFields(app),
      guest: shownFields(guest),
      accepted: shownFields(inputs),
      refused,
    };
    if (declares) {
      NodeFS.writeFileSync(fixture("outsideFields"), `${JSON.stringify(shown, null, 2)}\n`);
    }
    const declared = JSON.parse(NodeFS.readFileSync(fixture("outsideFields"), "utf8"));
    const undecided = fieldsMissingFrom(declared, shown);
    expect(undecided, `New: ${undecided.join(", ")}\n${HOW_TO_DECIDE}\n`).toEqual([]);
    expect(shown, HOW_TO_DECIDE).toEqual(declared);

    const { folders, addresses } = JSON.parse(
      NodeFS.readFileSync(fixture("outsideReasons"), "utf8"),
    );
    const named = (reasons: object) => Object.values(reasons).flat().toSorted();
    const sent = JSON.stringify([app, guest]);
    const textsWith = (pattern: RegExp) =>
      [...new Set([...sent.matchAll(pattern)].map(([, field]) => field!))].toSorted();
    const texts = textsWith(/<<(.*?)>>/g);
    expect(texts.filter((field) => FOLDER_FIELD.test(field))).toEqual(named(folders));
    expect(texts.filter((field) => ADDRESS_FIELD.test(field))).toEqual(named(addresses));
    const { [PLAIN]: _plain, [LOADED]: loaded, ...asIs } = addresses;
    expect(textsWith(/us\/?er@host\/<<(.*?)>>/g)).toEqual(named(asIs));
    expect(textsWith(/<<([^<>]*?)>>\?query/g)).toEqual(named({ ...asIs, loaded }));
  }),
);

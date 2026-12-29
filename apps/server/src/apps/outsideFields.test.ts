// @effect-diagnostics nodeBuiltinImport:off
/**
 * Every text a connected app, its embed or a guest can be sent, put through the server's filters.
 * A new field fails here: decide who may read it, then withhold it in the filter, or declare it
 * with `vp test run src/apps/outsideFields.test.ts -u` and read what that changed.
 */
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import {
  GuestStreamEvent,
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
import { APP_RPC_RULES } from "./appAuthorization.ts";
import * as Filter from "./appStreamFilter.ts";
import { formatEmbedSubject, parseAppSubject } from "./subjects.ts";

const fixture = (name: string) =>
  NodeURL.fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url));
const OWN_PROJECT = "project-1";
const structNames = new Map<AST.AST, string>();

const tagOf = (ast: AST.AST) =>
  ast._tag === "Objects"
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
      return [1];
    case "Literal":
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
      return ast.typeParameters.flatMap((type) => fill(type, path, seen));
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
    default:
      return [];
  }
};
const filled = (schema: Schema.Top, path: string) =>
  fill(AST.toType(schema.ast), path.replaceAll(".", "/"));

/** What is left, as `struct: fields`. */
const shownFields = (values: ReadonlyArray<unknown>) => {
  const fields = [...JSON.stringify(values).matchAll(/<<(.*?)>>/g)].map(([, field]) => field!);
  const byStruct = Object.groupBy([...new Set(fields)].toSorted(), (field) =>
    field.slice(0, field.lastIndexOf(".")),
  );
  return Object.fromEntries(
    Object.entries(byStruct).map(([struct, own]) => [
      struct,
      own!.map((field) => field.slice(struct.length + 1)).join(" "),
    ]),
  );
};

/**
 * `outsideReasons.json` is written by hand. A folder without a reason there counts as another
 * project's, and an address without one is not checked to be plain.
 */
const PLAIN = "in its plain form: scheme, host and path";
const LOADED = "without its user part; the page or picture is loaded with the rest";
const FOLDER_FIELD = /(?:cwd|path|root|dir|directory|folder)s?(?:\[\])?$/i;
const fieldsLike = (name: RegExp, ...shown: ReadonlyArray<Readonly<Record<string, string>>>) => {
  const all = shown
    .flatMap(Object.entries<string>)
    .flatMap(([struct, fields]) =>
      fields.split(" ").flatMap((field) => (name.test(field) ? [`${struct}.${field}`] : [])),
    );
  return [...new Set(all)].toSorted();
};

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
    const app: Array<unknown> = [];
    for (const method of Object.keys(APP_RPC_RULES).toSorted()) {
      const { successSchema, errorSchema } = requests.get(method)!;
      for (const schema of [successSchema.error, errorSchema]) {
        if (schema) app.push(filled(schema, "error").map(Filter.filterCallError));
      }
      const results = filled(successSchema.success ?? successSchema, method);
      const filterStream = STREAM_FILTERS[method];
      app.push(
        filterStream ? yield* filterStream(results) : results.map(FILTERS[method] ?? ((v) => v)),
      );
    }
    for (const [name, schema, filter] of ROUTES) app.push(filled(schema, name).map(filter));
    const guest = [
      filled(GuestStreamEvent, "guest").map(({ item, ...rest }) => [
        rest,
        item?.projection && GuestView.guestThreadProjection(item.projection),
        item?.event && GuestView.guestDomainEvent(item.event),
        item && Struct.omit(item, ["projection", "event"]),
      ]),
      filled(OrchestrationV2TurnItem, "item").map((item) => GuestView.guestTurnItem(item, own)),
      filled(OrchestrationV2ThreadHistoryPage, "history").map(({ items, ...page }) => [
        page,
        items.map((row: any) => ({ ...row, item: GuestView.guestTurnItem(row.item, own) })),
      ]),
    ];
    const shown = { app: shownFields(app), guest: shownFields(guest) };
    const declared = `${JSON.stringify(shown, null, 2)}\n`;
    yield* Effect.promise(() => expect(declared).toMatchFileSnapshot(fixture("outsideFields")));

    const { folders, addresses } = JSON.parse(
      NodeFS.readFileSync(fixture("outsideReasons"), "utf8"),
    );
    const named = (reasons: object) => Object.values(reasons).flat().toSorted();
    expect(fieldsLike(FOLDER_FIELD, shown.app, shown.guest)).toEqual(named(folders));
    expect(fieldsLike(ADDRESS_FIELD, shown.app, shown.guest)).toEqual(named(addresses));
    const sent = JSON.stringify([app, guest]);
    const addressesWith = (pattern: RegExp) =>
      [...new Set([...sent.matchAll(pattern)].map(([, field]) => field!))].toSorted();
    const { [PLAIN]: _plain, [LOADED]: loaded, ...asIs } = addresses;
    expect(addressesWith(/us\/?er@host\/<<(.*?)>>/g)).toEqual(named(asIs));
    expect(addressesWith(/<<([^<>]*?)>>\?query/g)).toEqual(named({ ...asIs, loaded }));
  }),
);

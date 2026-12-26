// @effect-diagnostics nodeBuiltinImport:off
/**
 * Every text field a connected app, its embed or a guest can be sent, filled with a marker and put
 * through the server's filters. What comes through must be what `fixtures/outsideFields.json`
 * declares. A new field fails here: decide who may read it, then withhold it or declare it. A
 * folder also needs a reason under `folders`: without one it counts as another project's.
 */
import * as NodeFS from "node:fs";

import {
  GuestShareView,
  GuestThreadModel,
  OrchestrationV2TurnItem,
  WsRpcGroup,
} from "@lecturn/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as AST from "effect/SchemaAST";
import * as Stream from "effect/Stream";

import * as GuestView from "../guest/guestView.ts";
import { outsideMessage, outsideTurnItem } from "../orchestration-v2/outsideView.ts";
import { APP_RPC_RULES } from "./appAuthorization.ts";
import * as Filter from "./appStreamFilter.ts";
import { formatEmbedSubject, parseAppSubject } from "./subjects.ts";

const DECLARED = new URL("./fixtures/outsideFields.json", import.meta.url);
const structNames = new Map<AST.AST, string>();

const tagOf = (ast: AST.AST) =>
  ast._tag === "Objects"
    ? ast.propertySignatures
        .filter(({ name }) => ["type", "kind", "_tag"].includes(String(name)))
        .map(({ type }) =>
          type._tag === "Literal" ? `{${String(type.literal).replaceAll(".", "/")}}` : "",
        )[0]
    : "";

/** One value per variant of a schema; a text reads `<<struct.field>>`. */
const fill = (ast: AST.AST, path: string, seen: ReadonlyArray<AST.AST> = []): Array<any> => {
  switch (ast._tag) {
    case "String":
    case "TemplateLiteral":
    case "Unknown":
    case "Any":
    case "ObjectKeyword":
      return [`<<${path}>>`];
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
      const keyed = ast.indexSignatures.map(({ type }) => fill(type, `${name}.*`, seen)[0]);
      const count = Math.max(1, ...fields.map(([, values]) => values.length));
      return Array.from({ length: count }, (_, index) => ({
        ...Object.fromEntries(fields.map(([key, values]) => [key, values[index % values.length]])),
        ...Object.fromEntries(keyed.map((value) => [`<<${name}.*>>`, value])),
      }));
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

/** The fields that name a place on the host. */
const FOLDER_FIELD = /(?:cwd|path|root|dir|directory|folder)s?(?:\[\])?$/i;
const folderFields = (shown: Readonly<Record<string, string>>) =>
  Object.entries(shown).flatMap(([struct, fields]) =>
    fields.split(" ").flatMap((field) => (FOLDER_FIELD.test(field) ? [`${struct}.${field}`] : [])),
  );

const embed = formatEmbedSubject("dev.example.app" as never, "project-1" as never);
const own = "own-environment" as never;
const projection = Filter.filterThreadProjectionForSubject(embed, own);
/** The filters as `ws.ts` applies them; a method that is not here sends what it has. */
const FILTERS: Readonly<Record<string, (value: any) => unknown>> = {
  "apps.exportThreads": ({ projects }) =>
    projects.map(({ threads, ...project }: any) => [
      project,
      threads.map(({ messages, turnItems, ...thread }: any) => [
        thread,
        messages.map((message: any) => outsideMessage(message, own)),
        turnItems.map((item: any) => outsideTurnItem(item, own)),
      ]),
    ]),
  "orchestration.getThreadProjection": projection,
  "orchestration.launchThread": (r) => ({ ...r, projection: projection(r.projection) }),
  "orchestration.getTurnItem": Filter.filterTurnItemForSubject(embed, own),
  "assets.createUrl": Filter.filterAssetForSubject(embed),
  "contextual.status": Filter.filterContextualStatusForSubject(embed),
  "server.getConfig": Filter.filterServerConfigForSubject(embed),
  "server.refreshProviders": ({ providers }) => Filter.filterProvidersForSubject(embed)(providers),
  "provider.install.subscribe": Filter.filterProviderInstallForSubject(embed),
  subscribeServerConfig: Filter.filterServerConfigEventForSubject(embed),
  subscribeServerLifecycle: Filter.filterLifecycleEventForSubject(embed),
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
/** Shell rows as rows of the embed's project, which are the ones it is sent. */
const inOwnProject = (value: any): any => {
  if (Array.isArray(value)) return value.map(inOwnProject);
  if (value === null || typeof value !== "object") return value;
  const row = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, inOwnProject(v)]));
  if ("projectId" in row) row.projectId = "project-1";
  if (!("workspaceRoot" in row && "id" in row)) return row;
  return { ...row, id: "project-1", appBinding: { ...row.appBinding, appId: "dev.example.app" } };
};

it.effect("sends outside readers the declared fields and no others", () =>
  Effect.gen(function* () {
    const { requests } = WsRpcGroup as unknown as { requests: ReadonlyMap<string, any> };
    const app: Array<unknown> = [];
    for (const method of Object.keys(APP_RPC_RULES)) {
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
    const thread = requests.get("orchestration.subscribeThread").successSchema.success;
    const guest = [
      ...filled(thread, "").map(({ projection: whole, event }) =>
        whole ? GuestView.guestThreadProjection(whole) : event && GuestView.guestDomainEvent(event),
      ),
      ...filled(OrchestrationV2TurnItem, "item").map((i) => GuestView.guestTurnItem(i, own)),
      ...filled(GuestShareView, "GuestShareView"),
      ...filled(GuestThreadModel, "GuestThreadModel"),
    ];
    const shown = { app: shownFields(app), guest: shownFields(guest) };
    const { folders, ...declared } = JSON.parse(NodeFS.readFileSync(DECLARED, "utf8"));
    expect(shown).toEqual(declared);
    const shownFolders = [...folderFields(shown.app), ...folderFields(shown.guest)];
    expect([...new Set(shownFolders)].toSorted()).toEqual(
      Object.values<Array<string>>(folders).flat().toSorted(),
    );
  }),
);

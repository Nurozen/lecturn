import { ServerSettings } from "@lecturn/contracts";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { expect, it } from "vite-plus/test";

import { SECRET_PROVIDER_USE_GROUPS, secretProviderUses } from "./SecretsSettings.logic";

const personal = (reference: string) => ({ provider: "personal", reference });
const work = { provider: "work", reference: "op://Work/token" };

const settings = Schema.decodeSync(ServerSettings)({
  providerInstances: {
    antigravity_work: {
      driver: "antigravity",
      displayName: "Antigravity Work",
      environment: [
        { name: "API_TOKEN", value: "", secret: personal("op://a/env") },
        { name: "OTHER_TOKEN", value: "", secret: work },
      ],
    },
    codex_plain: {
      driver: "codex",
      environment: [{ name: "CODEX_TOKEN", value: "", secret: personal("op://c/env") }],
    },
  },
  sourceControlHosts: {
    github: { tokens: { "github.com": personal("op://gh"), "ghe.acme.test": work } },
  },
  usageLimitSources: {
    hub: { kind: "cliproxy", url: "https://hub.test", managementKey: personal("op://hub") },
  },
  easDeviceHosts: [
    { kind: "eas", id: "eas", label: "Expo Simulators", accessToken: personal("op://expo") },
  ],
  simlockDeviceHosts: [
    {
      kind: "simlock",
      id: "pool",
      label: "Simlock Pool",
      gatewayUrl: "https://simlock.test",
      agentToken: personal("op://simlock"),
    },
  ],
  cloudSpeechCredentials: { openai: personal("op://voice"), xai: "" },
});

it.each([
  [
    "personal",
    [
      "Antigravity Work · API_TOKEN",
      "Codex · CODEX_TOKEN",
      "GitHub · github.com",
      "https://hub.test · Management Key",
      "Expo Simulators · Access Token",
      "Simlock Pool · Agent Token",
      "Voice · OpenAI",
    ],
  ],
  ["work", ["Antigravity Work · OTHER_TOKEN", "GitHub · ghe.acme.test"]],
  ["unused", []],
])("lists what reads from secret provider %s", (providerId, uses) => {
  expect(
    secretProviderUses(settings, providerId, { cloudVoice: true }).map((use) => use.label),
  ).toEqual(uses);
});

it("lists no cloud dictation key where the environment does not offer cloud dictation", () => {
  expect(secretProviderUses(settings, "personal").map((use) => use.label)).not.toContain(
    "Voice · OpenAI",
  );
});

// Whether a schema can hold a secret provider reference anywhere below it.
function holdsSecretReference(ast: SchemaAST.AST, seen = new Set<SchemaAST.AST>()): boolean {
  if (seen.has(ast)) return false;
  seen.add(ast);
  if (ast.context?.annotations?.settingsSecretReference === true) return true;
  const children: ReadonlyArray<SchemaAST.AST> = SchemaAST.isObjects(ast)
    ? [
        ...ast.propertySignatures.map((property) => property.type),
        ...ast.indexSignatures.map((signature) => signature.type),
      ]
    : SchemaAST.isArrays(ast)
      ? [...ast.elements, ...ast.rest]
      : SchemaAST.isUnion(ast)
        ? ast.types
        : SchemaAST.isSuspend(ast)
          ? [ast.thunk()]
          : [];
  return children.some((child) => holdsSecretReference(child, seen));
}

it("lists every settings group the server unsets when a secret provider is removed", () => {
  const holding = Object.entries(ServerSettings.fields)
    .filter(([, field]) => holdsSecretReference(field.ast))
    .map(([key]) => key);
  expect(holding.length).toBeGreaterThan(0);
  expect(SECRET_PROVIDER_USE_GROUPS).toEqual(expect.arrayContaining(holding));
});

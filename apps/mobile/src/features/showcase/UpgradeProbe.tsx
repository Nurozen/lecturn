// Capture-only (not for merge): the stored-entry check across a real app update. main's release build
// (mode "write") stores every secure entry the app writes, through the app's own code; the new release
// build (mode "read") is installed over it and reads them back, twice, in two processes.
// Every value is synthetic. No private key or token is printed.
import { ConnectionCatalogDocument } from "@lecturn/client-runtime/platform";
import { DpopProof } from "@lecturn/client-runtime/relay";
import { computeDpopJwkThumbprint, verifyDpopProof } from "@lecturn/shared/dpop";
import { tokenCache } from "@clerk/expo/token-cache";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";

import * as CatalogStore from "../../connection/catalog-store";
import { loadPreferences, savePreferencesPatch } from "../../persistence/imperative";
import * as MobileSecureStorage from "../../persistence/mobile-secure-storage";
import * as MobileStorage from "../../persistence/mobile-storage";
import * as Dpop from "../cloud/dpop";
import { managedRelayAccessTokenStore } from "../cloud/managedRelayTokenStore";
import { readVoiceGrant, writeVoiceGrant } from "../voice-input/voiceGrantStorage";
import { UPGRADE_LABEL, UPGRADE_PROBE } from "./upgradeProbeMode";

const RUN_ID = `${Date.now()}-${Math.random()}`;
const ENV_ID = "11111111-2222-4333-8444-555555555555";
const USER_ID = "user_showcaseUpgrade";
const DEVICE_ONLY = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const AFTER_UNLOCK = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };
const FUNDING_KEY = `lecturn.funding.${Array.from(ENV_ID)
  .map((c) => c.charCodeAt(0).toString(16))
  .join("-")}.contextual`;
const ENTRIES: ReadonlyArray<readonly [string, SecureStore.SecureStoreOptions | undefined]> = [
  ["lecturn.cloud.dpop-proof-key", undefined],
  ["lecturn.cloud.relay-access-tokens", undefined],
  ["lecturn.connection-catalog.v1", undefined],
  ["lecturn.agent-awareness.device-id", undefined],
  ["lecturn.agent-awareness.registration", undefined],
  ["lecturn.recent-thread-shortcuts", undefined],
  ["lecturn.permission-update.v1", undefined],
  ["lecturn.preferences.fallback", undefined],
  [`lecturn.team.${USER_ID}`, undefined],
  [FUNDING_KEY, undefined],
  ["lecturn.voice.audio-grant.v1", DEVICE_ONLY],
  ["__clerk_client_jwt", AFTER_UNLOCK],
];
const TOKENS = [
  {
    accountId: USER_ID,
    clientId: "lecturn-mobile",
    relayUrl: "https://relay.example.test",
    thumbprint: "showcase-thumbprint",
    scopes: ["environment:connect", "environment:status"],
    accessToken: "synthetic-relay-token",
    expiresAtMillis: 4_102_444_800_000,
  },
] as const;
const CATALOG = {
  schemaVersion: 1,
  targets: [
    { _tag: "BearerConnectionTarget", environmentId: ENV_ID, label: "Upgrade Cabin", connectionId: "bearer-1" },
    { _tag: "RelayConnectionTarget", environmentId: "relay-environment", label: "Upgrade Relay", accountId: USER_ID },
  ],
  profiles: [
    {
      _tag: "BearerConnectionProfile",
      connectionId: "bearer-1",
      environmentId: ENV_ID,
      label: "Upgrade Cabin",
      httpBaseUrl: "https://cabin.example.test",
      wsBaseUrl: "wss://cabin.example.test",
    },
  ],
  credentials: [{ connectionId: "bearer-1", credential: { _tag: "BearerConnectionCredential", token: "synthetic-bearer" } }],
  remoteDpopTokens: [
    {
      environmentId: "relay-environment",
      label: "Upgrade Relay",
      endpoint: {
        httpBaseUrl: "https://relay-env.example.test",
        wsBaseUrl: "wss://relay-env.example.test",
        providerKind: "cloudflare_tunnel",
      },
      accessToken: "synthetic-dpop-token",
      expiresAtEpochMs: 4_102_444_800_000,
      dpopThumbprint: "showcase-thumbprint",
      accountId: USER_ID,
    },
  ],
  disabledEnvironmentIds: ["relay-environment"],
};
const REGISTRATIONS = [
  { identity: USER_ID, signature: "signature-1", pushToStartToken: "synthetic-push" },
  { identity: "user_second", signature: "signature-2" },
];
const SHORTCUTS = [{ environmentId: ENV_ID, threadId: "thread-1", title: "Upgrade thread" }];
const GRANT = { id: "grant-upgrade", destination: { kind: "environment", environmentId: ENV_ID }, accountId: USER_ID };
const ACCOUNTS = [{ accountId: USER_ID, email: "upgrade@example.test", label: "Upgrade", preset: "jade" }];
const URL_ = "https://relay.example.test/v1/environments";

type Line = Readonly<{ ok: boolean | null; text: string }>;
type Handover = {
  raw: Record<string, string | null>;
  thumbprint: string;
  deviceId: string;
  label: string;
  runs: string[];
};
const file = (name: string) => new File(Paths.document, name);
const HANDOVER = "upgrade-handover.json";

/** Key order must not matter: the new schema may write fields in another order. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)))
      : entry,
  );
const run = <A,>(effect: unknown, layer: unknown): Promise<A> =>
  Effect.runPromise((effect as Effect.Effect<A>).pipe(Effect.provide(layer as Layer.Layer<never>)) as Effect.Effect<A>);
const storageLayer = MobileStorage.layer.pipe(Layer.provide(MobileSecureStorage.layer));
const storage = <A,>(use: (value: MobileStorage.MobileStorage["Service"]) => unknown): Promise<A> =>
  run<A>(MobileStorage.MobileStorage.pipe(Effect.flatMap(use as never)), storageLayer);
const catalog = <A,>(use: (value: Effect.Success<ReturnType<typeof CatalogStore.make>>) => unknown): Promise<A> =>
  run<A>(CatalogStore.make().pipe(Effect.flatMap(use as never)), MobileSecureStorage.layer);
const rawEntries = async () => {
  const out: Record<string, string | null> = {};
  for (const [key, options] of ENTRIES) out[key] = await SecureStore.getItemAsync(key, options);
  return out;
};

async function proofCheck(line: (ok: boolean | null, text: string) => void, thumbprint: string) {
  const key = await run<DpopProof.DpopProofKey>(Dpop.loadOrCreateProofKey(), Dpop.layer);
  const proof = await run<string>(
    DpopProof.createProof({ method: "GET", url: URL_, accessToken: "synthetic", key }),
    Dpop.layer,
  );
  const check = (value: string) =>
    verifyDpopProof({
      proof: value,
      method: "GET",
      url: URL_,
      nowEpochSeconds: Math.floor(Date.now() / 1_000),
      expectedThumbprint: thumbprint,
      expectedAccessToken: "synthetic",
    });
  const good = check(proof);
  line(good.ok, `Connect key: a new native proof is ${good.ok ? "accepted by the server's verifier" : `refused (${good.code})`}`);
  const [header, payload, signature] = proof.split(".") as [string, string, string];
  const flipped = Result.getOrThrow(Base64Url.decode(signature));
  flipped[40] = flipped[40]! ^ 1;
  const bad = check(`${header}.${payload}.${Base64Url.encode(flipped)}`);
  line(!bad.ok && bad.code === "invalid_signature", `Connect key: a changed signature is ${bad.ok ? "accepted" : `refused (${bad.code})`}`);
}

async function write(line: (ok: boolean | null, text: string) => void): Promise<void> {
  const before = await rawEntries();
  line(Object.values(before).every((value) => value === null), "store is empty before main writes");
  const pair = await run<Dpop.DpopProofKeyPair>(Dpop.loadOrCreateDpopProofKeyPair(), Dpop.layer);
  const thumbprint = computeDpopJwkThumbprint(pair.publicJwk);
  await run(managedRelayAccessTokenStore.save(TOKENS as never), Layer.empty);
  await catalog((store) => store.update(() => Schema.decodeUnknownSync(ConnectionCatalogDocument)(CATALOG)));
  const deviceId = await storage<string>((value) => value.loadOrCreateAgentAwarenessDeviceId);
  for (const record of REGISTRATIONS) await storage((value) => value.saveAgentAwarenessRegistrationRecord(record));
  await storage((value) => value.saveRecentThreadShortcuts(SHORTCUTS));
  await SecureStore.setItemAsync("lecturn.permission-update.v1", JSON.stringify([ENV_ID]));
  await SecureStore.setItemAsync(`lecturn.team.${USER_ID}`, "org_showcaseUpgrade");
  await SecureStore.setItemAsync(FUNDING_KEY, JSON.stringify({ challengeId: "synthetic", featureId: "contextual" }));
  writeVoiceGrant(GRANT as never);
  await tokenCache?.saveToken("__clerk_client_jwt", "synthetic-clerk-client-token");
  await savePreferencesPatch({ connectAccounts: ACCOUNTS, baseFontSize: 17 });
  // The app writes this one only when its database fails; the format is mobile-preferences.ts's.
  await SecureStore.setItemAsync("lecturn.preferences.fallback", JSON.stringify({ payload: "{}", updatedAt: 1 }));
  const raw = await rawEntries();
  for (const [key, value] of Object.entries(raw)) line(value !== null, `written ${key} (${value?.length ?? 0} characters)`);
  await proofCheck(line, thumbprint);
  const handover: Handover = { raw, thumbprint, deviceId, label: UPGRADE_LABEL, runs: [RUN_ID] };
  file(HANDOVER).writeSync(JSON.stringify(handover));
}

async function read(line: (ok: boolean | null, text: string) => void): Promise<number> {
  const handover = JSON.parse(file(HANDOVER).textSync()) as Handover;
  const launch = handover.runs.length;
  line(handover.label !== UPGRADE_LABEL, `written by build ${handover.label}, read by build ${UPGRADE_LABEL}, launch ${launch} after the update`);
  line(!handover.runs.includes(RUN_ID), "this is a new app start");
  const raw = await rawEntries();
  for (const [key] of ENTRIES) {
    if (key === "lecturn.preferences.fallback") continue;
    line(raw[key] !== null && raw[key] === handover.raw[key], `raw ${key} is byte for byte what main wrote`);
  }
  line(launch > 1 || raw["lecturn.preferences.fallback"] === handover.raw["lecturn.preferences.fallback"], "raw lecturn.preferences.fallback readable at the first launch");
  const pair = await run<Dpop.DpopProofKeyPair>(Dpop.loadOrCreateDpopProofKeyPair(), Dpop.layer);
  const thumbprint = computeDpopJwkThumbprint(pair.publicJwk);
  line(thumbprint === handover.thumbprint, `Connect key: same thumbprint ${thumbprint.slice(0, 12)}`);
  await proofCheck(line, handover.thumbprint);
  line(stable(await run(managedRelayAccessTokenStore.load, Layer.empty)) === stable(TOKENS), "relay access tokens load");
  const document = await catalog<ConnectionCatalogDocument>((store) => store.read);
  const encoded = Schema.encodeUnknownSync(ConnectionCatalogDocument)(document) as Record<string, unknown>;
  for (const field of Object.keys(CATALOG) as Array<keyof typeof CATALOG>) {
    line(stable(encoded[field]) === stable(CATALOG[field]), `saved environments: ${field} load`);
  }
  line((await storage((value) => value.loadAgentAwarenessDeviceId)) === handover.deviceId, "push device id loads");
  for (const record of REGISTRATIONS) {
    line(stable(await storage((value) => value.loadAgentAwarenessRegistrationRecord(record.identity))) === stable(record), `push registration of ${record.identity} loads`);
  }
  line(stable(await storage((value) => value.loadRecentThreadShortcuts)) === stable(SHORTCUTS), "recent thread shortcuts load");
  line(stable(await readVoiceGrant()) === stable(GRANT), "voice grant loads (secure entry and marker file)");
  line(SecureStore.getItem(`lecturn.team.${USER_ID}`) === "org_showcaseUpgrade", "team choice loads (synchronous read)");
  line((await tokenCache?.getToken("__clerk_client_jwt")) === "synthetic-clerk-client-token", "Clerk client token loads");
  const preferences = await loadPreferences();
  line(stable(preferences.connectAccounts) === stable(ACCOUNTS) && preferences.baseFontSize === 17, "account ids and preferences load from the database");
  const after = await rawEntries();
  line(ENTRIES.every(([key]) => key === "lecturn.preferences.fallback" || after[key] === raw[key]), "reading changed no entry");
  if (launch > 1) line((await SecureStore.getItemAsync("showcase.upgrade.new")) === handover.runs.at(-1), "an entry the new build wrote before the restart loads");
  await SecureStore.setItemAsync("showcase.upgrade.new", RUN_ID);
  file(HANDOVER).writeSync(JSON.stringify({ ...handover, runs: [...handover.runs, RUN_ID] }));
  return launch;
}

export function UpgradeProbe() {
  const [lines, setLines] = useState<ReadonlyArray<Line>>([]);
  useEffect(() => {
    const all: Line[] = [];
    const line = (ok: boolean | null, text: string) => {
      all.push({ ok, text });
      setLines([...all]);
      // console.error: iOS release builds drop lower levels from the device log.
      console.error(`[upgrade] ${ok === null ? "INFO" : ok ? "PASS" : "FAIL"} ${text}`);
    };
    const version = (Platform.constants as { reactNativeVersion?: { major: number; minor: number; patch: number } }).reactNativeVersion;
    line(null, `${UPGRADE_PROBE} build ${UPGRADE_LABEL}, ${Platform.OS} ${String(Platform.Version)}, React Native ${version?.major}.${version?.minor}.${version?.patch}`);
    let name = `upgrade-${UPGRADE_PROBE}.json`;
    void (UPGRADE_PROBE === "write" ? write(line) : read(line).then((launch) => { name = `upgrade-read-${launch}.json`; }))
      .catch((error: unknown) => {
        line(false, `stopped: ${String(error)} ${String((error as { cause?: unknown } | null)?.cause ?? "")}`);
        name = `upgrade-${UPGRADE_PROBE}-stopped.json`;
      })
      .finally(() => {
        const failed = all.filter((entry) => entry.ok === false).length;
        line(failed === 0, `TOTAL ${all.filter((entry) => entry.ok === true).length} passed, ${failed} failed`);
        file(name).writeSync(JSON.stringify({ runId: RUN_ID, failed, lines: all }, null, 1));
      });
  }, []);
  return (
    <View style={{ flex: 1, backgroundColor: "#101820", paddingTop: 64, paddingHorizontal: 14 }}>
      <Text style={{ color: "#fff", fontSize: 17, fontWeight: "700", marginBottom: 8 }}>Stored entries across an app update</Text>
      <ScrollView>
        {lines.map((entry, index) => (
          <Text key={index} style={{ color: entry.ok === null ? "#b8c4d0" : entry.ok ? "#7ee2a8" : "#ff7a7a", fontSize: 10, lineHeight: 14 }}>
            {entry.ok === null ? "INFO" : entry.ok ? "PASS" : "FAIL"} {entry.text}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}

// Capture-only (not for merge): proves that a Connect key stored by main keeps working after the update.
// Prints no private key: only thumbprints of public keys, field names and results.
import { DpopProof } from "@lecturn/client-runtime/relay";
import { computeDpopJwkThumbprint, verifyDpopProof } from "@lecturn/shared/dpop";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { Modal, Platform, ScrollView, Text, View } from "react-native";

import { p256 } from "../../../../../packages/shared/src/captureNobleP256.ts";
import * as New from "../cloud/dpop";
import * as Main from "../cloud/dpopMain";

const STORE_KEY = "lecturn.cloud.dpop-proof-key";
// What the first launch leaves for the second one: main's raw item, its thumbprint and this JS run's id.
const HANDOVER_KEY = "showcase.dpop-probe";
const RUN_ID = `${Date.now()}-${Math.random()}`;
const URL_ = "https://relay.example.test/v1/environments";
const TOKEN = "showcase-access-token";

type Line = Readonly<{ ok: boolean | null; text: string }>;
let lines: ReadonlyArray<Line> = [];
let visible = false;
const started = new Set<string>();
const finished = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

function line(ok: boolean | null, text: string): void {
  lines = [...lines, { ok, text }];
  console.warn(`[dpop-upgrade] ${ok === null ? "INFO" : ok ? "PASS" : "FAIL"} ${text}`);
  emit();
}

const run = <A,>(effect: Effect.Effect<A, unknown, never>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(New.layer)) as Effect.Effect<A>);
const runMain = <A,>(effect: Effect.Effect<A, unknown, never>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(Main.layer)) as Effect.Effect<A>);
const read = () => SecureStore.getItemAsync(STORE_KEY);
const short = (thumbprint: string) => thumbprint.slice(0, 12);
const proofWith = (key: DpopProof.DpopProofKey) =>
  run(DpopProof.createProof({ method: "GET", url: URL_, accessToken: TOKEN, key }) as never) as Promise<string>;
const verify = (proof: string, expectedThumbprint: string) =>
  verifyDpopProof({
    proof,
    method: "GET",
    url: URL_,
    nowEpochSeconds: Math.floor(Date.now() / 1_000),
    expectedThumbprint,
    expectedAccessToken: TOKEN,
  });
const describe = (result: ReturnType<typeof verify>) => (result.ok ? "accepted" : `refused: ${result.code}`);
const bytes = (value: string) => Result.getOrThrow(Base64Url.decode(value));

async function timed<A>(task: () => Promise<A>): Promise<readonly [A, number]> {
  const start = performance.now();
  const value = await task();
  return [value, Math.round(performance.now() - start)];
}

/** A key main wrote is loaded by the new code, unchanged, and signs proofs the server verifier accepts. */
async function upgrade(name: string, storeKey: () => Promise<{ x: string; y: string }>): Promise<void> {
  await SecureStore.deleteItemAsync(STORE_KEY);
  const mainThumbprint = computeDpopJwkThumbprint((await storeKey()) as never);
  const stored = await read();
  const fields = stored ? Object.keys(JSON.parse(stored)).join(",") : "nothing";
  line(fields === "kty,crv,x,y,d", `${name}: main stored a key (${fields}), thumbprint ${short(mainThumbprint)}`);
  const [loaded, ms] = await timed(() => run(New.loadOrCreateDpopProofKeyPair() as never) as Promise<New.DpopProofKeyPair>);
  const newThumbprint = computeDpopJwkThumbprint(loaded.publicJwk);
  line(newThumbprint === mainThumbprint, `${name}: new code loads the same key, thumbprint ${short(newThumbprint)} (${ms} ms)`);
  line((await read()) === stored, `${name}: stored JSON is byte for byte unchanged`);
  const key = (await run(New.loadOrCreateProofKey() as never)) as DpopProof.DpopProofKey;
  const first = verify(await proofWith(key), mainThumbprint);
  line(first.ok, `${name}: first native proof ${describe(first)}`);
  const proof = await proofWith(key);
  const second = verify(proof, mainThumbprint);
  line(second.ok && first.ok && second.jti !== first.jti, `${name}: second native proof ${describe(second)}, new id`);
  const [header, payload, signature] = proof.split(".") as [string, string, string];
  const claims = JSON.parse(Result.getOrThrow(Base64Url.decodeString(payload)));
  const changed = verify(`${header}.${Base64Url.encode(JSON.stringify({ ...claims, jti: "changed" }))}.${signature}`, mainThumbprint);
  line(!changed.ok && changed.code === "invalid_signature", `${name}: proof with a changed claim ${describe(changed)}`);
  const flipped = bytes(signature);
  flipped[40] = flipped[40]! ^ 1;
  const broken = verify(`${header}.${payload}.${Base64Url.encode(flipped)}`, mainThumbprint);
  line(!broken.ok && broken.code === "invalid_signature", `${name}: proof with a changed signature ${describe(broken)}`);
}

const scalar = (value: number) => {
  const key = new Uint8Array(32);
  key[30] = value >> 8;
  key[31] = value & 0xff;
  return key;
};

async function probe(): Promise<void> {
  const original = await read();
  line(null, `${Platform.OS} ${String(Platform.Version)}; store ${original === null ? "empty" : "had a key"} before the check`);
  try {
    let mainMs = 0;
    await upgrade("Random key", async () => {
      const [pair, ms] = await timed(() => runMain(Main.loadOrCreateDpopProofKeyPair() as never) as Promise<Main.DpopProofKeyPair>);
      mainMs = ms;
      return pair.publicJwk;
    });
    line(null, `main needed ${mainMs} ms to make its key`);
    // Small test scalars whose private key and public X or Y start with a zero byte.
    await upgrade("Zero-led X", () => runMain(Main.storeKeyAsMain(scalar(379)) as never));
    await upgrade("Zero-led Y", () => runMain(Main.storeKeyAsMain(scalar(43)) as never));

    // A signature whose r or s starts with a zero byte is about 1 in 128.
    const key = (await run(New.loadOrCreateProofKey() as never)) as DpopProof.DpopProofKey;
    const publicKey = Uint8Array.from([4, ...bytes(key.publicJwk.x), ...bytes(key.publicJwk.y)]);
    let tries = 0;
    let padded: boolean | null = null;
    while (padded === null && tries < 1500) {
      tries += 1;
      const input = new TextEncoder().encode(`padding ${tries}`);
      const signature = (await run(key.sign(input) as never)) as Uint8Array;
      if (signature.length !== 64) padded = false;
      else if (signature[0] === 0 || signature[32] === 0) {
        padded = p256.verify(signature, input, publicKey, { prehash: true, format: "compact" });
      }
    }
    line(padded, `signature with a zero-led half verifies (found after ${tries})`);

    const kept = JSON.parse((await read())!);
    await SecureStore.deleteItemAsync(STORE_KEY);
    const [created, createMs] = await timed(() => run(New.loadOrCreateDpopProofKeyPair() as never) as Promise<New.DpopProofKeyPair>);
    const createdThumbprint = computeDpopJwkThumbprint(created.publicJwk);
    const createdJson = await read();
    const fields = createdJson ? Object.keys(JSON.parse(createdJson)).join(",") : "nothing";
    line(fields === "kty,crv,x,y,d", `Rollback: new code creates a key in an empty store (${fields}), ${short(createdThumbprint)} (${createMs} ms)`);
    const back = (await runMain(Main.loadOrCreateDpopProofKeyPair() as never)) as Main.DpopProofKeyPair;
    line(computeDpopJwkThumbprint(back.publicJwk) === createdThumbprint, `Rollback: main reads the same key, ${short(computeDpopJwkThumbprint(back.publicJwk))}`);
    line((await read()) === createdJson, "Rollback: stored JSON is unchanged");
    const mainKey = (await runMain(Main.loadOrCreateProofKey() as never)) as DpopProof.DpopProofKey;
    const mainProof = verify(await proofWith(mainKey), createdThumbprint);
    line(mainProof.ok, `Rollback: proof signed by main ${describe(mainProof)}`);

    await SecureStore.setItemAsync(STORE_KEY, JSON.stringify({ ...JSON.parse(createdJson!), x: kept.x, y: kept.y }));
    const mismatch = await run(New.loadOrCreateDpopProofKeyPair() as never).then(() => "accepted", (error: unknown) => String((error as Error).message));
    line(mismatch === "Stored DPoP proof key is invalid.", `Mixed key halves: ${mismatch}`);
  } catch (error) {
    line(false, `stopped: ${error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error)}`);
  } finally {
    // Leave a key written by main for the next app launch (scene dpop-relaunch).
    await SecureStore.deleteItemAsync(STORE_KEY);
    const left = (await runMain(Main.loadOrCreateDpopProofKeyPair() as never)) as Main.DpopProofKeyPair;
    const thumbprint = computeDpopJwkThumbprint(left.publicJwk);
    await SecureStore.setItemAsync(HANDOVER_KEY, JSON.stringify({ raw: await read(), thumbprint, run: RUN_ID }));
    line(null, `left a key from main for the next launch, thumbprint ${short(thumbprint)}`);
  }
  const failed = lines.filter((entry) => entry.ok === false).length;
  const passed = lines.filter((entry) => entry.ok === true).length;
  line(failed === 0 && passed === 27, `TOTAL ${passed} passed, ${failed} failed`);
}

/** After the harness ended and started the app: the item main wrote before is still the one in use. */
async function relaunched(): Promise<void> {
  try {
    const handover = JSON.parse((await SecureStore.getItemAsync(HANDOVER_KEY)) ?? "null") as { raw: string; thumbprint: string; run: string } | null;
    line(handover !== null && handover.run !== RUN_ID, `Relaunch: ${handover === null ? "nothing left by the first launch" : "this is a new app launch"}`);
    if (handover === null) return;
    line((await read()) === handover.raw, "Relaunch: raw item is byte for byte what main wrote");
    const [loaded, ms] = await timed(() => run(New.loadOrCreateDpopProofKeyPair() as never) as Promise<New.DpopProofKeyPair>);
    const thumbprint = computeDpopJwkThumbprint(loaded.publicJwk);
    line(thumbprint === handover.thumbprint, `Relaunch: new code loads the same key, thumbprint ${short(thumbprint)} (${ms} ms)`);
    const key = (await run(New.loadOrCreateProofKey() as never)) as DpopProof.DpopProofKey;
    const proof = await proofWith(key);
    const first = verify(proof, handover.thumbprint);
    line(first.ok, `Relaunch: native proof ${describe(first)}`);
    const [header, payload, signature] = proof.split(".") as [string, string, string];
    const flipped = bytes(signature);
    flipped[40] = flipped[40]! ^ 1;
    const broken = verify(`${header}.${payload}.${Base64Url.encode(flipped)}`, handover.thumbprint);
    line(!broken.ok && broken.code === "invalid_signature", `Relaunch: proof with a changed signature ${describe(broken)}`);
    line((await read()) === handover.raw, "Relaunch: raw item unchanged after the new code ran");
    const back = (await runMain(Main.loadOrCreateDpopProofKeyPair() as never)) as Main.DpopProofKeyPair;
    line(computeDpopJwkThumbprint(back.publicJwk) === handover.thumbprint, "Relaunch: main still reads the same key");
  } catch (error) {
    line(false, `stopped: ${error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error)}`);
  } finally {
    await SecureStore.deleteItemAsync(STORE_KEY);
    await SecureStore.deleteItemAsync(HANDOVER_KEY);
  }
  const failed = lines.filter((entry) => entry.ok === false).length;
  const passed = lines.filter((entry) => entry.ok === true).length;
  line(failed === 0 && passed === 7, `TOTAL after relaunch ${passed} passed, ${failed} failed`);
}

/** Starts once, shows the overlay while requested; returns true when the scene may be captured. */
export function requestDpopUpgradeProbe(scene: "dpop-upgrade" | "dpop-relaunch" | null): boolean {
  if (visible !== (scene !== null)) {
    visible = scene !== null;
    emit();
  }
  if (scene === null) return false;
  if (!started.has(scene)) {
    started.add(scene);
    void (scene === "dpop-upgrade" ? probe() : relaunched()).finally(() => {
      finished.add(scene);
      emit();
    });
  }
  return finished.has(scene);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function DpopUpgradeOverlay() {
  const shown = useSyncExternalStore(subscribe, () => (visible ? lines : null));
  if (shown === null) return null;
  return (
    <Modal visible animationType="none">
      <View style={{ flex: 1, backgroundColor: "#101820", paddingTop: 64, paddingHorizontal: 14 }}>
        <Text style={{ color: "#fff", fontSize: 17, fontWeight: "700", marginBottom: 8 }}>dpop-upgrade: key from main, new native code</Text>
        <ScrollView>
          {shown.map((entry, index) => (
            <Text key={index} style={{ color: entry.ok === null ? "#b8c4d0" : entry.ok ? "#7ee2a8" : "#ff7a7a", fontSize: 9.5, lineHeight: 13 }}>
              {entry.ok === null ? "INFO" : entry.ok ? "PASS" : "FAIL"} {entry.text}
            </Text>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

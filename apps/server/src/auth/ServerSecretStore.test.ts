import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import * as HostProcess from "@lecturn/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as PayloadSigner from "./PayloadSigner.ts";

const signPayload = (payload: string, key: Uint8Array) =>
  PayloadSigner.fromSecret(key).pipe(
    Effect.flatMap((signer) => signer.sign(payload)),
    Effect.provide(NodeCrypto.layer),
  );

const layerServerConfig = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-secret-store-test-" });

const layerServerSecretStore = () => Layer.provide(ServerSecretStore.layer, layerServerConfig());

const layerPermissionDeniedFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      readFile: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "readFile",
            pathOrDescriptor: path,
            description: "Permission denied while reading secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerPermissionDeniedSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerPermissionDeniedFileSystem),
  );

const layerRenameFailureFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      rename: (from, to) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "rename",
            pathOrDescriptor: `${String(from)} -> ${String(to)}`,
            description: "Permission denied while persisting secret file.",
          }),
        ),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerRenameFailureSecretStore = () =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerRenameFailureFileSystem),
  );

const layerConcurrentReadMissFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const readCountRef = yield* Ref.make(0);
    const readBarrier = yield* Deferred.make<void>();

    return {
      ...fileSystem,
      readFile: (path) =>
        /[\\/]session-signing-key\.bin$/.test(String(path))
          ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
              Effect.flatMap((count) => {
                if (count > 2) {
                  return fileSystem.readFile(path);
                }
                return Effect.gen(function* () {
                  if (count === 2) {
                    yield* Deferred.succeed(readBarrier, void 0);
                  }
                  yield* Deferred.await(readBarrier);
                  return yield* PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFile",
                    pathOrDescriptor: String(path),
                    description: "Secret file does not exist yet.",
                  });
                });
              }),
            )
          : fileSystem.readFile(path),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

// Each `make` keeps its own in-process state, so two of them over one secrets
// directory stand in for two server processes.
const makeSecretStores = (count: number) =>
  Effect.all(Array.from({ length: count }, () => ServerSecretStore.make));

const layerConcurrentCreateContext = () =>
  Layer.merge(layerServerConfig(), layerConcurrentReadMissFileSystem);

// Real pauses, so concurrent callers actually overlap on the filesystem.
const realDelay = (ms: number) => TestClock.withLive(Effect.sleep(Duration.millis(ms)));

// Widens the window between a secret file appearing and its bytes landing, which
// is where a reader used to see an empty key.
const layerSlowSecretWriteFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;

    return {
      ...fileSystem,
      open: (path, options) => fileSystem.open(path, options).pipe(Effect.tap(() => realDelay(15))),
      writeFile: (path, data, options) =>
        realDelay(15).pipe(Effect.andThen(fileSystem.writeFile(path, data, options))),
    } satisfies FileSystem.FileSystem;
  }),
).pipe(Layer.provide(NodeServices.layer));

const layerSlowWriteContext = () =>
  Layer.merge(layerServerConfig(), layerSlowSecretWriteFileSystem);

// Callers that load apart both read the empty secret before either repairs it, and a second removal of the
// secret file waits until the first caller has returned its key.
const layerConcurrentEmptyRepairFileSystem = (firstReturned: Deferred.Deferred<void>) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const readCountRef = yield* Ref.make(0);
      const removeCountRef = yield* Ref.make(0);
      const readBarrier = yield* Deferred.make<void>();
      const isSecretPath = (path: string) => /[\\/]session-signing-key\.bin$/.test(path);

      return {
        ...fileSystem,
        readFile: (path) =>
          isSecretPath(path)
            ? Ref.updateAndGet(readCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 2
                    ? fileSystem.readFile(path)
                    : Effect.gen(function* () {
                        if (count === 2) {
                          yield* Deferred.succeed(readBarrier, void 0);
                        }
                        // Callers of one store share a load, so a second read may never come.
                        yield* Effect.raceFirst(Deferred.await(readBarrier), realDelay(50));
                        return yield* fileSystem.readFile(path);
                      }),
                ),
              )
            : fileSystem.readFile(path),
        remove: (path, options) =>
          isSecretPath(path)
            ? Ref.updateAndGet(removeCountRef, (count) => count + 1).pipe(
                Effect.flatMap((count) =>
                  count > 1 ? Deferred.await(firstReturned) : Effect.void,
                ),
                Effect.flatMap(() => fileSystem.remove(path, options)),
              )
            : fileSystem.remove(path, options),
      } satisfies FileSystem.FileSystem;
    }),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layerConcurrentEmptyRepairSecretStore = (firstReturned: Deferred.Deferred<void>) =>
  ServerSecretStore.layer.pipe(
    Layer.provide(layerServerConfig()),
    Layer.provideMerge(layerConcurrentEmptyRepairFileSystem(firstReturned)),
  );

/** A store with a secret "old", whose file the system refuses to replace as often as `codes` says. */
const makeLockedStore = Effect.fnUntraced(function* (
  platform: NodeJS.Platform,
  codes: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const firstRefusal = yield* Deferred.make<void>();
  let isLocked = false;
  let renames = 0;
  const store = yield* ServerSecretStore.make.pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(FileSystem.FileSystem, {
      ...fileSystem,
      rename: (from, to) =>
        Effect.suspend(() => {
          const code = isLocked ? codes[renames++] : undefined;
          if (code === undefined) return fileSystem.rename(from, to);
          const refusal = PlatformError.systemError({
            _tag: code === "EBUSY" ? "Busy" : "PermissionDenied",
            module: "FileSystem",
            method: "rename",
            pathOrDescriptor: to,
            cause: Object.assign(new Error("made by the test"), { code }),
          });
          return Deferred.succeed(firstRefusal, void 0).pipe(Effect.andThen(Effect.fail(refusal)));
        }),
    }),
  );
  const set = (value: string) => store.set("sign-in", new TextEncoder().encode(value));
  yield* set("old");
  isLocked = true;
  return {
    store,
    set,
    firstRefusal: Deferred.await(firstRefusal),
    renames: () => renames,
    /** The stored text, undefined when there is none. Nothing else may lie in the folder. */
    stored: Effect.gen(function* () {
      const names = yield* fileSystem.readDirectory(store.directory!);
      if (names.length === 0) return undefined;
      assert.deepEqual(names, ["sign-in.bin"]);
      return yield* fileSystem.readFileString(`${store.directory!}/sign-in.bin`);
    }),
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerSecretStore.layer", (it) => {
  it.effect("stores a secret that another program has open for a moment on Windows", () =>
    Effect.gen(function* () {
      const { set, stored, firstRefusal, renames } = yield* makeLockedStore("win32", [
        "EPERM",
        "EACCES",
        "EBUSY",
      ]);
      const saving = yield* Effect.forkChild(set("new"));
      yield* firstRefusal;
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(saving);
      assert.equal(renames(), 4);
      assert.equal(yield* stored, "new");
    }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect.each([
    { platform: "win32", code: "EPERM", renames: 7 },
    { platform: "win32", code: "EIO", renames: 1 },
    { platform: "darwin", code: "EPERM", renames: 1 },
    { platform: "linux", code: "EBUSY", renames: 1 },
  ] as const)(
    "keeps the old secret when the new one cannot replace it ($platform, $code)",
    ({ platform, code, renames }) =>
      Effect.gen(function* () {
        const test = yield* makeLockedStore(
          platform,
          Array.from({ length: 100 }, () => code),
        );
        const saving = yield* test.set("new").pipe(Effect.flip, Effect.forkChild);
        yield* test.firstRefusal;
        if (renames > 1) yield* TestClock.adjust("504 millis");
        const error = yield* Fiber.join(saving);
        assert.instanceOf(error, ServerSecretStore.SecretStorePersistError);
        assert.equal(test.renames(), renames);
        assert.equal(yield* test.stored, "old");
      }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect("ends with the last store or removal when an earlier store had to wait", () =>
    Effect.gen(function* () {
      for (const last of ["later", undefined]) {
        const { store, set, stored, firstRefusal } = yield* makeLockedStore("win32", ["EPERM"]);
        const earlier = yield* Effect.forkChild(set("earlier"));
        yield* firstRefusal;
        const later = yield* (last === undefined ? store.remove("sign-in") : set(last)).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        // Another secret does not wait for this one.
        yield* store.set("other", new Uint8Array([1]));
        yield* store.remove("other");
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(earlier);
        yield* Fiber.join(later);
        assert.equal(yield* stored, last);
      }
    }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect("leaves no temporary file when a store is interrupted while it waits", () =>
    Effect.gen(function* () {
      const { set, stored, firstRefusal } = yield* makeLockedStore("win32", ["EPERM"]);
      const saving = yield* Effect.forkChild(set("new"));
      yield* firstRefusal;
      yield* Fiber.interrupt(saving);
      assert.equal(yield* stored, "old");
      yield* set("next");
      assert.equal(yield* stored, "next");
    }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect("reuses an existing secret instead of regenerating it", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const first = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const second = yield* secretStore.getOrCreateRandom("session-signing-key", 32);

      assert.deepEqual(Array.from(second), Array.from(first));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("refuses a name that would leave the secrets directory", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      const value = new TextEncoder().encode("planted");
      for (const name of ["marker-x/../session-signing-key", "marker-x\\..\\session-signing-key"]) {
        for (const write of [secretStore.create, secretStore.set]) {
          assert.equal((yield* write(name, value).pipe(Effect.flip))._tag, "SecretStoreNameError");
        }
        assert.equal((yield* secretStore.get(name).pipe(Effect.flip))._tag, "SecretStoreNameError");
        assert.equal(
          (yield* secretStore.remove(name).pipe(Effect.flip))._tag,
          "SecretStoreNameError",
        );
      }
      assert.isTrue(Option.isNone(yield* secretStore.get("session-signing-key")));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("replaces an empty persisted secret with a fresh random one", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;
      yield* secretStore.set("session-signing-key", new Uint8Array());

      const secret = yield* secretStore.getOrCreateRandom("session-signing-key", 32);
      const persisted = yield* secretStore.get("session-signing-key");

      assert.equal(secret.byteLength, 32);
      assert.deepEqual(Array.from(Option.getOrThrow(persisted)), Array.from(secret));
    }).pipe(Effect.provide(layerServerSecretStore())),
  );

  it.effect("keeps the repaired secret when concurrent callers find it empty", () =>
    Effect.gen(function* () {
      const firstReturned = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const secretStore = yield* ServerSecretStore.ServerSecretStore;
        yield* secretStore.set("session-signing-key", new Uint8Array());
        const getOrCreate = secretStore
          .getOrCreateRandom("session-signing-key", 32)
          .pipe(Effect.tap(() => Deferred.succeed(firstReturned, void 0)));

        const [first, second] = yield* Effect.all([getOrCreate, getOrCreate], {
          concurrency: "unbounded",
        });
        const persisted = Option.getOrThrow(yield* secretStore.get("session-signing-key"));

        assert.deepEqual(Array.from(first), Array.from(persisted));
        assert.deepEqual(Array.from(second), Array.from(persisted));
      }).pipe(Effect.provide(layerConcurrentEmptyRepairSecretStore(firstReturned)));
    }),
  );

  it.effect("returns the persisted secret when concurrent creators race", () =>
    Effect.gen(function* () {
      const [storeA, storeB] = yield* makeSecretStores(2);

      const [first, second] = yield* Effect.all(
        [
          storeA!.getOrCreateRandom("session-signing-key", 32),
          storeB!.getOrCreateRandom("session-signing-key", 32),
        ],
        { concurrency: "unbounded" },
      );
      const persisted = yield* storeA!.get("session-signing-key");
      const persistedBytes = Option.getOrThrow(persisted);

      assert.deepEqual(Array.from(first), Array.from(persistedBytes));
      assert.deepEqual(Array.from(second), Array.from(persistedBytes));
    }).pipe(Effect.provide(layerConcurrentCreateContext())),
  );

  it.effect("gives every concurrent first caller one complete key across processes", () =>
    Effect.gen(function* () {
      const stores = yield* makeSecretStores(3);
      const callers = 24;

      const keys = yield* Effect.forEach(
        Array.from({ length: callers }, (_, index) => index),
        (index) =>
          realDelay(index % 8).pipe(
            Effect.andThen(
              stores[index % stores.length]!.getOrCreateRandom("asset-signing-key", 32),
            ),
          ),
        { concurrency: "unbounded" },
      );
      const persisted = Option.getOrThrow(yield* stores[0]!.get("asset-signing-key"));

      assert.strictEqual(persisted.length, 32);
      for (const key of keys) {
        assert.deepEqual(Array.from(key), Array.from(persisted));
      }
      const payload = "asset-claims";
      for (const [index, signer] of keys.entries()) {
        const verifier = keys[(index + 1) % keys.length]!;
        assert.strictEqual(
          yield* signPayload(payload, signer),
          yield* signPayload(payload, verifier),
        );
      }
      const later = yield* makeSecretStores(1);
      const reloaded = yield* later[0]!.getOrCreateRandom("asset-signing-key", 32);
      assert.strictEqual(
        yield* signPayload(payload, keys[0]!),
        yield* signPayload(payload, reloaded),
      );
    }).pipe(Effect.provide(layerSlowWriteContext())),
  );

  it.effect("shares one in-flight creation between concurrent callers in a process", () => {
    let reads = 0;
    const layerCountingFileSystem = Layer.effect(
      FileSystem.FileSystem,
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        return {
          ...fileSystem,
          readFile: (path) =>
            /[\\/]shared-key\.bin$/.test(String(path))
              ? Effect.suspend(() => {
                  reads += 1;
                  return fileSystem.readFile(path);
                })
              : fileSystem.readFile(path),
        } satisfies FileSystem.FileSystem;
      }),
    ).pipe(Layer.provide(NodeServices.layer));

    return Effect.gen(function* () {
      const [store] = yield* makeSecretStores(1);

      const keys = yield* Effect.all(
        Array.from({ length: 8 }, () => store!.getOrCreateRandom("shared-key", 32)),
        { concurrency: "unbounded" },
      );

      assert.strictEqual(reads, 1);
      for (const key of keys) {
        assert.deepEqual(Array.from(key), Array.from(keys[0]!));
      }
      const afterwards = yield* store!.getOrCreateRandom("shared-key", 32);
      assert.deepEqual(Array.from(afterwards), Array.from(keys[0]!));
      assert.strictEqual(reads, 2);
    }).pipe(Effect.provide(Layer.merge(layerServerConfig(), layerCountingFileSystem)));
  });

  it.effect("create still refuses to replace an existing secret", () =>
    Effect.gen(function* () {
      const [store] = yield* makeSecretStores(1);

      yield* store!.create("replay-marker", Uint8Array.from([1]));
      const error = yield* Effect.flip(store!.create("replay-marker", Uint8Array.from([2])));

      assert.isTrue(ServerSecretStore.isSecretAlreadyExistsError(error));
      assert.deepEqual(Array.from(Option.getOrThrow(yield* store!.get("replay-marker"))), [1]);
      const fileSystem = yield* FileSystem.FileSystem;
      const leftovers = (yield* fileSystem.readDirectory(store!.directory!)).filter((name) =>
        name.endsWith(".tmp"),
      );
      assert.deepEqual(leftovers, []);
    }).pipe(Effect.provide(layerServerConfig())),
  );

  it.effect("propagates read failures other than missing-file errors", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const error = yield* Effect.flip(secretStore.getOrCreateRandom("session-signing-key", 32));

      assert.instanceOf(error, ServerSecretStore.SecretStoreReadError);
      assert.include(error.message, "Failed to read secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
    }).pipe(Effect.provide(layerPermissionDeniedSecretStore())),
  );

  it.effect("propagates write failures instead of treating them as success", () =>
    Effect.gen(function* () {
      const secretStore = yield* ServerSecretStore.ServerSecretStore;

      const error = yield* Effect.flip(
        secretStore.set("session-signing-key", Uint8Array.from([1, 2, 3])),
      );

      assert.instanceOf(error, ServerSecretStore.SecretStorePersistError);
      assert.include(error.message, "Failed to persist secret session-signing-key.");
      assert.instanceOf(error.cause, PlatformError.PlatformError);
      assert.equal((error.cause as PlatformError.PlatformError).reason._tag, "PermissionDenied");
    }).pipe(Effect.provide(layerRenameFailureSecretStore())),
  );
});

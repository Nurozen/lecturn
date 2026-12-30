import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { pipe } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as MobileSecureStorage from "./mobile-secure-storage";

const AGENT_AWARENESS_DEVICE_ID_KEY = "lecturn.agent-awareness.device-id";
const ANALYTICS_DEVICE_ID_KEY = "lecturn.analytics.device-id";
const AGENT_AWARENESS_REGISTRATION_KEY = "lecturn.agent-awareness.registration";
const RECENT_THREAD_SHORTCUTS_KEY = "lecturn.recent-thread-shortcuts";
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export class MobileStorageDecodeError extends Schema.TaggedError<MobileStorageDecodeError>()(
  "MobileStorageDecodeError",
  {
    key: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode mobile storage value for key ${this.key}.`;
  }
}

export class MobileStorageEncodeError extends Schema.TaggedError<MobileStorageEncodeError>()(
  "MobileStorageEncodeError",
  {
    key: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to encode mobile storage value for key ${this.key}.`;
  }
}

export class MobileDeviceIdGenerationError extends Schema.TaggedError<MobileDeviceIdGenerationError>()(
  "MobileDeviceIdGenerationError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to generate the mobile agent-awareness device id.";
  }
}

export interface AgentAwarenessRegistrationRecord {
  readonly identity: string;
  readonly signature: string;
  readonly pushToStartToken?: string;
}

export interface AgentAwarenessRegistrationDocument {
  readonly version: 2;
  readonly records: Readonly<Record<string, AgentAwarenessRegistrationRecord>>;
}
/** Migration preserves the legacy record under its own identity, never the active account. */
export function decodeAgentAwarenessRegistrationDocument(
  value: unknown,
): AgentAwarenessRegistrationDocument {
  const valid = (entry: unknown): entry is AgentAwarenessRegistrationRecord =>
    typeof entry === "object" &&
    entry !== null &&
    "identity" in entry &&
    typeof entry.identity === "string" &&
    "signature" in entry &&
    typeof entry.signature === "string";
  if (valid(value)) return { version: 2, records: { [value.identity]: value } };
  if (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    value.version === 2 &&
    "records" in value &&
    typeof value.records === "object" &&
    value.records !== null
  ) {
    return {
      version: 2,
      records: Object.fromEntries(
        Object.entries(value.records).filter(
          ([id, entry]) => valid(entry) && entry.identity === id,
        ),
      ),
    };
  }
  return { version: 2, records: {} };
}

export interface RecentThreadShortcut {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
}

export class MobileStorage extends Context.Service<
  MobileStorage,
  {
    readonly loadOrCreateAgentAwarenessDeviceId: Effect.Effect<
      string,
      MobileSecureStorage.MobileSecureStorageError | MobileDeviceIdGenerationError
    >;
    /** Random and used only by analytics, so its hash links to nothing the relay stores. */
    readonly loadOrCreateAnalyticsDeviceId: Effect.Effect<
      string,
      MobileSecureStorage.MobileSecureStorageError | MobileDeviceIdGenerationError
    >;
    readonly loadAgentAwarenessDeviceId: Effect.Effect<
      string | null,
      MobileSecureStorage.MobileSecureStorageError
    >;
    readonly loadAgentAwarenessRegistrationRecord: (
      accountId?: string,
    ) => Effect.Effect<
      AgentAwarenessRegistrationRecord | null,
      MobileSecureStorage.MobileSecureStorageError
    >;
    readonly saveAgentAwarenessRegistrationRecord: (
      record: AgentAwarenessRegistrationRecord,
    ) => Effect.Effect<
      void,
      MobileSecureStorage.MobileSecureStorageError | MobileStorageEncodeError
    >;
    readonly clearAgentAwarenessRegistrationRecord: (
      accountId?: string,
    ) => Effect.Effect<
      void,
      MobileSecureStorage.MobileSecureStorageError | MobileStorageEncodeError
    >;
    readonly loadRecentThreadShortcuts: Effect.Effect<
      ReadonlyArray<RecentThreadShortcut>,
      MobileSecureStorage.MobileSecureStorageError
    >;
    readonly saveRecentThreadShortcuts: (
      threads: ReadonlyArray<RecentThreadShortcut>,
    ) => Effect.Effect<
      void,
      MobileSecureStorage.MobileSecureStorageError | MobileStorageEncodeError
    >;
  }
>()("@lecturn/mobile/persistence/mobile-storage/MobileStorage") {}

export const make = Effect.fn("MobileStorage.make")(function* () {
  const secureStorage = yield* MobileSecureStorage.MobileSecureStorage;
  const deviceIdLock = yield* Semaphore.make(1);

  const parseJson = <A>(key: string, raw: string): A | null => {
    if (!raw.trim()) return null;
    try {
      return JSON.parse(raw) as A;
    } catch (cause) {
      console.warn(
        "[mobile-storage] ignored invalid JSON",
        new MobileStorageDecodeError({ key, cause }),
      );
      return null;
    }
  };

  const readJson = Effect.fn("MobileStorage.readJson")(function* <A>(key: string) {
    const raw = (yield* secureStorage.getItem(key)) ?? "";
    return parseJson<A>(key, raw);
  });

  const writeJson = Effect.fn("MobileStorage.writeJson")(function* (key: string, value: unknown) {
    const encoded = yield* encodeJson(value).pipe(
      Effect.mapError((cause) => new MobileStorageEncodeError({ key, cause })),
    );
    yield* secureStorage.setItem(key, encoded);
  });

  const loadOrCreateRandomId = Effect.fn("MobileStorage.loadOrCreateRandomId")(function* (
    key: string,
  ) {
    const existing = yield* secureStorage.getItem(key);
    if (existing?.trim()) return existing;
    const created = yield* Effect.tryPromise({
      try: () => import("../lib/uuid").then(({ uuidv4 }) => uuidv4()),
      catch: (cause) => new MobileDeviceIdGenerationError({ cause }),
    });
    yield* secureStorage.setItem(key, created);
    return created;
  }, deviceIdLock.withPermits(1));
  const loadOrCreateAgentAwarenessDeviceId = loadOrCreateRandomId(AGENT_AWARENESS_DEVICE_ID_KEY);

  const loadAgentAwarenessDeviceId = secureStorage
    .getItem(AGENT_AWARENESS_DEVICE_ID_KEY)
    .pipe(Effect.map((existing) => (existing?.trim() ? existing : null)));

  const registrationLock = yield* Semaphore.make(1);
  const loadRegistrationDocument = readJson<unknown>(AGENT_AWARENESS_REGISTRATION_KEY).pipe(
    Effect.map(decodeAgentAwarenessRegistrationDocument),
  );
  const loadAgentAwarenessRegistrationRecord = Effect.fn(
    "MobileStorage.loadAgentAwarenessRegistrationRecord",
  )(function* (accountId?: string) {
    const document = yield* loadRegistrationDocument;
    return accountId === undefined
      ? (Object.values(document.records)[0] ?? null)
      : (document.records[accountId] ?? null);
  });
  const saveAgentAwarenessRegistrationRecord = Effect.fn(
    "MobileStorage.saveAgentAwarenessRegistrationRecord",
  )(function* (record: AgentAwarenessRegistrationRecord) {
    const document = yield* loadRegistrationDocument;
    yield* writeJson(AGENT_AWARENESS_REGISTRATION_KEY, {
      version: 2,
      records: { ...document.records, [record.identity]: record },
    });
  }, registrationLock.withPermits(1));
  const clearAgentAwarenessRegistrationRecord = Effect.fn(
    "MobileStorage.clearAgentAwarenessRegistrationRecord",
  )(function* (accountId?: string) {
    const document = yield* loadRegistrationDocument;
    const records = Object.fromEntries(
      Object.entries(document.records).filter(
        ([id]) => accountId !== undefined && id !== accountId,
      ),
    );
    yield* writeJson(AGENT_AWARENESS_REGISTRATION_KEY, { version: 2, records });
  }, registrationLock.withPermits(1));

  const loadRecentThreadShortcuts = readJson<{
    readonly threads?: ReadonlyArray<RecentThreadShortcut>;
  }>(RECENT_THREAD_SHORTCUTS_KEY).pipe(
    Effect.map((parsed) =>
      pipe(
        parsed?.threads ?? [],
        Arr.filter(
          (thread) =>
            typeof thread?.environmentId === "string" &&
            thread.environmentId.length > 0 &&
            typeof thread.threadId === "string" &&
            thread.threadId.length > 0 &&
            typeof thread.title === "string",
        ),
      ),
    ),
  );

  return MobileStorage.of({
    loadOrCreateAgentAwarenessDeviceId,
    loadOrCreateAnalyticsDeviceId: loadOrCreateRandomId(ANALYTICS_DEVICE_ID_KEY),
    loadAgentAwarenessDeviceId,
    loadAgentAwarenessRegistrationRecord,
    saveAgentAwarenessRegistrationRecord,
    clearAgentAwarenessRegistrationRecord,
    loadRecentThreadShortcuts,
    saveRecentThreadShortcuts: Effect.fn("MobileStorage.saveRecentThreadShortcuts")((threads) =>
      writeJson(RECENT_THREAD_SHORTCUTS_KEY, { threads }),
    ),
  });
});

export const layer = Layer.effect(MobileStorage, make());

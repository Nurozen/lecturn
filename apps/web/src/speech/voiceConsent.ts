import { type EnvironmentId, VoiceTranscriptionDestination } from "@lecturn/contracts";
import * as Schema from "effect/Schema";
import { randomUUID } from "../lib/utils";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";

// Separate keys: a stale window saving ordinary preferences must not restore either grant.
const AUDIO_KEY = "lecturn:voice-audio-grant:v1";
const CLEANUP_KEY = "lecturn:voice-cleanup-grant:v1";
const AudioGrant = Schema.NullOr(
  Schema.Struct({
    id: Schema.String,
    destination: VoiceTranscriptionDestination,
    // Lecturn: the Connect account that owned the environment when the grant was given.
    accountId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const CleanupGrant = Schema.NullOr(Schema.String);
const decodeAudioGrant = Schema.decodeSync(Schema.fromJsonString(AudioGrant));

export function useAudioGrant() {
  return useLocalStorage(AUDIO_KEY, null, AudioGrant)[0];
}

export function chooseAudioDestination(
  destination: VoiceTranscriptionDestination | null,
  accountId: string | null = null,
) {
  writeLocalStorageValue(
    AUDIO_KEY,
    destination && { id: randomUUID(), destination, accountId },
    null,
    AudioGrant,
  );
}

// Bind this recording to this act of consent, even if the user later reselects the same destination.
// Lecturn: each send also re-reads the environment's owner, so an account change refuses it at once.
export function bindAudioGrant(
  id: string,
  ownerOf: (environmentId: EnvironmentId) => string | null,
) {
  try {
    const raw = window.localStorage.getItem(AUDIO_KEY);
    const grant = raw ? decodeAudioGrant(raw) : null;
    if (!raw || grant?.id !== id) return () => false;
    return () => {
      try {
        return (
          window.localStorage.getItem(AUDIO_KEY) === raw &&
          ownerOf(grant.destination.environmentId) === (grant.accountId ?? null)
        );
      } catch {
        return false;
      }
    };
  } catch {
    return () => false;
  }
}

export function useCleanupGrant() {
  return useLocalStorage(CLEANUP_KEY, null, CleanupGrant)[0];
}
export function readCleanupGrant() {
  return readLocalStorageValue(CLEANUP_KEY, null, CleanupGrant);
}
export function chooseTranscriptCleanup(enabled: boolean) {
  writeLocalStorageValue(CLEANUP_KEY, enabled ? randomUUID() : null, null, CleanupGrant);
}

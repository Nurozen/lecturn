import { decodeSpeechPcmRequest } from "@lecturn/shared/speech";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  CloudSpeechApiKey,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  type EnvironmentSpeechModels,
  EnvironmentVoiceBodyLimit,
  SecretReference,
  SPEECH_MAX_OPTIONS_BYTES,
  requiredScopesForServerSettingsPatch,
  TextGenerationError,
} from "@lecturn/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import * as SpeechPostProcessing from "./postProcessing.ts";
import * as CloudSpeech from "./CloudSpeech.ts";
import * as SpeechService from "./SpeechService.ts";

const MAX_TRANSCRIBE_BODY_BYTES = SpeechService.MAX_SPEECH_BYTES + SPEECH_MAX_OPTIONS_BYTES + 4;
const parseAudio = Option.liftThrowable(decodeSpeechPcmRequest);
const isTextGenerationError = Schema.is(TextGenerationError);

// Lecturn ships cloud dictation off (`LECTURN_CLOUD_DICTATION`). Off, each cloud route answers 404
// before it reads a body or a saved key; transcribeCloud does so in its body-limit middleware,
// before the scope check the other three run first.
const cloudDictationOff = HttpServerResponse.empty({ status: 404 });
const cloudDictationEnabled = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  return config.cloudDictationEnabled === true;
});
const SetCloudKeyPayload = Schema.Struct({
  key: Schema.NullOr(Schema.Union([Schema.RedactedFromValue(CloudSpeechApiKey), SecretReference])),
});

// Runs before the payload is read, so a disabled cloud upload never reaches the body.
const bodyLimit = Layer.effect(
  EnvironmentVoiceBodyLimit,
  Effect.map(cloudDictationEnabled, (cloudEnabled) =>
    EnvironmentVoiceBodyLimit.of((effect, { endpoint }) =>
      Effect.gen(function* () {
        if (endpoint.identifier === "transcribeCloud" && !cloudEnabled) return cloudDictationOff;
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (Number(request.headers["content-length"]) > MAX_TRANSCRIBE_BODY_BYTES)
          return yield* failEnvironmentInvalidRequest("invalid_audio");
        return yield* effect.pipe(
          Effect.provideService(
            HttpServerRequest.MaxBodySize,
            ByteSize.bytes(MAX_TRANSCRIBE_BODY_BYTES),
          ),
        );
      }),
    ),
  ),
);

const mapSpeechError = <A, R>(effect: Effect.Effect<A, SpeechService.SpeechError, R>) =>
  effect.pipe(
    Effect.catchTags({
      SpeechInvalidAudioError: () => failEnvironmentInvalidRequest("invalid_audio"),
      SpeechUnsupportedPlatformError: () => failEnvironmentInvalidRequest("speech_unavailable"),
      SpeechBusyError: () => failEnvironmentInvalidRequest("speech_busy"),
      SpeechDownloadCancelledError: () => failEnvironmentInvalidRequest("speech_busy"),
      SpeechModelNotFoundError: () => failEnvironmentInvalidRequest("invalid_command"),
      SpeechOperationError: (error) => failEnvironmentInternal("internal_error", error),
    }),
  );

// A linked model's origin is a path on this machine; only filesystem readers may see it.
// Untraced: it runs inside each handler's own span.
const withoutHostPaths = Effect.fnUntraced(function* <Fields extends EnvironmentSpeechModels>({
  models,
  ...fields
}: Fields) {
  const session = yield* EnvironmentAuthenticatedPrincipal;
  return {
    ...fields,
    models: session.scopes.has(AuthFilesystemReadScope)
      ? models
      : models.map(({ linkedFrom: _, ...model }) => model),
  };
});

export const speechHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "voice",
  Effect.fnUntraced(function* (handlers) {
    const speech = yield* SpeechService.SpeechService;
    const cloud = yield* CloudSpeech.CloudSpeech;
    const postProcessing = yield* SpeechPostProcessing.SpeechPostProcessing;
    const cloudEnabled = yield* cloudDictationEnabled;
    const guard = Effect.fnUntraced(function* (
      endpoint: string,
      scope: AuthEnvironmentScope = AuthOrchestrationOperateScope,
    ) {
      yield* annotateEnvironmentRequest(endpoint);
      yield* requireEnvironmentScope(scope);
    });
    return (
      handlers
        .handle(
          "cloudKeys",
          Effect.fn("environment.voice.cloudKeys")(function* (args) {
            yield* guard(args.endpoint.name);
            if (!cloudEnabled) return cloudDictationOff;
            return yield* cloud.configured.pipe(
              Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
            );
          }),
        )
        // Raw, so a refused request never has its key decoded.
        .handleRaw(
          "setCloudKey",
          Effect.fn("environment.voice.setCloudKey")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            if (!cloudEnabled) return cloudDictationOff;
            const payload = yield* HttpServerRequest.schemaBodyJson(SetCloudKeyPayload).pipe(
              Effect.option,
            );
            if (Option.isNone(payload)) return HttpServerResponse.empty({ status: 400 });
            // The key is a setting, so saving it needs what the same settings patch would.
            const { key } = payload.value;
            const value = key === null || Redacted.isRedacted(key) ? "" : key;
            for (const scope of requiredScopesForServerSettingsPatch({
              cloudSpeechCredentials: { [args.params.provider]: value },
            })) {
              yield* requireEnvironmentScope(scope);
            }
            yield* cloud
              .setKey(args.params.provider, key)
              .pipe(Effect.catch((error) => failEnvironmentInternal("internal_error", error)));
            return HttpServerResponse.empty({ status: 204 });
          }),
        )
        .handle(
          "cloudModels",
          Effect.fn("environment.voice.cloudModels")(function* (args) {
            yield* guard(args.endpoint.name);
            if (!cloudEnabled) return cloudDictationOff;
            return { models: yield* cloud.models };
          }),
        )
        .handle(
          "transcribeCloud",
          Effect.fn("environment.voice.transcribeCloud")(function* (args) {
            yield* guard(args.endpoint.name);
            if (!cloudEnabled) return cloudDictationOff;
            const decoded = parseAudio(args.payload);
            if (Option.isNone(decoded))
              return yield* failEnvironmentInvalidRequest("invalid_audio");
            const text = yield* cloud
              .transcribe(
                args.params.provider,
                decoded.value.pcm,
                decoded.value.options,
                args.query.model,
              )
              .pipe(
                Effect.catchTags({
                  ServerSettingsError: (error) => failEnvironmentInternal("internal_error", error),
                  SpeechInvalidAudioError: () => failEnvironmentInvalidRequest("invalid_audio"),
                }),
              );
            return { text };
          }),
        )
        .handle(
          "status",
          Effect.fn("environment.voice.status")(function* (args) {
            yield* guard(args.endpoint.name);
            return yield* speech.status.pipe(mapSpeechError);
          }),
        )
        .handle(
          "prepareModel",
          Effect.fn("environment.voice.prepareModel")(function* (args) {
            yield* guard(args.endpoint.name);
            yield* speech.prepareModel.pipe(mapSpeechError);
          }),
        )
        .handle(
          "models",
          Effect.fn("environment.voice.models")(function* (args) {
            yield* guard(args.endpoint.name);
            return yield* speech
              .models(args.query.benchmarks === "1")
              .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
          }),
        )
        .handle(
          "downloadModel",
          Effect.fn("environment.voice.downloadModel")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            return yield* speech
              .downloadModel(args.payload.modelId)
              .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
          }),
        )
        .handle(
          "selectModel",
          Effect.fn("environment.voice.selectModel")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            return yield* speech
              .selectModel(args.payload.modelId)
              .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
          }),
        )
        .handle(
          "cancelModelDownload",
          Effect.fn("environment.voice.cancelModelDownload")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            return yield* speech
              .cancelDownload(args.payload.modelId)
              .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
          }),
        )
        .handle(
          "removeModel",
          Effect.fn("environment.voice.removeModel")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            return yield* speech
              .removeModel(args.payload.modelId)
              .pipe(mapSpeechError, Effect.flatMap(withoutHostPaths));
          }),
        )
        .handle(
          "linkModels",
          Effect.fn("environment.voice.linkModels")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            // The request names a path on this machine and the result reveals what is there.
            yield* requireEnvironmentScope(AuthFilesystemReadScope);
            return yield* speech.linkModels(args.payload.path).pipe(mapSpeechError);
          }),
        )
        .handle(
          "updateAcceleration",
          Effect.fn("environment.voice.updateAcceleration")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            return yield* speech.updateAcceleration(args.payload.acceleration).pipe(mapSpeechError);
          }),
        )
        .handle(
          "updateModelUnloadTimeout",
          Effect.fn("environment.voice.updateModelUnloadTimeout")(function* (args) {
            yield* guard(args.endpoint.name, AuthSettingsWriteScope);
            return yield* speech
              .updateModelUnloadTimeout(args.payload.timeout)
              .pipe(mapSpeechError);
          }),
        )
        .handle(
          "transcribe",
          Effect.fn("environment.voice.transcribe")(function* (args) {
            yield* guard(args.endpoint.name);
            const decoded = parseAudio(args.payload);
            if (Option.isNone(decoded))
              return yield* failEnvironmentInvalidRequest("invalid_audio");
            const text = yield* speech
              .transcribe(decoded.value.pcm, decoded.value.options)
              .pipe(mapSpeechError);
            return { text };
          }),
        )
        .handle(
          "postProcess",
          Effect.fn("environment.voice.postProcess")(function* (args) {
            yield* guard(args.endpoint.name);
            return yield* postProcessing
              .process(args.payload)
              .pipe(
                Effect.catch((error) =>
                  failEnvironmentInternal(
                    "internal_error",
                    error,
                    isTextGenerationError(error.cause) ? error.cause.detail : undefined,
                  ),
                ),
              );
          }),
        )
    );
  }),
).pipe(Layer.provide(bodyLimit), Layer.provide(SpeechPostProcessing.layer));

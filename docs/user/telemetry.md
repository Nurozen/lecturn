# Product usage data

The Lecturn server sends product usage events to PostHog, associated with a hashed random identifier
for the installation. To count how many installations one person uses, the server also sends a hashed
identifier for your Lecturn Connect account when you are signed in to one, and a random identifier for
each device that connects. Events include the provider, model, reasoning effort, permission mode, turn
and request results, duration, release channel, and token counts when available. Child-agent token
counts are reported separately from the main agent's. Models from a provider's catalog are reported by
name, even when a custom endpoint serves them. Any other model, such as a local or fine-tuned one, is
reported only as a custom model of that provider.

Official releases include the key these events are sent with. A server you build yourself has no
key and sends no product events unless you set `LECTURN_POSTHOG_KEY`.

Product events do not include prompts, responses, file contents, authentication tokens, conversation IDs,
raw provider events, child-agent output, or identifiers from your provider accounts.

## Relay connection diagnostics

Lecturn sends relay connection traces to Axiom to diagnose Lecturn Connect connectivity. These are
separate from product events. Traces carry connection timings, request paths, environment and
thread identifiers, and error types. They omit machine addresses, query strings, log lines,
error messages, and stack frames.

To disable product events and relay tracing from the server, set
`LECTURN_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` in its environment before starting it.
`DO_NOT_TRACK=1` wins over `LECTURN_TELEMETRY_ENABLED=true`. Relay tracing also stops
when `LECTURN_OTEL_SDK_DISABLED` or `OTEL_SDK_DISABLED` turns OpenTelemetry export off.

On a CI runner, the server sends no product events or relay traces by default. It treats a run as
CI when a common CI variable is set, such as `CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, or `JENKINS_URL`.
`CI=false` and `CI=0` do not count. To send them from CI anyway, set
`LECTURN_TELEMETRY_ENABLED=true`.

An administrator can turn product events and relay tracing off in the server and desktop app with
a [managed policy](./managed-policy.md#other-capabilities). This does not control traces sent by
the hosted web app or mobile clients.

The desktop app reads `LECTURN_TELEMETRY_ENABLED` and `DO_NOT_TRACK` from your shell profile (for example `~/.zshrc`) on macOS and
Linux, so export them there and restart the app. On Windows, set them as user environment variables.

A browser opened from a Lecturn server sends relay traces only while connected and allowed by that
server's policy. The hosted web app sends relay traces when configured and has no tracing toggle.

## Mobile app diagnostics

Crash reporting is not switched on yet. Until maintainers enable it on the relay
(`MOBILE_TELEMETRY_ENABLED`, see
[Enabling mobile telemetry](../operations/05_relay-observability.md#enabling-mobile-telemetry)), the
relay turns reports away unread and the app discards them, so nothing is stored.

Once it is on, when the iOS or Android app crashes or hits an error, it sends a report to Lecturn:
the error message, the stack trace, the app version, and the device model and OS version. Each
launch also sends startup timings, and every report carries a random ID for the install. Reports go
through the Lecturn Connect relay to Axiom. They do not include your threads, prompts, or
connection details, but an error message can quote a value the app was handling.

To stop sending them, turn off **Send crash reports** in **Settings > About Lecturn > Diagnostics**.

The mobile app also sends relay connection traces when its build has tracing configured. These
carry an identifier for the current app session. To stop them, turn off **Send connection traces**
in **Settings > About Lecturn > Diagnostics**, or on the Lecturn Connect setup sheet shown after you
sign in. This is separate from crash reports. Server environment variables and managed policy do
not disable mobile tracing.

## Agent activity for mobile notifications

When **Publish agent activity** is enabled on a host, it sends project and thread titles, model
names, activity status, and environment and thread identifiers to the Lecturn Connect relay for
[mobile notifications and live activities](./mobile-notifications.md). This is separate from
product events and relay diagnostics. The telemetry opt-out does not disable it.

To stop publishing, turn off **Publish agent activity** under **Settings > Relay** on
the host. Turning off notifications on a phone controls that phone's alerts, not the host's
publishing setting.

## Export diagnostics to your own receiver

To send traces, metrics, or logs to an OpenTelemetry receiver, open
**Settings > Maintenance > Diagnostics**, select an environment, and enter each signal's OTLP HTTP
endpoint under **OpenTelemetry export** (for example `http://localhost:4318/v1/traces`). Save, then
restart that environment's server. The receiver must be reachable from the server's machine.
**Test** sends an empty export from the server to check an endpoint before or after you save it;
saved endpoints are checked when the section opens. Checks send authentication headers only to
the signal's currently running endpoint and do not follow redirects. To check a new endpoint
that requires authentication, save it and restart the server first.

`LECTURN_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` environment variables override the saved
settings. An overridden signal shows **Set by environment** and names the variable that set it, and its
**Test** checks the running endpoint instead of the field. For endpoints saved here or set with `LECTURN_OTLP_*_URL`, set `LECTURN_OTLP_HEADERS` for
receivers that need authentication and `LECTURN_OTLP_PROTOCOL=http/protobuf` for receivers that do
not accept JSON. An endpoint set with `OTEL_EXPORTER_OTLP_*` takes its headers and protocol from
`OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_PROTOCOL` instead.

# Product usage data

The Lecturn server sends product usage events to PostHog, associated with a hashed account or
installation identifier. To count how many installations one person uses, the server also sends
hashed account identifiers: your Lecturn Connect account, your OpenAI and Claude accounts when you
are signed in, and a random identifier for each device that connects. Events include the provider,
model, reasoning effort, permission mode, turn and request results, duration, release channel, and
token counts when available. Child-agent token counts are reported separately from the main
agent's. Model names are sent only when they appear in a provider's public model list.

Official releases include the key these events are sent with. A server you build yourself has no
key and sends no product events unless you set `LECTURN_POSTHOG_KEY`.

Product events do not include prompts, responses, file contents, authentication tokens, conversation IDs,
raw provider events, or child-agent output.

## Relay connection diagnostics

Lecturn sends relay connection traces to Axiom to diagnose Lecturn Connect connectivity. These are
separate from product events. Depending on the client version, traces can include connection
timings, environment identifiers and the connected machine's name. Failed spans can include error
messages and stack traces; error text can quote a value the app was handling.

To disable product events and relay tracing from the server, set
`LECTURN_TELEMETRY_ENABLED=false` in its environment before starting it. Relay tracing also stops
when `LECTURN_OTEL_SDK_DISABLED` or `OTEL_SDK_DISABLED` turns OpenTelemetry export off.

An administrator can turn product events and relay tracing off in the server and desktop app with
a [managed policy](./managed-policy.md#other-capabilities). This does not control traces sent by
separate browser or mobile clients.

The desktop app reads `LECTURN_TELEMETRY_ENABLED` from your shell profile (for example `~/.zshrc`) on macOS and
Linux, so export it there and restart the app. On Windows, set it as a user environment variable.

The web app in a browser, including one the `lecturn` CLI opens, does not read these environment
variables. When its build has relay tracing configured, it sends its own connection traces even
if the server has opted out. The browser app has no relay tracing toggle.

## Mobile app diagnostics

Crash reporting is not switched on yet. Until maintainers enable it on the relay
(`MOBILE_TELEMETRY_ENABLED`, see
[Enabling mobile telemetry](../operations/relay-observability.md#enabling-mobile-telemetry)), the
relay turns reports away unread and the app discards them, so nothing is stored.

Once it is on, when the iOS or Android app crashes or hits an error, it sends a report to Lecturn:
the error message, the stack trace, the app version, and the device model and OS version. Each
launch also sends startup timings, and every report carries a random ID for the install. Reports go
through the Lecturn Connect relay to Axiom. They do not include your threads, prompts, or
connection details, but an error message can quote a value the app was handling.

To stop sending them, turn off **Send crash reports** in **Settings > About Lecturn > Diagnostics**.

The mobile app also sends relay connection traces when its build has tracing configured. These
carry an identifier for the current app session. **Send crash reports** does not control these
traces, and the mobile app has no separate relay tracing toggle. Server environment variables and
managed policy do not disable mobile tracing.

## Agent activity for mobile notifications

When **Publish agent activity** is enabled on a host, it sends project and thread titles, model
names, activity status, and environment and thread identifiers to the Lecturn Connect relay for
[mobile notifications and live activities](./mobile-notifications.md). This is separate from
product events and relay diagnostics. The telemetry opt-out does not disable it.

To stop publishing, turn off **Publish agent activity** under **Settings > Sharing & access** on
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

# Install Lecturn

Lecturn runs coding agents on your computer and lets you control them from its
desktop, web, or mobile app. Set up the machine where the agents will work first.

## Requirements

`npx lecturn` needs Node.js 22.16+ (22.x), 23.11+ (23.x), or 24.10 and later.
The native desktop app and its WSL backends include their own server runtime. SSH
hosts on Apple Silicon macOS or Linux x64 need no Node.js; other SSH hosts need a
compatible Node.js and npm.

You need an installed, authenticated provider before starting a thread. You can
launch Lecturn and configure providers afterwards.

## Choose an installation

Start with the [Lecturn installation guide](./lecturn-installation.md) for desktop downloads,
mobile access, and runtime distribution.

## Command line

The standalone CLI command is `lecturn`. To run it without installing (needs
Node.js, see [Requirements](#requirements)):

```bash
npx lecturn@latest
```

To install the self-contained CLI without Node.js, run:

```bash
curl -fsSL https://raw.githubusercontent.com/Nurozen/lecturn/main/scripts/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Nurozen/lecturn/main/scripts/install.ps1 | iex
```

The script downloads the executable from a Lecturn release. It puts the `lecturn`
command in `~/.local/bin`. If that folder is not on your `PATH` yet, the installer says so
and, for zsh, bash on Linux, and fish, prints a command to add it. On Windows,
`lecturn` works in the same PowerShell window right away; add the folder to your
`PATH` for new windows. If a `lecturn` that the installer or the desktop app did
not create is already there, it leaves that one alone and stops. Set
`LECTURN_CHANNEL=nightly` to install the nightly train, or `LECTURN_VERSION` to
pin an exact version. The executable is built for Apple Silicon Macs, Linux x64,
and Windows x64; on other platforms the script tells you to use `npx lecturn`
instead.

| Task                                  | Command                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| Start the server and open the web app | `lecturn`                                                                    |
| Start the server without a browser    | `lecturn serve`                                                              |
| Use it from your other devices        | `lecturn up` ([details](./remote-access.md))                                 |
| Keep it running in the background     | `lecturn service install` ([details](./background-service.md))               |
| Move to the newest release            | `lecturn update`                                                             |
| Reclaim database space                | `lecturn doctor` ([details](./background-service.md#reclaim-database-space)) |
| Remove it again                       | `lecturn uninstall`                                                          |

Run `lecturn help` or `lecturn --help` for the full reference. To start in a new
working directory, use an explicit path such as `lecturn ./my-project`. A bare
directory name is accepted only if it already exists.

If `lecturn` or `lecturn start` reports an already running server, run the `lecturn pair`
command it names and open the pairing URL to connect to that server. Stop it
before starting a replacement, or use a different `--base-dir` for an
independent server.

With `npx`, run the same commands as `npx lecturn@latest <command>`. `npx lecturn`
always runs the version npm picked, even when a `lecturn` is installed. Service
installation, `lecturn update`, and installing the `lecturn` command from `npx`
stay unavailable until a Lecturn runtime is published; see
[Running in the background](./background-service.md).

### Intel Macs

There is no `lecturn` executable for Intel Macs (the desktop app is available)
because Node cannot produce a single executable there. Use `npx lecturn`, or
build a server from source with `vp`, which provides the Node version it needs (see
[Vite+](https://viteplus.dev/guide/)):

```bash
git clone https://github.com/Nurozen/lecturn
cd lecturn && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

`lecturn update` and the background service do not apply to a server run this
way; update it with `git pull` and a rebuild.

## Desktop app

Download a Lecturn installer from [GitHub Releases](https://github.com/Nurozen/lecturn/releases).

### Linux

Linux downloads are built for x86_64. To launch an AppImage, open a terminal in its download
folder. Replace `Lecturn.AppImage` below with the exact filename you downloaded:

```bash
chmod +x ./Lecturn.AppImage
./Lecturn.AppImage
```

On Debian or Ubuntu, install the `.deb` with `sudo apt install ./Lecturn-*.deb`. The `.deb`
updates itself like the other desktop builds. It asks for your password to install each update. If
your desktop has no password prompt, the update fails. Download the new `.deb` and install it the
same way.

### The `lecturn` command

The desktop app includes the `lecturn` command-line tool. A new install sets it up
on first launch; after an update, or any time, choose **Install** next to
**lecturn command** in **Settings → About**. On macOS and Linux it adds a `lecturn` link
in `~/.local/bin` (or `~/bin`); on Windows it adds the app's command folder to
your `PATH`. Open a new terminal afterwards. If the folder is not on your
`PATH`, **Add to PATH** on the Welcome page or in **Settings → About** adds one
line to your shell's startup file. **Remove** takes it off, and the app does not
add it again. If you already have another `lecturn`, it stays as it is.

### Windows Subsystem for Linux

Choose a WSL distro in **Settings → Sharing & access** to run agents and projects
there. Install the provider CLIs inside that distro. Lecturn installs its own
server runtime there automatically; the first launch after an app update can
take longer.

### Open a project from a terminal

With the desktop app already running on the same machine:

```bash
lecturn app
```

This opens a new thread for the current directory, adding the project if needed.
Pass a path, such as `lecturn app ../my-project`, to open another directory. It requires
the desktop app, so a standalone server or an SSH session is not enough. If the
command cannot reach the app, start or update the desktop app and try again.

### Drop a folder on the sidebar

Drag one or more folders from Finder, Explorer, or your file manager onto the
sidebar. Each one opens as a project on this computer, the same as `lecturn app`.
Files dropped on a thread still attach to that thread. Browsers do not share
folder paths, so in the web app use **Add project** instead.

## Mobile app

The phone connects to a server on another machine. See the
[Lecturn installation guide](./lecturn-installation.md#iphone-and-ipad) for how to get the mobile app, then follow
[remote access](./remote-access.md) to link it through Lecturn Connect or a pairing URL.

If the app crashes during launch, open Settings → Diagnostics on the next launch
that succeeds. It lists startup crashes from the last 7 days with the error and
component stack that store crash reports leave out. Copy the report and paste it
into a GitHub issue. Error messages can quote values from the app, so read it over
before sharing.

## Providers

Open **Settings → Providers** in the web or desktop app, select the environment,
and enable the provider you want. Installation, login, and configuration belong
to that environment's machine, even when you connect from a phone or another
computer.

| Provider            | Install and authenticate                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex               | [Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. |
| Claude              | Install [Claude Code](https://claude.com/product/claude-code), then run `claude auth login`.                                                              |
| Cursor              | Install [Cursor CLI](https://cursor.com/cli), then run `agent login`.                                                                                     |
| Grok Build          | Install [Grok Build CLI](https://x.ai/cli), then run `grok login`.                                                                                        |
| GitHub Copilot      | Install [GitHub Copilot CLI](https://github.com/features/copilot/cli), then run `copilot login`.                                                          |
| Kiro                | Install [Kiro CLI](https://kiro.dev/docs/cli/), then run `kiro-cli login`.                                                                                |
| OpenCode            | Install [OpenCode](https://opencode.ai), then run `opencode auth login`.                                                                                  |
| Antigravity         | Install and sign in with Google from Lecturn's provider settings.                                                                                         |
| Pi                  | Install [Pi](./providers-pi.md#set-up-pi) with Node.js 22.19 or newer, then run `pi` and `/login`.                                                        |
| Muse Code           | Install [Muse Code](https://dev.meta.ai/docs/muse-code) on the server, run `muse login`, then enable it in Settings → Providers.                          |
| fx                  | Install [fx](https://fx.sh) with `curl -fsSL https://fx.sh/setup.sh \| bash`, then run `fx login`.                                                        |
| ACP Registry agents | Add other [ACP agents](./providers-acp.md#add-an-agent) from **Settings → Providers → Add provider → Show more**.                                         |

Provider CLIs must be on the server's `PATH`. If Lecturn cannot find one, set its
**Binary path** in provider settings, especially when using a version manager.
Cursor's executable is `cursor-agent`, although its login command is
`agent login`. Codex connected through ChatGPT and Antigravity can use their
managed runtimes without a `PATH` entry.

On macOS, Lecturn opens while it loads your shell environment and detects providers in the
background. Progress appears in the bottom-right corner; settings and navigation remain usable.
Shell loading and provider detection each allow up to 15 seconds. If detection times out, the
indicator turns grey with a retry button and a link to that provider's settings. Lecturn also
retries on its own, waiting a little longer each time (up to a minute), so detection recovers
once a busy machine frees up. A provider that was already detected stays usable through one
slow background check. You can retry without restarting, or configure an explicit
executable path to bypass shell discovery. New turns wait for their provider to be ready;
existing running turns continue. Brief connection interruptions do not restart provider
detection. The progress indicator is hidden while an environment is disconnected and resumes
from its current status after reconnecting.

If a provider cannot start, use the recovery panel to retry or open settings. **Show details**
keeps the technical error available for troubleshooting.

GitHub Copilot needs a Copilot subscription. See [GitHub Copilot](./providers-copilot.md) for
install options, token sign-in, and organization policy.

Lecturn warns when a provider version has known compatibility problems with your
release. Check **Settings → Providers** on that environment for the recommended
version or range. When its package manager supports installing a specific version,
you can install the recommendation there. Otherwise use the provider's installer
on the environment's machine. An unlisted version is unverified.

When a provider CLI is behind its latest release, its provider card shows the
available version. **Update now** runs the installer that owns the CLI
(Homebrew, mise, or a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or
the CLI's own update command when Lecturn cannot tell. Claude, Codex, and
OpenCode installs Lecturn cannot identify stay manual: update them through the
installer you used. Lecturn runs `mise upgrade`
only for a tool your mise config requests as `latest` when the provider's binary
path is a mise shim or under the tool's `installs/<tool>/latest` link; update a
pinned version, or a path into one version's directory, through mise yourself.
Update a CLI installed with Nix through Nix.
Cursor and Antigravity update with Lecturn. Homebrew and Chocolatey installs
compare against the version their package manager offers, which can trail the
npm release; update Claude installed with Chocolatey through Chocolatey.

The managed runtimes for Antigravity and for Codex connected through ChatGPT
first install the release Lecturn tested. When Lecturn finds a newer compatible
release, their setup in **Settings → Providers** offers an update.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, Lecturn does not display
their original values.

For provider-specific setup and accounts, see [Codex](./providers-codex.md),
[Claude](./providers-claude.md), [OpenCode](./providers-opencode.md),
[GitHub Copilot](./providers-copilot.md), [Antigravity](./providers-antigravity.md),
[Kiro](./providers-kiro.md), [Pi](./providers-pi.md), [Muse Code](./providers-muse.md),
[fx](./providers-fx.md), and [ACP Registry agents](./providers-acp.md).

### Provider check timeouts

If a provider works in its CLI but Lecturn reports a timeout while checking it,
allow more time in the Lecturn server's environment. For example, give Codex and
Claude readiness checks 60 seconds:

```bash
LECTURN_CODEX_PROBE_TIMEOUT_MS=60000 LECTURN_CLAUDE_PROBE_TIMEOUT_MS=60000 lecturn serve
```

For a remote environment, set these on the machine running the Lecturn server.
Keep them in your launcher or service configuration to retain them across
updates, then restart the server. For systemd, add
`Environment=LECTURN_CODEX_PROBE_TIMEOUT_MS=60000` under `[Service]` in a service
override, reload systemd, and restart the service. Provider instances can also
set their own overrides in Settings → Providers.

Each variable extends that provider's readiness-probe deadlines; a phase whose
default is already longer keeps its default. Providers with several phases can
take longer than one deadline in total. Values must be whole milliseconds no
greater than 2147483647; unset or invalid values keep the defaults.

| Provider            | Environment variable                    |
| ------------------- | --------------------------------------- |
| Codex               | `LECTURN_CODEX_PROBE_TIMEOUT_MS`        |
| Claude              | `LECTURN_CLAUDE_PROBE_TIMEOUT_MS`       |
| Cursor              | `LECTURN_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity         | `LECTURN_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Grok                | `LECTURN_GROK_PROBE_TIMEOUT_MS`         |
| Kiro                | `LECTURN_KIRO_PROBE_TIMEOUT_MS`         |
| fx                  | `LECTURN_FX_PROBE_TIMEOUT_MS`           |
| Pi                  | `LECTURN_PI_PROBE_TIMEOUT_MS`           |
| Muse Code           | `LECTURN_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode            | `LECTURN_OPENCODE_PROBE_TIMEOUT_MS`     |
| GitHub Copilot      | `LECTURN_COPILOT_PROBE_TIMEOUT_MS`      |
| ACP Registry agents | `LECTURN_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

Longer deadlines also take longer to report a stalled check. These overrides
cover readiness and discovery, including OpenCode server startup. Usage and
config enrichment retain their own shorter limits. Turn execution, package
installation, update checks, and shutdown limits keep their existing behavior.

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a host available.
- [Updating Lecturn](./updating.md): update the app and connected servers.
- [Managed policy](./managed-policy.md): configure Lecturn for everyone on a machine.

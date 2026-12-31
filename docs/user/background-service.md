# Running Lecturn in the background

On Linux, macOS, and Windows, Lecturn can run as a service for your user so you
do not need to keep a terminal open.

## Manage the service

Install the `lecturn` CLI first ([Install Lecturn](./install.md#command-line)),
then run these commands on the machine that will host Lecturn:

| Task                                  | Command                     |
| ------------------------------------- | --------------------------- |
| Set up access from your other devices | `lecturn up`                |
| See how your other devices reach it   | `lecturn status`            |
| Install and start                     | `lecturn service install`   |
| Inspect status and log location       | `lecturn service status`    |
| Move to a newer release               | `lecturn update`            |
| Restart                               | `lecturn service restart`   |
| Stop and remove from startup          | `lecturn service uninstall` |

Without an installed `lecturn`, run the same commands through
`npx lecturn@latest`, for example `npx lecturn@latest service install`.

The service never writes a pairing code to its log. To connect a device, run
`lecturn pair` on the host, or `lecturn up` to set up access from your other devices.

Uninstalling the service leaves your projects, threads, and settings intact.
Running `lecturn service install` again repairs a service that `lecturn service status`
reports as broken.

Service installation and updates run the service from a self-contained Lecturn
runtime downloaded from a Lecturn release, so the service does not depend on
Node.js or npm. They are unavailable until a Lecturn runtime is published: until
then `service install` and `lecturn update` stop with an explanation. Use the
Lecturn desktop app to host Lecturn Connect in the meantime.

## Self-contained CLI

The [install script](./install.md#command-line) places a self-contained
`lecturn` in `~/.local/bin`. It follows the stable train by default; set
`LECTURN_CHANNEL=nightly` for nightlies, `LECTURN_VERSION` to pin an exact
version, or `LECTURN_RELEASE_BASE_URL` to download from a mirror.

`lecturn update` downloads the newest release on your channel and switches
`lecturn` and the service to it. It is unavailable until Lecturn publishes
standalone CLI release archives; update through the Lecturn desktop app or your
package manager instead. Once available, restarting interrupts running agent
turns, terminals, and remote clients, so it asks first; answer no and the
service keeps running the old version until you run `lecturn service restart`.
Pass `--yes` from a script. A server you started by hand is left running; stop
and start it again to pick up the new version. Wait for any remote update
already in progress before updating; to match a remote client's version, follow
[Updating Lecturn](./updating.md).

Pass an exact version to pin one, `--channel` to switch between stable and
nightly, or `--allow-downgrade` to move backwards.

`lecturn uninstall` removes the background service, the `lecturn` launcher, and
the downloaded versions under `~/.lecturn/runtime` after showing you the list
and asking once. Your projects, threads, and settings under
`~/.lecturn/userdata` are kept, along with `service.env` under Lecturn home.
Pass `--yes` from a script.

## Local network access

A new service answers only on this machine. Other devices reach it through
Lecturn Connect, or directly once you choose the local network in `lecturn up` (or run
`lecturn up --lan`, which sets `LECTURN_LAN=true` in `service.env`). It then listens on
your local network and Tailscale addresses, so the desktop and mobile apps on
the same network connect directly instead of through Lecturn Connect. It still does
not answer on public addresses. Anyone on the same network can reach the port,
so a pairing code is all that keeps them out. The hosted web app at lecturn.cloudgatherer.net
stays on Lecturn Connect, because browsers block plain HTTP from an HTTPS page.

A service installed before `LECTURN_LAN` existed keeps listening on the local
network. `lecturn status` says so, and `lecturn up --no-lan` turns it off. Any
`LECTURN_HOST` value replaces this setting.

## Configure the service environment

Put custom environment variables in `service.env` under the service's Lecturn
home directory, normally `~/.lecturn/service.env`. This file survives service
installation and updates. For example:

```dotenv
LECTURN_PORT=3773
LECTURN_HOST=127.0.0.1
```

Use `KEY=VALUE` entries, quoting values that contain spaces or `#`. Values are
literal: shell commands and variable expansion are not evaluated. Entries
override the inherited service environment, except for `PATH`, `LECTURN_HOME`,
`LECTURN_BOOT_SERVICE_UNIT`, and `LECTURN_SERVICE_LAUNCHER_CONTEXT` (including
case variants).

Run `lecturn service restart` after changing the file. Changes apply when the
service starts again; switching the server version alone keeps the current
values. For a service installed before env-file support, run
`lecturn service install` once with an up-to-date CLI.
A missing file is ignored; other read failures stop service startup.
If the file contains credentials, restrict access to that file with `chmod 600`
(for the default Lecturn home, `chmod 600 ~/.lecturn/service.env`).

## Platform support

Linux needs systemd user services. Setup enables lingering so Lecturn starts at
boot and keeps running after logout. If this needs administrator permission,
setup prints a recovery command before changing the service.

macOS starts the service when you log in and stops it when you log out. Keep the
Mac logged in and awake for unattended remote access. Installing over SSH while
nobody is logged in at the Mac's screen can fail at the final start step; the
service is still installed and will start at the next login.

Windows starts the service when you log in and stops it when you sign out. It
runs without a window as the `lecturn-<domain>-<user name>` task in Task Scheduler, and Task
Scheduler starts it again within a minute if it exits. Lock the screen instead
of signing out, and keep the PC awake, for unattended remote access. Installing
over SSH while nobody is signed in at the PC can fail at the final start step;
the service is still installed and will start at the next sign-in.

`lecturn up` installs the service when you set up Lecturn Connect, but the two are managed
separately. Signing out of Lecturn Connect does not stop or uninstall the service.

## Keep the computer awake while agents work

Lecturn stops the computer from going to sleep on its own while an agent is working, on battery as
well as on mains power. The display can still turn off. The computer can sleep again about a minute
after the agents finish or wait for you, for example for an approval or an answer. An agent whose
provider hangs counts as working and keeps the computer awake until you stop it.

You can still put the computer to sleep yourself or close the laptop lid. On Linux this needs
`systemd-inhibit`, and a desktop with its own sleep timer may not follow it.

This is on by default and also works when Lecturn does not run as a service. To turn it off for an
environment, use **Settings → Maintenance → Keep awake while agents work**.

## Keep the server responsive when agents use all memory

On Linux, agents already run with lower priority than the server. When they
fill the machine's memory, though, the kernel may still slow down or stop the
server, because only an administrator can reserve memory for it. Run, as your
normal user:

```sh
lecturn service protect
```

It shows the system settings it will change, asks before applying them, and
then asks for your sudo password. If the machine runs Tailscale or SSH, it
also offers to protect them, so you can still reach the machine. Memory
protection takes effect at once. The server's protection from the kernel's
out-of-memory killer takes effect after `lecturn service restart`. `lecturn service status` reports whether
the protection is in place, and `lecturn service protect --undo` removes it.

## Troubleshooting

Start with `lecturn service status` on the host. It prints the log path and, on Linux,
checks whether the installed service is running, enabled, and allowed to survive
logout.

If it stops when your SSH session closes, check for `linger-disabled`. An
administrator can enable lingering with:

```sh
sudo loginctl enable-linger "$(id -un)"
```

Over SSH, allow sudo to prompt:

```sh
ssh -t your-server 'sudo loginctl enable-linger "$(id -un)"'
```

Then retry service setup as your normal user. Run only the `loginctl` command
with sudo; running Lecturn as root creates a separate installation and Connect
identity. Without administrator access, run `lecturn serve` in a terminal and keep
that session open.

| Status problem                          | Next step                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `linger-unavailable`                    | Run `loginctl show-user "$(id -un)" --property=Linger` and check that systemd-logind is available.                             |
| `user-manager-unavailable`              | Run `systemctl --user status` in a login session for the service user; check your distribution's systemd user-session support. |
| `service-disabled` or `service-stopped` | Read the log and, on Linux, `systemctl --user status lecturn.service`, then use the repair command printed by Lecturn.         |
| `restart-pending`                       | A newer version is installed but the service still runs the previous one. Run `lecturn service restart`.                       |

On macOS, check **System Settings → General → Login Items** if the service no
longer starts at login. If agent work cannot access Desktop, Documents, or
Downloads, it may need Full Disk Access for the `lecturn` executable listed in
`ProgramArguments` in
`~/Library/LaunchAgents/com.cloudgatherer.lecturn.service.plist`.

For failures after signing in to Lecturn Connect, see
[connection troubleshooting](./lecturn-connect-troubleshooting.md).

## Reclaim database space

Lecturn removes superseded internal history on its own while it runs; your
conversations are kept. Setting `LECTURN_PRUNE_COVERED_EVENTS=true` in the
server's environment (`lecturn doctor` reads it too) also removes applied
internal history older than a day. That cannot be undone: an older Lecturn
release opened on the same database can replay incomplete history to
reconnecting clients. Databases created before this shrank automatically
still hold the freed space on disk until a one-time offline repair returns it
and turns on automatic shrinking. Settings > Maintenance (web and desktop) or
Settings > Maintenance (mobile) suggests the repair when at least 1 GiB can be
reclaimed.

When the desktop app or the background service runs Lecturn on that machine,
select **Reclaim** in Settings on web or desktop. Lecturn checks for free disk
space, then stops, repairs the database, and starts again. It is offline while
the repair runs, and running agents stop. If the repair fails, Settings shows
why.

In other cases, such as a server you started by hand, run `lecturn doctor` on the
machine that hosts the environment. It reports the database size and the
space it can reclaim, then asks which repairs to run;
pass `--fix` to run the recommended ones without a prompt (for scripts), or
`--dry-run` to only report. An installed background service for the same data
directory is stopped for the repair and started again afterwards, also when
the repair fails. Quit a server you started by hand, or the desktop app, first:
the repair refuses to touch a database that is in use, and names the server
process that holds it when it can tell. While the repair runs, a server started
for the same data directory, for example by a desktop app connecting over SSH,
is refused until the repair ends. Use `--base-dir` for a different data
directory.

The repair's time grows with the size of the whole database, not only the
space it reclaims, and can exceed an hour on a large database or a slow disk;
`lecturn doctor` shows each step as it runs. It rebuilds the database through a
temporary copy, so it needs free space of about twice the data still in use
(the database size minus the reclaimable space): once in the system temporary
directory (on Linux and macOS, `TMPDIR`, or `/var/tmp` when it is not set) and
once next to the database for its write-ahead log.

If you upgraded from Lecturn V1, its database (`state.sqlite`) is still kept
next to the current one so you can roll back. `lecturn doctor` offers to delete
it, but never selects that repair for you and `--fix` skips it: once it is
gone, Lecturn V1 starts with no threads or settings. It does not offer to
delete it while any project or thread you have not deleted is missing from the
current database, so the old file stays available for recovery.

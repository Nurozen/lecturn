# Permission modes

Permission modes control when an agent needs your approval to act. Choose a mode in the message
composer; it applies to that thread. A new thread names its mode under the composer. In a thread
on your default mode, open the model picker and choose **Permissions** at its bottom, or press
`mod+shift+a`. A thread on another mode shows the mode next to the model.

Set the default for new threads in **Settings → Threads → New threads → Permissions**.
Projects can override the environment default. New threads use this setting rather than the
mode of the thread you were viewing. The initial default is **Full access**; existing threads
and modes you choose in a draft keep their permissions.

| Mode                  | Behavior                                                                              |
| --------------------- | ------------------------------------------------------------------------------------- |
| **Supervised**        | Requests approval for commands and file changes.                                      |
| **Auto-accept edits** | Approves file edits automatically; other actions can still require approval.          |
| **Auto**              | Uses the provider's automatic review to approve routine actions and ask about others. |
| **Full access**       | Allows commands and edits without approval prompts.                                   |

An administrator can cap the modes available on a machine with a
[managed policy](./managed-policy.md#permission-modes); modes above the cap show who manages them.

A project's setup and settle scripts and the repository's Git hooks run outside the agent's
approvals. When you create a worktree or settle a thread yourself, they run in every mode. When an
agent asks for it, by starting a thread, handing off to a worktree, sending a message to a thread
whose worktree has to be created again, or settling a thread, they run only if that agent's thread
is in **Full access** and not in Plan mode. Otherwise the worktree is created without them, and the
thread names the script that did not run. Run it by hand from the project actions, or switch the
agent's thread to **Full access** so that it runs the next time. If an administrator does not allow
Full access, or an agent client outside Lecturn asked, the project actions are the only way. Work
that comes from a linked environment paired without Full access never runs them.

Two cases also count as the agent's request: a scheduled task of yours after an agent changed what
it does, such as its prompt, time, project or webhook settings, and a subagent thread that settles
because an agent settled its parent.

To make such a task yours again, open it, check what it does and save it. A webhook task with a
signature needs its signing secret entered again for this. The mobile app cannot enter a secret, so
save such a task in the web or desktop app; the mobile app tells you when this is the case.
Webhook requests that arrived before you saved still run as the agent's. Switching a task on or off
does not change whose it is.

Commits, pushes, pulls, branch switches and pull requests you start in the app still run the
repository's hooks in every mode, and so does the automatic pull of a project. An agent that uses
`git` in its own shell goes through the approvals above, and the hooks run. What Lecturn does with
Git for itself starts no hooks for anyone: checkpoints, diffs, review guides, commit message drafts,
the background check of the remote and storage cleanup.

With Lecturn's own tools, an agent can open, change, review, answer and merge pull requests, run CI
again, and create, answer and close issues only if its thread is in **Full access** and not in Plan
mode. Otherwise it uses your host's command line, such as `gh`, and the approvals above apply. The
agent can read pull requests, CI logs and issues in every mode. Lecturn's other own tools run
without a question on Claude and OpenCode 2. On Antigravity, the ones that only read run
without a question in **Auto-accept edits** and **Auto**. The ones that change something, such as
starting or deleting a thread, and the ones that run a web page ask you first in **Auto-accept
edits**. In **Auto**, Antigravity's own review decides, and what it does not approve comes to you.

Approve or reject requests in the conversation to let the agent continue. Permission modes do
not prevent the agent from asking questions about the task. Subagent approval requests appear in
the parent conversation with the subagent's name, so you can respond without switching threads.

## Provider differences

Providers enforce permissions differently. Some read-only actions can proceed in **Supervised**.
**Auto** uses automatic review on Codex, Claude, Cursor, Grok, Antigravity, and fx; providers without
an equivalent, including OpenCode and GitHub Copilot, fall back to asking. On Grok and Antigravity, actions their review
does not approve come to you for approval. On fx, prompts it still sends also come to you.

Antigravity offers **Auto** only when your Antigravity sign-in provides its Auto mode; some accounts,
including some personal Google accounts, do not. Without it, an Antigravity thread already set to
**Auto** runs in **Supervised**.

Muse Code offers only **Supervised** and **Full access**. A Muse thread already set to another mode
runs in **Supervised**.

Lecturn offers no **Auto-accept edits** for fx, and **Full access** only with fx 0.0.14 or later. An fx
thread set to a mode its fx lacks runs in **Supervised**.

Grok offers no **Auto-accept edits**. A Grok thread already set to it runs in **Supervised**. Grok
file-change approvals offer **Allow all edits this session**. Its command approvals have no
session-wide choice, because Grok would remember that command for the whole project.

ACP Registry agents run their own tools in their own mode; Lecturn answers their approval requests
by the permission mode. See [ACP Registry permissions](./providers-acp.md#permissions-and-terminals).

In **Full access**, commands that Codex's dangerous-command check would ask about run without
asking. Codex still asks before network access its managed network settings don't allow, unless
you already allowed commands for the session.

Claude can still ask in **Full access** when its settings disable bypass permissions or require
approval for an action. Dangerous-removal safety checks in bypass mode reject the command with
the original warning. Claude can use a safe rewrite when the warning supplies one; otherwise it
continues without the removal and tells you what it skipped.
While a Claude approval is pending, type a text reply to decline that request and give feedback
directly to the agent that asked, including a subagent. Other pending requests stay unanswered.
Once the turn that asked has failed, and when an MCP server asks while no turn runs, a reply declines
the open requests and goes to Claude instead.

Requests from Claude's background agents are the exception. They stay pinned above the message box,
and messages you send leave them open. The same holds for a request that a Claude or OpenCode 2
agent still has open when the turn completes, or makes after it. Before that, a reply declines the
request of an agent that the turn waits for or that another agent started, and the request of any
OpenCode 2 agent. A pinned request closes when you answer it, when the agent ends, when you press
**Stop**, or after four hours without activity.

Antigravity can still send native approval requests in **Full access**. It only offers remembered
approvals for actions that support them.

GitHub Copilot asks for approval in **Supervised** and **Auto**, allows file edits in
**Auto-accept edits**, and allows all actions in **Full access**. See
[GitHub Copilot](./providers-copilot.md).

Antigravity's native `/plan` command requests a plan. It does not change the permission mode. See
[Antigravity](./providers-antigravity.md) for setup and thread limits.

Kiro offers only **Supervised** and **Full access**. In **Supervised** Kiro also asks you to
review a turn's file changes. See [Kiro permissions](./providers-kiro.md#permission-modes).

See the [provider guides](./install.md#providers) for setup and provider-specific limits.

# Project Orchestration

**One project, one orchestrator, and a clear view of every agent working for you.**

> [!IMPORTANT]
> **This is an unofficial fork based on the [T3 Code source code](https://github.com/pingdotgg/t3code).** It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. For the official app, go to the [original repository](https://github.com/pingdotgg/t3code).

This fork adds a project layer on top of individual agent threads. You talk to one orchestrator. It proposes topics, you approve them, and the dashboard shows what is running, what is queued and what needs you.

This page covers only what this fork adds. It is experimental: see [status and limits](#status-and-limits) before relying on it.

![Project dashboard with the orchestrator chat on the left and a tree of topics on the right](docs/project-orchestration/dashboard.png)

**Jump to:** [Topic tree](#topic-tree) · [Plan approval](#plans-you-approve) · [Delegation](#delegation-and-worker-limits) · [Inbox and queue](#inbox-and-queue) · [Goals and decisions](#goals-and-decisions) · [Permissions](#project-wide-permissions) · [Projects home](#projects-home) · [Try it](#try-it)

## Features

### Topic tree

Every thread has a place in the project. Topics can be nested, given a priority from P2 to P5, and linked to the work they depend on. Anything waiting on you rises to the top.

Click a topic to open its thread beside the orchestrator, with its own draft.

![Collapsing topics, then opening a thread beside the orchestrator](docs/project-orchestration/topic-tree.gif)

- Active and settled work are kept apart
- Group topics or move them under a different supervisor, with undo
- Rows show dependencies, so you can see why something is waiting

### Plans you approve

The orchestrator proposes a topic with an objective, acceptance criteria and prerequisites. Approving the plan, creating the topic and starting the work are separate steps, so approving a plan never starts an agent by surprise.

![Approving a plan, creating its topic and finding it in the tree](docs/project-orchestration/plan-approval.gif)

### Delegation and worker limits

Choose how much the orchestrator can do by itself. Delegation is off until you turn it on.

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/delegation.gif" alt="Switching to supervised orchestration, raising the worker limit to 8, then pausing new assignments"></td>
<td valign="top">

| Mode           | What it allows                                 |
| -------------- | ---------------------------------------------- |
| **Manual**     | Waits for your direction                       |
| **Assisted**   | Suggests work, but cannot delegate             |
| **Supervised** | Only the orchestrator can delegate             |
| **Autonomous** | The orchestrator and topic organizers delegate |

Set a limit of 1, 2, 4 or 8 workers, or pause new assignments. Pausing leaves running work and your own messages alone.

The bar shows which slots are busy, reserved and free.

</td>
</tr>
</table>

### Inbox and queue

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/project-views.gif" alt="Moving from the thread tree to the inbox and then the queue"></td>
<td valign="top">

**Inbox.** Agents ask their supervisor first. A question reaches you only when it has been passed up, along with the path it took.

**Queue.** Your messages go ahead of machine messages. Machine messages move up as they wait, so low-priority work is not stuck forever.

- Pause or resume a thread's queue
- See waiting work across the whole project
- Spot long waits and check delivery receipts

The server enforces queue order, so it does not depend on which window is open.

</td>
</tr>
</table>

### Goals and decisions

Goals record what "done" means, what blocks them, and whether you have accepted the outcome. The decision register keeps the choices that shaped the project, so they do not get lost in old chats.

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/goals.png" alt="Goals and blockers panel"></td>
<td width="50%"><img src="docs/project-orchestration/decisions.png" alt="Decision register panel"></td>
</tr>
</table>

A short project summary stays at the top of the dashboard. It keeps earlier revisions and can refresh after new orchestrator replies.

### Project-wide permissions

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/project-settings.png" alt="Project settings with a delegation limit and a default permission mode"></td>
<td valign="top">

Set the permission mode that new topics start with, and the most access delegated agents may ask for. An agent can never grant more access than it has.

Need to rein things in? Lower the permissions of several running agents in one step under **Advanced**.

</td>
</tr>
</table>

### Projects home

All your projects in one place, with search, favorites and compact tiles. Start a project from here, or open a quick thread that does not belong to one yet.

![Projects home with a gallery of projects](docs/project-orchestration/projects-home.png)

The sidebar puts projects first and adds a global inbox for questions from every project.

### Also included, with less testing

- **History import:** review existing threads in groups and sort them into project topics
- **Work across devices:** keep one project identity across machines, compare branches, and approve clean fast-forwards. This has only been tested in simulations
- **History & simulation lab:** try project states in development without running real agents

## Try it

There are no prebuilt downloads. You need [Vite+](https://viteplus.dev/guide/), which supplies the right Node version, and at least one supported coding agent that is installed and signed in.

```sh
git clone -c core.longpaths=true https://github.com/TheTwistyTie/project-orchestration.git
cd project-orchestration
vp i
vp run dev
```

1. Open the pairing URL printed in the terminal. The plain address will not sign in a new browser.
2. Open a project to see its dashboard.
3. To turn the feature on or off, go to **Settings → Labs → Project orchestration**. It is on in development and off by default in production builds.

For the desktop app, run `vp run dev:desktop` instead. The [development guide](docs/operations/00_development.md) has more detail.

![Project orchestration settings in Labs](docs/project-orchestration/labs-settings.png)

## Status and limits

This is a personal, experimental project.

- Most testing used simulated agents, not long sessions with real providers
- Work across several devices has not been proven on real machines
- Web and desktop have the full feature. Mobile has only small supporting changes
- Many new labels are in English only
- The app itself still shows upstream names and icons. They belong to T3 Tools, Inc. and must be replaced before anyone distributes a build of this fork

The screenshots and GIFs show the real interface with made-up project data. The upstream wordmark is hidden in them.

## How this repository is organized

- [`improvements`](https://github.com/TheTwistyTie/project-orchestration/tree/improvements) is the default branch and holds this fork's work
- [`main`](https://github.com/TheTwistyTie/project-orchestration/tree/main) holds upstream's code without these changes
- [See everything this fork changed](https://github.com/TheTwistyTie/project-orchestration/compare/main...improvements)

## Credit and license

Built on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. and its contributors. Their commit history is preserved here.

The source code is available under the [MIT License](LICENSE), copyright (c) 2026 T3 Tools Inc. The license does not cover T3 Tools' names, logos or other branding. See the [trademark policy](TRADEMARK.md).

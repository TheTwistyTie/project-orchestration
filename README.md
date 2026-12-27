# Horizon Studio

**One project, one orchestrator, and a clear view of every agent working for you.**

> [!IMPORTANT]
> **This is an unofficial fork based on the [T3 Code source code](https://github.com/pingdotgg/t3code).** It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. For the official app, go to the [original repository](https://github.com/pingdotgg/t3code).

[Download the Windows x64 or Apple silicon prerelease](https://github.com/TheTwistyTie/project-orchestration/releases/tag/horizon-v0.2.0-beta.12) · [Build Horizon Studio](horizon/README.md)

**Before trying the beta** — Windows is unsigned. The Apple silicon app is Developer ID signed and notarized by Apple. Start with a disposable project and review the Auto permission default before sending your first message.

Horizon Studio adds a project layer on top of individual agent threads. You talk to one orchestrator. It turns the conversation into a plan, you approve the plan once, and it runs the work as separate topics while you watch from a dashboard.

This page covers only what this fork adds. It is experimental: see [status and limits](#status-and-limits) before relying on it.

![Horizon Studio showing a two-section plan ready for approval in a sample project](docs/project-orchestration/horizon-review.png)

*The plan above uses sample data. The topic walkthroughs below show the earlier development build.*

**Jump to:** [One plan, one approval](#one-plan-one-approval) · [Topics](#topics-that-know-what-they-depend-on) · [Dashboard views](#dashboard-views) · [Goals](#goals-and-blockers) · [Delegation](#delegation-and-worker-limits) · [Agents](#agent-configuration) · [Project knowledge](#project-knowledge) · [Projects home](#projects-home) · [Try it](#try-it)

## Features

### One plan, one approval

Describe what you want. The orchestrator drafts the whole project as one plan, split into sections with priorities and prerequisites. Ask for changes in the chat and the draft is replaced. When it looks right, approve it once.

![Expanding a draft plan, approving it, and watching each section become a topic](docs/project-orchestration/plan-approval.gif)

- Nothing in the draft is approved until you click **Approve project plan**
- An approval for an outdated draft is rejected, so you always approve what you can see
- Approval never gives an agent more access than the project allows
- Prefer smaller steps? Turn on **Approve each topic separately**

### Topics that know what they depend on

Each approved section becomes a topic with its own agent thread, an importance label, and links to the work it is waiting for. Select a topic to open its thread beside the orchestrator.

![A topic agent rendering test images while the other topics wait for it to finish](docs/project-orchestration/topic-working.gif)

- Topics that need an approval or an answer are labelled in the list
- The orchestrator reviews topic results and shares its final assessment in your chat
- Search, filter, sort, group and move topics, and keep settled work out of the way

### Reviews and stalled work

A topic can finish its first turn while a reviewer is still checking the work. When the reviewer reports back, the topic can notify its parent again. The orchestrator’s final review appears in your direct chat. Open **Orchestrator activity** for tool calls and agent conversations.

The dashboard shows when work is running, waiting for review, waiting for you, paused, blocked or complete.

On Windows, the desktop checks approved single-device projects while you’re signed in, including after reopening or reconnecting. After 90 seconds of inactivity, it can ask the orchestrator to check unfinished work. A saved receipt limits this to one request per approval and latest topic run. Paused queues, pending decisions and uncertain deliveries prevent automatic recovery.

Stall alerts follow your in-app and desktop notification preferences. Monitoring stops when the app closes.

### Dashboard views

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/project-views.gif" alt="Moving through the Threads, Plans, Goals and Delegation views of a real project"></td>
<td valign="top">

**Threads** shows active work and what it is waiting for.

**Plans** lists approved sections and whether their topic exists yet.

**Queue** shows messages waiting for an agent. Yours go ahead of machine messages, and machine messages move up as they wait.

**More** holds goals, decisions, delegation, grouping and settled threads.

**Global inbox** in the sidebar collects questions from every project. Agents ask their supervisor first, so a question reaches you only after it has been passed up.

</td>
</tr>
</table>

### Goals and blockers

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/goals.png" alt="Goals and blockers list showing which topics are blocked and what they are waiting on"></td>
<td valign="top">

A to-do list for the whole project, filled in from the approved plan.

Each goal shows whether it is queued, in progress, with the orchestrator, waiting on subtasks, blocked or done, and names what is holding it up.

The orchestrator reviews each result before marking it done.

</td>
</tr>
</table>

### Delegation and worker limits

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/delegation.png" alt="Delegation settings with one of four worker slots busy"></td>
<td valign="top">

| Mode           | What it allows                                 |
| -------------- | ---------------------------------------------- |
| **Manual**     | Waits for your direction                       |
| **Assisted**   | Suggests work, but cannot delegate             |
| **Supervised** | Only the orchestrator can delegate             |
| **Autonomous** | The orchestrator and topic organizers delegate |

New Horizon Studio desktop projects start in Autonomous mode with a four-worker limit. Existing projects retain their settings. Set a limit of 1, 2, 4 or 8 workers, or pause new assignments without stopping running work.

**Limit agent access** lowers the permissions of agents that already exist. Lowering a parent also lowers the topics and subagents under it.

</td>
</tr>
</table>

### Agent configuration

Choose which model and how much reasoning each role gets: topic agents, subagents, reviewers and quality assurance. Start from a profile or set your own.

![Agent configuration with profiles, role defaults, planning options and permissions for new threads](docs/project-orchestration/agent-configuration.png)

New desktop projects use Auto permissions for the orchestrator. Workers inherit their parent’s permissions within the project limit. Role models default to Auto. The orchestrator discusses one plan for approval, and delegated workers default to separate Git worktrees.

The same page sets how the orchestrator plans, whether workers share a checkout or use worktrees, how often they report, and the permissions new threads start with. An agent cannot grant more access than it has.

### Project knowledge

<table>
<tr>
<td width="50%"><img src="docs/project-orchestration/project-knowledge.png" alt="Project knowledge panel with a summary, direction and objectives"></td>
<td valign="top">

The dashboard keeps a short summary of the project, its direction, decisions, constraints and open questions, so they do not get lost in a long chat.

It can refresh after new orchestrator replies, and earlier revisions stay available.

You can also record a decision yourself. Later summaries take it into account.

</td>
</tr>
</table>

### Projects home

All your projects in one place, with search, favorites and compact tiles. Start a project here, or open a quick thread that does not belong to one yet.

![Projects home with illustrated project tiles](docs/project-orchestration/projects-home.png)

### Also included, with less testing

- **History import:** review existing threads in groups and sort them into project topics
- **Work across devices:** keep one project identity across machines, compare branches, and approve clean fast-forwards. Test with a disposable branch first
- **History & simulation lab:** try project states in development without running real agents

## Following work across devices

<table><tr>
<td valign="top" width="55%"><img src="docs/project-orchestration/beta10-work.png" alt="Desktop showing the Studio Mac worker, topic importance and a remaining dependency"></td>
<td valign="top"><img src="docs/project-orchestration/beta10-phone.png" alt="Phone browser showing Chat, Work and Plans with the Mac assignment visible"></td>
</tr></table>

In this example, **Verify on Mac** belongs to the Wildlife topic. Its device and status appear next to the assignment. Open it to inspect the remote worker. A linked preview is read-only. A direct desktop connection gives you the controls your permissions allow.

Importance reflects the most urgent unfinished work in a topic. Execution order also accounts for prerequisites. When a prerequisite clears, it drops out of the list. Expand a parent to inspect its workers.

On a phone, connect to the same private network and open a pairing link from **Settings → Sharing & access** in your browser. For monitoring, choose read-only access and keep only **View environment**. This covers the environment, including other projects. Switch between **Chat**, **Work** and **Plans** without leaving the dashboard.

## Using two computers

Install Horizon Studio beta 12 on both machines. Sharing stays off until enabled. Administrator policies still apply.

1. On the host, open **Settings → Sharing & access**. Choose a private connection method. For a tailnet, enable Tailscale HTTPS and wait for its address. Check for existing Serve routes before changing the configuration.
2. Under **Authorized clients**, create a link. On the other computer, use **Add environment** with the host address and temporary pairing code.
3. To let agents work across devices, link the environments in Settings. Start with read-only access and verify the host shown on each thread.
4. Test with a disposable checkout. Linking does not copy a repository. For parallel edits, use separate checkouts and branches, then review the changes before merging.

An agent link lets agents contact the other computer. Choose **Add to desktop** in the sidebar to browse that computer’s projects. The sidebar shows desktop availability and the agent link’s status and access level separately.

For a first assignment, open the same repository on both hosts and push the commit you want the worker to use. Ask the orchestrator to delegate one approved topic to the other machine. Check the reported host and review the returned branch before merging.

**Current limits** — The worker needs a compatible provider, permission to run and access to the requested commit. Linking alone does not grant permission to clone repositories. Cross-device execution and merge recovery remain experimental.

### Connection monitoring

Keep Horizon Studio open on each computer. A dedicated worker thread checks registered agent links every 15 seconds and again after wake. A device must return the expected environment identity. After three consecutive misses, Horizon requests a desktop notification. It sends another when the connection returns. Allow notifications on each device. An expired link needs to be paired again.

Direct LAN and Tailscale links are checked at their saved addresses. For a [configured two-way SSH bridge](horizon/README.md#built-in-link-monitoring), Windows can also rebuild failed port forwards. The download includes no private tunnel configuration. Monitoring stops when you quit Horizon Studio.

## Try it

[Download the desktop beta](https://github.com/TheTwistyTie/project-orchestration/releases/tag/horizon-v0.2.0-beta.12) or build from source. For development you need [Vite+](https://viteplus.dev/guide/), which supplies the right Node version, and at least one supported coding agent that is installed and signed in.

```sh
git clone -c core.longpaths=true https://github.com/TheTwistyTie/project-orchestration.git
cd project-orchestration
vp i
vp run dev
```

1. Open the pairing URL printed in the terminal. The plain address will not sign in a new browser.
2. Open a project and tell the orchestrator what you want to build.
3. Before you approve a plan, open **More → Delegation & worker limits** and choose Supervised or Autonomous. With delegation off, topics are created but no agent starts on them.

Project orchestration is enabled in the Horizon Studio prerelease. Other builds may default to the standard interface. Change that under **Settings → Labs → Project orchestration**.

For the desktop app, run `vp run dev:desktop` instead. The [development guide](docs/operations/00_development.md) has more detail.

## Status and limits

This is a personal, experimental project.

- Use on real projects has only just started. Most earlier testing used simulated agents
- Autonomous work uses your own provider accounts and can use a lot of quota. Start with a low worker limit
- Windows and Mac connectivity has been tested. End-to-end remote topic execution still needs live workload validation
- Phone access uses the web dashboard. This release includes no native iOS app
- Many new labels are in English only

**About the images:** the plan and beta 10 dashboard captures use simulated data. Earlier walkthroughs show the running app with real agents. "Mountain Valley" is a real project being built with this fork, using autonomous delegation and four workers. "Harbor Lights" and the other tiles are a small demo. Images are cropped to leave out the upstream wordmark, waiting time is cut from the GIFs, and one local file path is covered.

## How this repository is organized

- [`improvements`](https://github.com/TheTwistyTie/project-orchestration/tree/improvements) is the default branch and holds this fork's work
- [`main`](https://github.com/TheTwistyTie/project-orchestration/tree/main) holds upstream's code without these changes
- [See everything this fork changed](https://github.com/TheTwistyTie/project-orchestration/compare/main...improvements)

## Credit and license

Built on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. and its contributors. Their commit history is preserved here.

The source code is available under the [MIT License](LICENSE), copyright (c) 2026 T3 Tools Inc. The license does not cover T3 Tools' names, logos or other branding. See the [trademark policy](TRADEMARK.md).

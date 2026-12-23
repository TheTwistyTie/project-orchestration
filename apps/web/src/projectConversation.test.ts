import { describe, expect, it } from "vite-plus/test";
import {
  RunId,
  MessageId,
  ThreadId,
  ProviderThreadId,
  RuntimeRequestId,
  type OrchestrationV2ProjectedTurnItem as Row,
} from "@t3tools/contracts";
import { makeStreamingTimelineFixture, makeStreamingWorkTimelineFixture } from "./test-fixtures";
import {
  directConversationRows,
  operationalRows,
  type ConversationSource,
} from "./projectConversation";
import { splitDashboardThreads } from "./projectDashboard";

const fixture = makeStreamingTimelineFixture("streaming reply");
const { threadId, visibleTurnItems: rows, historyRunId } = fixture;
const source: ConversationSource = { threadId, runs: [], messages: [] };
const types = (input: readonly Row[]) => input.map((r) => r.item.type);
const prompt = rows[0]!;
const reply = rows[2]!;
const user = prompt.item;
if (user.type !== "user_message") throw new Error("expected a prompt fixture");
const root = { id: historyRunId, userMessageId: user.messageId, providerThreadId: null };
describe("Coordinator audiences", () => {
  it("preserves direct text and streaming identity without passing through tool work", () => {
    const visible = directConversationRows(rows, source);
    expect(types(visible)).toEqual([
      "user_message",
      "assistant_message",
      "user_message",
      "assistant_message",
    ]);
    expect(visible.at(-1)).toBe(rows.at(-1));
    expect(operationalRows(rows, "all")).toEqual(rows);
  });
  it("shows proposed plans and excludes reasoning even from the operational history", () => {
    const plan = makeStreamingWorkTimelineFixture("proposed_plan");
    expect(types(directConversationRows(plan.visibleTurnItems, source))).toContain("proposed_plan");
    const thinking = makeStreamingWorkTimelineFixture("reasoning");
    expect(types(operationalRows(thinking.visibleTurnItems, "all"))).not.toContain("reasoning");
    expect(types(directConversationRows(thinking.visibleTurnItems, source))).not.toContain(
      "reasoning",
    );
  });
  it("shows the coordinator’s published review without its topic notice, tools or private progress", () => {
    if (reply.item.type !== "assistant_message") throw new Error("expected a reply");
    const id = MessageId.make("project-report:topic-run");
    const notice: Row = {
      ...prompt,
      item: {
        ...user,
        type: "notification",
        source: { kind: "system" },
        summary: "Topic run completed",
        outcome: "unknown",
      },
    };
    const report = {
      ...reply,
      item: {
        ...reply.item,
        phase: "final_answer",
        status: "completed",
        streaming: false,
        text: "Review passed. [Preview](https://example.com)",
      },
    } satisfies Row;
    const progress: Row = { ...reply, item: { ...reply.item, phase: "commentary" } };
    const run = { ...root, userMessageId: id };
    const message = {
      ...user,
      id,
      role: "user" as const,
      createdBy: "agent" as const,
      creationSource: "server" as const,
      senderThreadId: ThreadId.make("topic"),
      notification: {
        source: { kind: "system" as const },
        summary: "Topic run completed",
        outcome: "unknown" as const,
      },
      projectAudience: { audience: "operational" as const, purpose: "agent-exchange" as const },
    };
    const data = { ...source, runs: [run], messages: [message] };
    const input = [notice, progress, rows[1]!, report];
    expect(directConversationRows(input, data)).toEqual([report]);
    const { phase: _phase, ...unphased } = report.item;
    const final = { ...report, item: { ...unphased, ordinal: unphased.ordinal + 1 } };
    const unmarked = [notice, { ...report, item: unphased }, final];
    expect(
      directConversationRows(unmarked, { ...data, runs: [{ ...run, status: "completed" }] }),
    ).toEqual([final]);
    expect(
      directConversationRows(unmarked, { ...data, runs: [{ ...run, status: "running" }] }),
    ).toEqual([]);
    const approvalId = MessageId.make("project-approval:parent:3");
    const { senderThreadId: _sender, ...systemMessage } = message;
    const approval = {
      ...data,
      runs: [{ ...run, userMessageId: approvalId }],
      messages: [{ ...systemMessage, id: approvalId }],
    };
    expect(directConversationRows(input, approval)).toEqual([report]);
    expect(directConversationRows(input, { ...approval, messages: [] })).toEqual([report]);
    expect(directConversationRows([report], data)[0]).toBe(report);
    expect(directConversationRows(input, { ...data, messages: [] })).toEqual([report]);
    expect(
      directConversationRows(input, { ...data, messages: [{ ...message, creationSource: "mcp" }] }),
    ).toEqual([]);
    expect(directConversationRows(input, { ...data, runs: [root] })).toEqual([]);
    expect(
      directConversationRows(
        [
          { ...report, projectAudience: { audience: "operational", purpose: "progress" } },
          { ...report, item: { ...report.item, parentItemId: user.id } },
          { ...report, item: { ...report.item, streaming: true } },
        ],
        data,
      ),
    ).toEqual([]);
  });
  it("keeps agent-initiated traffic out even if a human steers the same run", () => {
    const internal: Row = {
      ...prompt,
      item: { ...user, createdBy: "agent", senderThreadId: ThreadId.make("topic") },
    };
    const steer: Row = {
      ...prompt,
      item: { ...user, inputIntent: "steer", messageId: MessageId.make("steer") },
    };
    const input = [internal, steer, reply];
    expect(directConversationRows(input, { ...source, runs: [root] })).toEqual([steer]);
    expect(operationalRows(input, "agents")).toEqual([internal, reply]);
  });
  it("excludes inherited, linked, automation and child replies", () => {
    const other = ThreadId.make("other");
    const inherited: Row = { ...prompt, sourceThreadId: other };
    const linked: Row = { ...prompt, item: { ...user, senderThreadId: other } };
    const automation: Row = { ...prompt, item: { ...user, creationSource: "mcp" } };
    const child: Row = { ...reply, item: { ...reply.item, parentItemId: user.id } };
    const nested: Row = {
      ...reply,
      item: { ...reply.item, providerThreadId: ProviderThreadId.make("child") },
    };
    for (const row of [inherited, linked, automation])
      expect(directConversationRows([row, reply], source)).toEqual([]);
    expect(
      directConversationRows([prompt, child, nested], {
        ...source,
        runs: [{ ...root, providerThreadId: ProviderThreadId.make("main") }],
      }),
    ).toEqual([prompt]);
  });
  it("requires a known origin when a long turn pages out its prompt", () => {
    expect(directConversationRows([reply], source)).toEqual([]);
    const messages = [
      { ...user, id: user.messageId, role: "user" as const, creationSource: "mobile" as const },
    ];
    expect(directConversationRows([reply], { ...source, runs: [root], messages })).toEqual([reply]);
    expect(
      directConversationRows([reply], {
        ...source,
        runs: [root],
        messages: [{ ...messages[0]!, createdBy: "system" }],
      }),
    ).toEqual([]);
  });
  it("retains escalated questions and leaves approval controls to the native pending footer", () => {
    const requestId = RuntimeRequestId.make("request");
    const approval: Row = {
      ...prompt,
      item: { ...user, type: "approval_request", requestId, requestKind: "file-change" },
    };
    const question: Row = {
      ...prompt,
      item: { ...user, type: "user_input_request", requestId, questions: [] },
    };
    expect(directConversationRows([approval, question], source)).toEqual([question]);
    expect(operationalRows([approval, question], "approvals")).toEqual([approval, question]);
  });
  it("shows explicitly addressed messages even when a topic initiated the run", () => {
    const toUser: Row = {
      ...prompt,
      item: {
        ...user,
        type: "dynamic_tool",
        toolName: "execute",
        input: {},
        output: JSON.stringify({ sentMessage: "Your decision is needed." }),
      },
    };
    const internal: Row = { ...prompt, item: { ...user, createdBy: "agent" } };
    expect(directConversationRows([internal, toUser, reply], source)).toEqual([toUser]);
  });
  it("honors explicit audience over inferred origin without exposing foreign or tool rows", () => {
    const report: Row = {
      ...reply,
      projectAudience: { audience: "user", purpose: "requested-report" },
    };
    const progress: Row = {
      ...reply,
      projectAudience: { audience: "operational", purpose: "progress" },
    };
    const foreign = { ...report, sourceThreadId: ThreadId.make("other") };
    const tool = { ...rows[1]!, projectAudience: report.projectAudience! };
    expect(directConversationRows([report, foreign, tool], source)).toEqual([report]);
    expect(directConversationRows([prompt, progress], source)).toEqual([prompt]);
    expect(operationalRows([progress], "all")).toEqual([progress]);
  });
  it("finds failed commands under both tools and errors", () => {
    expect(types(operationalRows(rows, "tools"))).toEqual(["command_execution", "dynamic_tool"]);
    expect(types(operationalRows(rows, "errors"))).toEqual(["command_execution"]);
    expect(types(operationalRows(rows, "user"))).toEqual(["user_message", "user_message"]);
  });
  it("pins by host and binding before narrowing the remaining results", () => {
    const other = { id: "primary", environmentId: "other", title: "Project orchestrator" };
    const member = { ...other, environmentId: "home", id: "other" };
    const primary = { ...member, id: "primary" };
    const list = [other, member, primary];
    expect(splitDashboardThreads(list, "home", "primary")).toEqual({
      pinned: primary,
      others: [other, member],
    });
    expect(splitDashboardThreads([other, member], "home", "primary").pinned).toBeUndefined();
    expect(splitDashboardThreads(list, "home", undefined).others).toBe(list);
  });
});

it("keeps 400 worker messages out of a direct conversation during replay", () => {
  const internal = Array.from({ length: 400 }, (_, i): Row => ({
    ...prompt,
    item: {
      ...user,
      senderThreadId: ThreadId.make("worker-" + (i % 20)),
      runId: RunId.make("worker-run-" + i),
      messageId: MessageId.make("internal-" + i),
    },
  }));
  const input = [...internal.slice(0, 200), ...rows, ...internal.slice(200)];
  expect(directConversationRows(input, source)).toEqual(directConversationRows(rows, source));
  expect(
    operationalRows(input, "agents").filter((r) => r.item.type === "user_message"),
  ).toHaveLength(400);
});

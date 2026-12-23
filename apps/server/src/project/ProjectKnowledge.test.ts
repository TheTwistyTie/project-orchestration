import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts";
import { copyProjectBrief } from "./ProjectBrief.ts";
import { resolveAttachmentPath, createDeterministicAttachmentId } from "../attachmentStore.ts";
import { assert, it } from "@effect/vitest";
import { decisionContext, knowledgeInput, initialBrief } from "./ProjectKnowledge.ts";
function fixture(extra: Record<string, unknown> = {}, audience = "user") {
  const messages = Array.from({ length: 15 }, (_, i) => ({
    threadId: "primary",
    role: "user",
    id: String(i),
    text: "a".repeat(1400),
    creationSource: "web",
    createdBy: "user",
    ...extra,
  }));
  return {
    thread: { id: "primary" },
    runs: [],
    messages,
    visibleTurnItems: messages.map((m) => ({
      sourceThreadId: "primary",
      projectAudience: { audience },
      item: { ...m, type: "user_message", messageId: m.id },
    })),
  } as unknown as Parameters<typeof knowledgeInput>[0];
}
function input(extra: Record<string, unknown> = {}, audience = "user") {
  return knowledgeInput(fixture(extra, audience));
}
it("binds original text and uploaded references to visible direct input", () => {
  const a = initialBrief(
    fixture({ attachments: [{ type: "image", id: "one", name: "ridge.png" }] }),
  );
  assert.deepEqual(a?.reference.names, ["ridge.png"]);
  assert.notEqual(
    a?.reference.digest,
    initialBrief(fixture({ attachments: [{ type: "image", id: "two", name: "ridge.png" }] }))
      ?.reference.digest,
  );
  assert.equal(initialBrief(fixture({}, "operational")), null);
  assert.equal(initialBrief(fixture({ senderThreadId: "agent" })), null);
});
it("bounds direct evidence and excludes operational and delegated input", () => {
  const selected = input();
  assert.equal(selected.length, 12);
  assert.equal(selected[0]?.id, "0");
  assert.equal(selected[0]?.text.length, 1400);
  assert.deepEqual(input({}, "operational"), []);
  for (const extra of [
    { senderThreadId: "child" },
    { threadId: "other" },
    { linkedSender: {} },
    { streaming: true },
    { createdBy: "agent" },
    { workflowScript: true },
    { notification: {} },
  ])
    assert.deepEqual(input(extra), []);
});

it("retains older current decisions while omitting rationale first", () => {
  const log = Array.from({ length: 23 }, (_, i) => ({
    id: String(i),
    statement: "choice " + i,
    at: String(i),
    supersedes: i === 22 ? "1" : null,
    rationale: "details",
  })) as unknown as Parameters<typeof decisionContext>[0];
  const context = decisionContext(log);
  assert.equal(context.currentDecisions.length, 22);
  assert.equal(context.currentDecisions[0]?.statement, "choice 0");
  assert.equal(context.currentDecisions[0]?.rationale, undefined);
  assert.equal(context.superseded[0]?.statement, "choice 1");
});

it.effect("isolates topic files and preserves assignment IDs on retries", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const attachmentsDir = yield* fs.makeTempDirectoryScoped();
    const from = ThreadId.make("primary"),
      to = ThreadId.make("topic");
    const brief = initialBrief(
      fixture({
        attachments: ["image", "file"].map((type, i) => ({
          type,
          id: createDeterministicAttachmentId(from, String(i)),
          name: i ? "file.txt" : "view.png",
          mimeType: i ? "text/plain" : "image/png",
          sizeBytes: 3,
        })),
      }),
    )!;
    const paths = (b: typeof brief) =>
      b.attachments.map((attachment) => resolveAttachmentPath({ attachmentsDir, attachment })!);
    for (const p of paths(brief)) yield* fs.writeFileString(p, "abc");
    const copy = copyProjectBrief(fs, attachmentsDir, from, to, "task", brief);
    const first = yield* copy;
    assert.deepEqual(paths(first), paths(yield* copy));
    for (const p of paths(first)) {
      assert.isFalse(paths(brief).includes(p));
      yield* fs.remove(p);
    }
    for (const p of paths(brief)) assert.equal(yield* fs.readFileString(p), "abc");
    yield* fs.remove(paths(brief)[0]!);
    yield* Effect.flip(copy);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

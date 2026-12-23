import {
  ProjectOwnership,
  ProjectOwnershipError,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { projectRecipient } from "@t3tools/shared/projectTopics";
import { projectCandidates, makeProjectJournal } from "./ProjectJournal.ts";
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectOwnership));
const fail = () =>
  new ProjectOwnershipError({ message: "Verify the current project supervisor before asking." });
export const prepareQuestion = Effect.fn("project.prepareQuestion")(function* (
  sql: SqlClient.SqlClient,
  registry: EnvironmentId,
  projectId: ProjectId,
  sender: ThreadId,
  target: ThreadId,
  text: string,
  messageId: string,
) {
  const read = Effect.gen(function* () {
    const [entry] = yield* sql<{
      record: string;
    }>`SELECT o.record FROM project_ownership o JOIN project_ownership_members m USING(logical_id) WHERE m.project_id=${projectId}`;
    if (!entry) return yield* fail();
    return yield* decode(entry.record);
  }).pipe(Effect.mapError(fail));
  const state = yield* read;
  if (
    state.pending ||
    state.registry !== registry ||
    !state.coordinator?.ready ||
    !text.trim() ||
    text.length > 4000 ||
    !messageId
  )
    return yield* fail();
  const candidates = yield* projectCandidates(sql, state);
  if (
    !candidates.find((t) => t.id === sender)?.eligible ||
    projectRecipient(state.topics, candidates, state.coordinator.threadId, sender) !== target
  )
    return yield* fail();
  const id = messageId;
  const journal = makeProjectJournal(sql, () => read);
  return journal(
    {
      registry,
      projectId: state.owner,
      logicalId: state.logicalId,
      operation: { type: "ask", id, revision: state.revision, threadId: sender, text: text.trim() },
    },
    { actor: "agent:" + sender, device: registry },
    target,
  );
});

import { ChatAttachmentId, ProjectOwnershipError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import {
  createDeterministicAttachmentId,
  resolveAttachmentPath,
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import { extractedTextPath } from "../attachmentPaths.ts";
import { validateAttachmentLimits } from "../orchestration-v2/AttachmentClaims.ts";
import type { initialBrief } from "./ProjectKnowledge.ts";
type Brief = NonNullable<ReturnType<typeof initialBrief>>;
export const copyProjectBrief = Effect.fn("project.copyBrief")(
  function* (
    fs: FileSystem.FileSystem,
    attachmentsDir: string,
    from: ThreadId,
    to: ThreadId,
    command: string,
    brief: Brief,
  ) {
    yield* validateAttachmentLimits(brief.attachments);
    const attachments = yield* Effect.forEach(brief.attachments, (a) =>
      Effect.gen(function* () {
        const raw = createDeterministicAttachmentId(to, command + ":" + a.id);
        const source = resolveAttachmentPath({ attachmentsDir, attachment: a });
        if (
          !raw ||
          !source ||
          !toSafeThreadAttachmentSegment(from) ||
          parseThreadSegmentFromAttachmentId(a.id) !== toSafeThreadAttachmentSegment(from)
        )
          return yield* new ProjectOwnershipError({
            message: "Check original attachment ownership.",
          });
        const attachment = { ...a, id: ChatAttachmentId.make(raw) };
        const target = resolveAttachmentPath({ attachmentsDir, attachment });
        if (!target || target === source || (yield* fs.stat(source)).size !== BigInt(a.sizeBytes))
          return yield* new ProjectOwnershipError({ message: "Check original attachment data." });
        yield* fs.copyFile(source, target);
        if (yield* fs.exists(extractedTextPath(source)))
          yield* fs.copyFile(extractedTextPath(source), extractedTextPath(target));
        return attachment;
      }),
    );
    return {
      ...brief,
      attachments,
      context: remapComposerContextAttachments(brief.context, brief.attachments, attachments),
    };
  },
  Effect.tapError((e) => Effect.logWarning("Brief attachment copy refused", e._tag)),
  Effect.mapError((error) =>
    error._tag === "ProjectOwnershipError"
      ? error
      : new ProjectOwnershipError({
          message: "Original attachment unavailable. Check the source before starting.",
        }),
  ),
);
export type CopyBrief = (
  from: ThreadId,
  to: ThreadId,
  command: string,
  brief: Brief,
) => Effect.Effect<Brief, ProjectOwnershipError>;

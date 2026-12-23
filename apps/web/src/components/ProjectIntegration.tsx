import type { ProjectIndependentResult, ProjectOwnership, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { useState } from "react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { PaneDisclosure, PaneError, PaneFacts, PaneRow } from "./ProjectPane";
import { Button } from "./ui/button";

type Preview = NonNullable<typeof ProjectIndependentResult.Type.integration>;
export function ProjectIntegration({
  state,
  id,
  projectId,
  branch,
}: {
  state: ProjectOwnership;
  id: ThreadId;
  projectId: ProjectOwnership["owner"];
  branch: string;
}) {
  const gt = useGT();
  const run = useAtomCommand(serverEnvironment.projectIndependent, { reportFailure: false });
  const [preview, set] = useState<Preview>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  async function review(approve: Preview | null) {
    if (busy) return;
    wait(true);
    fail(false);
    set(undefined);
    try {
      const result = await run({
        environmentId: state.registry,
        input: {
          registry: state.registry,
          logicalId: state.logicalId,
          projectId,
          requestId: SecureRandom.uuidV4Unsafe(),
          revision: state.revision,
          start: null,
          integration: {
            threadId: id,
            approve: approve
              ? { target: approve.target, head: approve.head, incoming: approve.incoming }
              : null,
          },
        },
      });
      if (
        result._tag === "Failure" ||
        result.value.threadId !== id ||
        result.value.integration?.branch !== branch
      )
        fail(true);
      else set(result.value.integration);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const labels = {
    dirty: gt`Commit or move local edits in both checkouts and refresh.`,
    integrated: gt`Already integrated`,
    merged: gt`Fast-forward verified`,
    overlap: gt`Shared paths changed. Resolve them on the independent branch before merging.`,
    diverged: gt`Branches diverged. Integrate the destination on the independent branch and review again.`,
    "fast-forward": gt`Clean fast-forward available`,
  };
  return (
    <PaneRow
      title={branch}
      description={gt`Independent branch on this device. Compare it before merging.`}
      control={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void review(null)}>
          {busy ? gt`Checking…` : gt`Compare with current branch`}
        </Button>
      }
    >
      {error && (
        <div className="pt-3">
          <PaneError>
            <T>
              Check the destination branch and working files before retrying. A failed merge may
              have partially updated the checkout.
            </T>
          </PaneError>
        </div>
      )}
      {preview && (
        <div className="mt-3 grid gap-3 rounded-lg border bg-card p-3 text-xs leading-normal wrap-anywhere">
          <p role="status" className="text-sm leading-5 font-medium">
            {labels[preview.status]}
          </p>
          <PaneFacts
            facts={[
              [gt`Into`, preview.target],
              [gt`From commit`, <code key="head">{preview.head}</code>],
              [gt`To commit`, <code key="incoming">{preview.incoming}</code>],
            ]}
          />
          {!preview.conflicts &&
            (preview.status === "overlap" || preview.status === "diverged") && (
              <p className="text-warning-foreground">
                <T>Git conflict check unavailable. Review both branches manually.</T>
              </p>
            )}
          {preview.conflicts &&
            (preview.conflicts.length ? (
              <div className="text-warning-foreground">
                <T>
                  Git found conflicts. Resolve both versions in a separate review worktree and test
                  before updating the independent branch.
                </T>
                {preview.conflicts.map((path) => (
                  <code key={path} className="block">
                    {path}
                  </code>
                ))}
              </div>
            ) : (
              <p>
                <T>
                  Git can combine the changes in a temporary tree. Integrate the destination on the
                  independent branch, test the result and compare again.
                </T>
              </p>
            ))}
          {!!preview.localChanges?.length && (
            <PaneDisclosure
              label={gt`Destination changes (${{ count: preview.localChanges.length }})`}
            >
              {preview.localChanges.map((path) => (
                <code key={path} className="block">
                  {path}
                </code>
              ))}
            </PaneDisclosure>
          )}
          <PaneDisclosure open label={gt`Incoming changes (${{ count: preview.changed.length }})`}>
            {preview.changed.map((path) => (
              <div key={path}>
                <code>{path}</code>{" "}
                {preview.overlap.includes(path) && (
                  <span className="text-warning-foreground">
                    <T>also changed at the destination</T>
                  </span>
                )}
              </div>
            ))}
          </PaneDisclosure>
          <pre className="max-h-48 overflow-auto rounded-md border bg-background p-2 whitespace-pre-wrap empty:hidden">
            {preview.diff}
          </pre>
          <p className="text-muted-foreground">
            <T>
              Only text changes and submodule references are shown. Review binary files and
              submodule contents separately in Git.
            </T>
          </p>
          {preview.status === "fast-forward" && (
            <div>
              <Button
                size="sm-multiline"
                variant="outline"
                disabled={busy}
                onClick={() => void review(preview)}
              >
                {gt`Approve fast-forward into ${{ target: preview.target }} at ${{ commit: preview.incoming.slice(0, 12) }}`}
              </Button>
            </div>
          )}
        </div>
      )}
    </PaneRow>
  );
}

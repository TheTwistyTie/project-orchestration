import type { ProjectOwnership } from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import { render } from "../../test/render";
import { ProjectReconciliation } from "./ProjectReconciliation";

it("keeps decisions through unrelated revisions and flags a changed basis", async () => {
  const local = {
    registry: "w",
    logicalId: "local",
    revision: 1,
    members: [],
    decisionLog: [
      { id: "old", statement: "Use one branch" },
      { id: "a", statement: "Use two", supersedes: "old" },
    ],
  } as unknown as ProjectOwnership;
  const peer = {
    ...local,
    registry: "m",
    decisionLog: [
      { id: "old2", statement: "Use one branch" },
      { id: "b", statement: "Use three", supersedes: "old2", at: "2026-12-01T12:00:00Z" },
    ],
  } as unknown as ProjectOwnership;
  const show = (revision: number) => (
    <ProjectReconciliation
      local={local}
      peer={{ ...peer, revision }}
      localName="PC"
      remoteName="Mac"
    />
  );
  await using screen = await render(show(1));
  await expect.element(screen.getByText("Divergent replacements")).toBeVisible();
  const label = screen.getByRole("combobox", { name: /Review decision/ });
  await label.selectOptions("different");
  await expect.element(label).toHaveValue("different");
  await screen.rerender(show(2));
  await expect.element(label).toHaveValue("different");
  await screen.rerender(
    <ProjectReconciliation
      local={{ ...local, decisionLog: [] }}
      peer={peer}
      localName="PC"
      remoteName="Mac"
    />,
  );
  await expect.element(screen.getByText(/Reviewed earlier/)).toBeVisible();
  await screen.rerender(show(1));
  await expect.element(label).toHaveValue("different");
  await label.selectOptions("defer");
});

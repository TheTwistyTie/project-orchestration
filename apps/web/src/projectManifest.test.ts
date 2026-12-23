import { it, expect } from "vite-plus/test";
import { parseManifest } from "./projectManifest";
const manifest = {
  version: 1,
  projectId: "89cc7e80-1241-4d70-92ab-266e9e60537f",
  name: "Orchard",
  repositories: ["team/orchard"],
};
it("recognizes a shared UUID across clones and renames", () => {
  expect(parseManifest(JSON.stringify(manifest))).toEqual(manifest);
  expect(parseManifest(JSON.stringify({ ...manifest, name: "Web" }))?.projectId).toBe(
    manifest.projectId,
  );
});
it("rejects unknown fields, local paths, invalid IDs, credentials and future versions", () => {
  for (const patch of [
    { version: 2 },
    { projectId: "bad" },
    { secret: "unsafe" },
    { repositories: ["C:/work"] },
    { repositories: ["../work"] },
    { repositories: ["https://user@host/repo"] },
  ])
    expect(parseManifest(JSON.stringify({ ...manifest, ...patch }))).toBeNull();
});

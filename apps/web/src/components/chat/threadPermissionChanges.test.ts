import { RuntimeRequestId } from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import {
  respondOnce,
  useApprovalResponses,
  requestThreadPermission,
  usePermissionChanges,
} from "./threadPermissionChanges";

it("serializes permission picks for one host and keeps other hosts independent", async () => {
  const a = "one:thread",
    b = "two:thread";
  const gate = Promise.withResolvers<boolean>();
  const pending = requestThreadPermission(a, "full-access", () => gate.promise);
  expect(usePermissionChanges.getState().get(a)?.pending).toBe(true);
  await requestThreadPermission(a, "auto", async () => {
    throw new Error("duplicate mutation");
  });
  await requestThreadPermission(b, "approval-required", async () => true);
  expect(usePermissionChanges.getState().get(b)).toEqual({
    mode: "approval-required",
    pending: false,
  });
  gate.resolve(false);
  await pending;
  expect(usePermissionChanges.getState().has(a)).toBe(false);
  await requestThreadPermission(b, "full-access", async () => false);
  expect(usePermissionChanges.getState().get(b)?.mode).toBe("approval-required");
});

it("shares in-flight approvals only within the same device and thread and releases after failure", async () => {
  const gate = Promise.withResolvers<boolean>();
  const id = RuntimeRequestId.make("decision");
  const pending = respondOnce("host:thread", id, () => gate.promise);
  expect(useApprovalResponses.getState().get("host:thread")).toEqual([id]);
  expect(await respondOnce("host:thread", id, async () => false)).toBeUndefined();
  expect(await respondOnce("other:thread", id, async () => true)).toBe(true);
  gate.reject(new Error("offline"));
  await expect(pending).rejects.toThrow("offline");
  expect(useApprovalResponses.getState().size).toBe(0);
  expect(await respondOnce("host:thread", id, async () => true)).toBe(true);
});

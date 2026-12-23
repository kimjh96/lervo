import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

const start = vi.hoisted(() => ({ deliver: undefined as (() => void) | undefined }));
vi.mock("../src/work-move-resident.js", () => ({
  moveOldRecordsAtStart: () => async (deliver: () => void) => {
    start.deliver = deliver;
  },
}));

import { residentWorkLink } from "../src/work-link-resident.js";
import { WorkRoom } from "../src/work-room.js";

let root: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

it("holds the work room until the old records let deliveries go (ADR-0700)", async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-work-link-start-"));
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", root);
  const first = vi.spyOn(WorkRoom.prototype, "first");
  residentWorkLink(
    () => undefined,
    () => undefined,
  );
  let open = false;
  const held = (first.mock.results[0]!.value as Promise<unknown>).then(() => (open = true));
  await vi.waitFor(() => expect(start.deliver).toBeDefined());
  await new Promise((settle) => setTimeout(settle, 20));
  expect(open).toBe(false);
  start.deliver!();
  await held;
  expect(open).toBe(true);
});

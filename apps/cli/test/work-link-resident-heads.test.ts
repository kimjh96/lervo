// ADR-0980 with the real registry, store, and watch: the resident link's looks go by where each
// watched repository's work events stand, and by nothing once the watch stopped.
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import { expect, it, vi } from "vitest";

import { residentWorkLink } from "../src/work-link-resident.js";
import { WatchedRecords, WorkEventHead } from "../src/work-records-watch.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const registered = async (): Promise<string> => {
  const { root } = await repository();
  await registerRepository({
    registryPath: defaultRepositoryRegistryPath(),
    repositoryRoot: root,
  });
  return root;
};

it("lets a repository rest at the resident link's next look while its records stand still", async () => {
  await registered();
  const looks: string[] = [];
  const link = residentWorkLink(
    (line) => {
      if (line.startsWith("work_look ")) looks.push(line);
    },
    () => undefined,
  );
  const session = "a-session-with-no-record";
  const watch = link.watch(() => undefined, { running: [session], unknown: [] });
  try {
    await vi.waitFor(() => expect(looks).toHaveLength(1), { timeout: 20_000 });
    expect(looks[0]).toContain(" repositories=1 resting=0 ");
    // Its turn ended, which asks for a look and changes no record of the repository.
    link.exited(session);
    await vi.waitFor(() => expect(looks.length).toBeGreaterThan(1), { timeout: 20_000 });
    expect(looks.at(-1)).toContain(" repositories=0 resting=1 ");
  } finally {
    watch.stop();
  }
});

it("knows where the records stand only while they are watched", async () => {
  const root = await registered();
  const records = new WatchedRecords(() => undefined);
  expect(records.head(root)).toBeNull();
  const stopFirst = await records.watch(() => undefined);
  const stopSecond = await records.watch(() => undefined);
  expect(records.head(root)).toEqual(expect.any(Number));
  // The later watch keeps its own head when the earlier one stops.
  stopFirst();
  expect(records.head(root)).toEqual(expect.any(Number));
  stopSecond();
  // Its store is closed, so its head is dropped, not asked and found unreadable.
  const read = vi.spyOn(WorkEventHead.prototype, "read");
  try {
    expect(records.head(root)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});

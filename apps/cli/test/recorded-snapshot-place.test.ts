import { expect, it } from "vitest";

import {
  hasReplicatedWorkstreamOrigin,
  recordedSnapshotPlace,
} from "../src/workstream-snapshot-history.js";

type Recorded = {
  id?: string;
  revision: number;
  hash: string;
  previous: string | null;
  kind?: string;
};

/** A store of snapshot events, oldest first, that counts the events its readers decode. */
function storage(recorded: Recorded[]) {
  const events = recorded.map(
    ({ id = "wks_a", revision, hash, previous, kind = "update" }, index) => ({
      seq: index + 1,
      type: "workstream.snapshot.recorded",
      payload: {
        workstreamId: id,
        revision,
        snapshotContentHash: hash,
        previousSnapshotContentHash: previous,
        changeKind: kind,
      },
    }),
  );
  const read = { count: 0 };
  return {
    read,
    store: {
      events: {
        list: () => [],
        listNewestFirst: ({ limit = 100, beforeSeq = Infinity }) => {
          const page = events
            .filter((event) => event.seq < beforeSeq)
            .reverse()
            .slice(0, limit);
          read.count += page.length;
          return page;
        },
      },
    } as never,
  };
}

const chain = (length: number): Recorded[] =>
  Array.from({ length }, (_, index) => ({
    revision: index + 1,
    hash: `h${index + 1}`,
    previous: index === 0 ? null : `h${index}`,
  }));

const place = (recorded: Recorded[], revision: number, contentHash: string) =>
  recordedSnapshotPlace(storage(recorded).store, { workstreamId: "wks_a", revision, contentHash });

it("continues a snapshot the newest one descends from, across other workstreams' events", () => {
  const recorded = chain(9).flatMap((event) => [
    event,
    { id: "wks_b", revision: 1, hash: `other-${event.hash}`, previous: null },
  ]);
  expect(place(recorded, 9, "h9")).toBe("continued");
  expect(place(recorded, 1, "h1")).toBe("continued");
});

it("finds the losing side of two updates of one revision diverged", () => {
  const recorded = [
    ...chain(2),
    { revision: 2, hash: "h2-later", previous: "h1" },
    { revision: 3, hash: "h3-later", previous: "h2-later" },
  ];
  expect(place(recorded, 2, "h2")).toBe("diverged");
  expect(place(recorded, 2, "h2-later")).toBe("continued");
  expect(place(recorded, 1, "h1")).toBe("continued");
});

it("reports a snapshot no event recorded", () => {
  expect(place(chain(3), 2, "edited")).toBe("unrecorded");
  expect(place(chain(3), 4, "not-recorded-yet")).toBe("unrecorded");
  expect(place([], 1, "h1")).toBe("unrecorded");
});

it("reads what was recorded since the snapshot, not the whole history", () => {
  const { store, read } = storage(chain(5_000));
  const snapshot = { workstreamId: "wks_a", revision: 4_990, contentHash: "edited" };
  expect(recordedSnapshotPlace(store, snapshot)).toBe("unrecorded");
  expect(read.count).toBeLessThanOrEqual(104);
});

it("ends at the start of the workstream, whose predecessor may be another workstream's", () => {
  const older = chain(5_000).map((event) => ({ ...event, id: "wks_b" }));
  const start = { revision: 1, hash: "start", previous: "h5000" };
  const { store, read } = storage([...older, start]);
  const snapshot = { workstreamId: "wks_a", revision: 1, contentHash: "edited" };
  expect(recordedSnapshotPlace(store, snapshot)).toBe("unrecorded");
  expect(hasReplicatedWorkstreamOrigin(store, "wks_a")).toBe(false);
  // Each read decodes its first page only.
  expect(read.count).toBe(8);
});

it("finds the event that imported a workstream without reading what came before it", () => {
  const imported = (position: number) =>
    chain(5_000).map((event) =>
      event.revision === position ? { ...event, kind: "hub_replication_import" } : event,
    );
  const { store, read } = storage(imported(4_990));
  expect(hasReplicatedWorkstreamOrigin(store, "wks_a")).toBe(true);
  expect(read.count).toBeLessThanOrEqual(104);
  expect(hasReplicatedWorkstreamOrigin(store, "wks_b")).toBe(false);
  expect(hasReplicatedWorkstreamOrigin(storage(chain(3)).store, "wks_a")).toBe(false);
});

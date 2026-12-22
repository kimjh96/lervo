import type { WorkstreamSnapshot } from "@lervo/schemas";
import { validateSchema } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import { applyJsonMergePatch, deriveWorkstreamRevision } from "../src/workstream-revision.js";

const current: WorkstreamSnapshot = {
  schemaVersion: 1,
  workstreamId: "wks_0123456789abcdef01234567",
  revision: 7,
  status: "active",
  title: "Revision fixture",
  objective: "Exercise server-owned bookkeeping.",
  nextActions: ["First action.", "Second action."],
  blockers: [],
  notes: Array.from({ length: 30 }, (_, index) => `note ${index}`),
  references: [{ path: "docs/a.md", label: "A" }],
  origin: {
    kind: "created",
    sourceArtifactId: null,
    sourceContentHash: null,
    sourcePathDigest: null,
  },
  updatedAt: "2026-10-02T00:00:00.000Z",
};

const bookkeeping = {
  recordedAt: "2026-10-05T12:00:00.000Z",
  repositoryHead: { commit: "a".repeat(40), observedAt: "2026-10-05T12:00:00.000Z" },
};

describe("workstream revision derivation", () => {
  it("implements RFC 7386 merge semantics", () => {
    expect(
      applyJsonMergePatch(
        { a: "b", c: { d: "e", f: "g" }, list: [1, 2] },
        { a: "z", c: { f: null }, list: [3] },
      ),
    ).toEqual({ a: "z", c: { d: "e" }, list: [3] });
    expect(applyJsonMergePatch({ a: 1 }, ["replace"])).toEqual(["replace"]);
  });

  it("stamps revision, update time, and HEAD on the server and ignores caller stamps", () => {
    const derived = deriveWorkstreamRevision({
      current,
      change: {
        kind: "patch",
        value: { nextActions: ["Only action."], updatedAt: "2020-01-01T00:00:00.000Z" },
      },
      bookkeeping,
    });
    expect(derived.blockers).toEqual([]);
    expect(derived.snapshot).toMatchObject({
      revision: 8,
      updatedAt: bookkeeping.recordedAt,
      repositoryHead: bookkeeping.repositoryHead,
      nextActions: ["Only action."],
      references: current.references,
      workstreamId: current.workstreamId,
      origin: current.origin,
    });
    expect(validateSchema("workstreamSnapshot", derived.snapshot).valid).toBe(true);
  });

  it("accepts a full snapshot without bookkeeping fields and carries identity", () => {
    const {
      schemaVersion: _schema,
      workstreamId: _id,
      origin: _origin,
      revision: _revision,
      updatedAt: _at,
      ...semantic
    } = current;
    const derived = deriveWorkstreamRevision({
      current,
      change: { kind: "snapshot", value: { ...semantic, status: "completed" } },
      bookkeeping: { ...bookkeeping, repositoryHead: null },
    });
    expect(derived.blockers).toEqual([]);
    expect(derived.snapshot).toMatchObject({
      schemaVersion: 1,
      workstreamId: current.workstreamId,
      revision: 8,
      status: "completed",
      updatedAt: bookkeeping.recordedAt,
    });
    expect(derived.snapshot).not.toHaveProperty("repositoryHead");
    expect(derived.snapshot).not.toHaveProperty("notes");
  });

  it("rejects a stale revision assertion and identity or origin rewrites", () => {
    const codes = (value: unknown) =>
      deriveWorkstreamRevision({
        current,
        change: { kind: "patch", value },
        bookkeeping,
      }).blockers.map((blocker) => blocker.code);
    expect(codes({ revision: 8 })).toEqual([]);
    expect(codes({ revision: 7 })).toEqual(["invalid_revision"]);
    expect(codes({ workstreamId: "wks_ffffffffffffffffffffffff" })).toEqual(["identity_changed"]);
    expect(codes({ origin: { kind: "successor" } })).toEqual(["origin_changed"]);
    expect(codes("not an object")).toEqual(["invalid_patch"]);
    expect(codes({ appendNotes: ["A fact."] })).toEqual(["notes_retired"]);
    expect(codes({ notes: ["A fact."] })).toEqual(["notes_retired"]);
    expect(codes({ notes: null })).toEqual([]);
    expect(codes({ notes: current.notes })).toEqual([]);
    expect(codes({ notes: [...(current.notes ?? []), "A fact."] })).toEqual(["notes_retired"]);
  });

  it("drops the notes an earlier snapshot kept and counts them, since ADR-0866 retired notes", () => {
    expect(validateSchema("workstreamSnapshot", { ...current, droppedNoteCount: 3 }).valid).toBe(
      true,
    );
    const derived = deriveWorkstreamRevision({
      current: { ...current, droppedNoteCount: 3 },
      change: { kind: "patch", value: { nextActions: ["Only action."] } },
      bookkeeping,
    });
    expect(derived.blockers).toEqual([]);
    expect(derived.retiredNoteCount).toBe(30);
    expect(derived.snapshot).not.toHaveProperty("notes");
    expect(derived.snapshot).not.toHaveProperty("droppedNoteCount");
    expect(validateSchema("workstreamSnapshot", derived.snapshot).valid).toBe(true);
    const next = deriveWorkstreamRevision({
      current: derived.snapshot as WorkstreamSnapshot,
      change: { kind: "patch", value: { nextActions: ["Next action."] } },
      bookkeeping,
    });
    expect(next.retiredNoteCount).toBe(0);
  });
});

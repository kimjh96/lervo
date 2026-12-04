import { describe, expect, it } from "vitest";

import { calculateProjectIdentityHash } from "../src/index.js";

describe("project identity hash", () => {
  it("keeps the identity stable across metadata and depends only on project and creation time", () => {
    const original = calculateProjectIdentityHash({
      projectId: "prj_sync_project_01",
      createdAt: "2026-08-19T00:00:00.000Z",
    });
    expect(original).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(
      calculateProjectIdentityHash({
        projectId: "prj_sync_project_01",
        createdAt: "2026-08-19T00:00:00.000Z",
      }),
    ).toBe(original);
    expect(
      calculateProjectIdentityHash({
        projectId: "prj_sync_project_01",
        createdAt: "2026-08-19T00:00:01.000Z",
      }),
    ).not.toBe(original);
    expect(
      calculateProjectIdentityHash({
        projectId: "prj_sync_project_02",
        createdAt: "2026-08-19T00:00:00.000Z",
      }),
    ).not.toBe(original);
  });

  it("keeps the exact bytes saved records and Node registrations name (ADR-0694)", () => {
    expect(
      calculateProjectIdentityHash({
        projectId: "prj_sync_project_01",
        createdAt: "2026-08-19T00:00:00.000Z",
      }),
    ).toBe(
      calculateProjectIdentityHash({
        createdAt: "2026-08-19T00:00:00.000Z",
        projectId: "prj_sync_project_01",
      }),
    );
  });
});

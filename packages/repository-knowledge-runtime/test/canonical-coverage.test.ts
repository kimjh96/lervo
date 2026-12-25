import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { canonicalCoverageComplete } from "../src/canonical-coverage.js";
import type { ParkedConvergenceSource } from "../src/convergence-parking.js";

const A = { path: "docs/a.md", contentHash: sha256("a") };
const B = { path: "docs/b.md", contentHash: sha256("b") };
const settled = (source: typeof A, disposition = "covered") => ({ ...source, disposition });
const parked = (source: typeof A, stage: ParkedConvergenceSource["stage"]) =>
  ({ ...source, stage }) as ParkedConvergenceSource;

describe("whether canonical review settled every expected source", () => {
  it.each(["no_change", "covered", "candidate"])("accepts the disposition %s", (disposition) => {
    expect(canonicalCoverageComplete([settled(A, disposition)], [A], [])).toBe(true);
  });

  it("refuses a missing source, other bytes, an open disposition, and a repeated source", () => {
    expect(canonicalCoverageComplete([settled(A)], [A, B], [])).toBe(false);
    expect(
      canonicalCoverageComplete([settled({ ...A, contentHash: sha256("other") })], [A], []),
    ).toBe(false);
    expect(canonicalCoverageComplete([settled(A, "unknown")], [A], [])).toBe(false);
    expect(canonicalCoverageComplete([settled(A), settled(A)], [A, B], [])).toBe(false);
  });

  it("asks nothing of a source canonical review parked, and still asks after a normalization park", () => {
    expect(canonicalCoverageComplete([settled(A)], [A, B], [parked(B, "canonical")])).toBe(true);
    expect(canonicalCoverageComplete([settled(A)], [A, B], [parked(B, "normalization")])).toBe(
      false,
    );
  });
});

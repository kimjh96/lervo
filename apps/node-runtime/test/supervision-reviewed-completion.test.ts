import { describe, expect, it } from "vitest";
import {
  assertReviewedCompletion,
  type PendingCompletion,
} from "../src/supervision-reviewed-completion.js";

type Installed = Parameters<typeof assertReviewedCompletion>[0];

const state = (
  contentHash: string,
  snapshot: { workstreamId: string; revision: number; status: string },
) => ({ contentHash, snapshot }) as NonNullable<Installed>;

const pending: PendingCompletion = {
  original: state("sha256:before", { workstreamId: "wst_1", revision: 4, status: "active" }),
  desiredSnapshotHash: "sha256:after",
};
const completed = { workstreamId: "wst_1", revision: 5, status: "completed" };

describe("assertReviewedCompletion", () => {
  it("accepts the reviewed completion one revision later", () => {
    expect(() => assertReviewedCompletion(state("sha256:after", completed), pending)).not.toThrow();
  });

  it.each<[string, Installed]>([
    ["no snapshot", null],
    ["other bytes", state("sha256:other", completed)],
    ["another workstream", state("sha256:after", { ...completed, workstreamId: "wst_2" })],
    ["a skipped revision", state("sha256:after", { ...completed, revision: 6 })],
    ["a snapshot not completed", state("sha256:after", { ...completed, status: "active" })],
  ])("refuses %s", (_case, installed) => {
    expect(() => assertReviewedCompletion(installed, pending)).toThrow(
      "differ from their reviewed transition",
    );
  });
});

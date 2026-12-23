import { expect, it } from "vitest";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import { withStopCauseStatus } from "../src/stage-failure-cause.js";

const status = { state: "attention_required", reason: "knowledge_apply_failed" } as never;

function stopped(record: unknown) {
  const content = new TextEncoder().encode(canonicalJson(record));
  const dependencyHash = sha256(content);
  const storage = {
    events: {},
    artifacts: {
      get: async (uri: string) => {
        if (uri !== `lervo-cas://sha256/${dependencyHash.slice(7)}`) throw new Error("missing");
        return content;
      },
    },
  } as never;
  const replay = () => [{ outcome: null, latest: { payload: { dependencyHash } } }] as never;
  return withStopCauseStatus(storage, status, replay);
}

it("names the cause a stopped stage's record keeps under its own code", async () => {
  expect(
    await stopped({ kind: "stage_failure", cause: { code: "ENOSPC", name: "Error" } }),
  ).toMatchObject({ failureCause: { code: "ENOSPC", name: "Error" } });
  expect(
    await stopped({ kind: "stage_failure", cause: { code: "no such /path", name: "Error" } }),
  ).toMatchObject({ failureCause: { code: null, name: "Error" } });
});

it("adds nothing when no cause is recorded", async () => {
  for (const record of [
    { kind: "stage_failure" },
    { kind: "stage_failure", cause: { code: null, name: null } },
    { kind: "other", cause: { code: "ENOSPC", name: "Error" } },
  ])
    expect(await stopped(record)).toEqual(status);
});

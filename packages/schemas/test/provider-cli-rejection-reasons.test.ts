import { expect, it } from "vitest";

import { validateSchema } from "../src/index.js";

const hash = `sha256:${"a".repeat(64)}`;

function payload(reason: string) {
  return {
    provider: "claude",
    version: "2.1.308",
    executableHash: hash,
    reason,
    exposedTools: [],
    hostLabel: "macos",
    rejectedAt: "2026-12-08T00:00:00.000Z",
  };
}

function envelope(schemaVersion: number, reason: string) {
  return {
    eventId: "evt_provider_cli_rejected_01",
    projectId: "prj_provider_cli_rejected",
    runId: "run_provider_cli_admission",
    sessionId: "ses_provider_cli_admission",
    seq: 1,
    type: "provider.cli.rejected",
    occurredAt: "2026-12-08T00:00:00.000Z",
    actor: { kind: "system" },
    schemaVersion,
    policyVersion: hash,
    payload: payload(reason),
    previousHash: null,
    eventHash: hash,
  };
}

const valid = (name: string, value: unknown) => validateSchema(name as never, value).valid;

it("names an unfinished post-probe identity check only from schema 26", () => {
  expect(valid("providerCliRejectedEventPayload", payload("identity_check_unfinished"))).toBe(true);
  expect(valid("event", envelope(26, "identity_check_unfinished"))).toBe(true);
  expect(valid("event", envelope(25, "identity_check_unfinished"))).toBe(false);
  expect(valid("event", envelope(4, "identity_check_unfinished"))).toBe(false);
  expect(valid("event", envelope(4, "identity_changed"))).toBe(true);
  expect(valid("event", envelope(26, "identity_changed"))).toBe(true);
});

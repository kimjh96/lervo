import { expect, it } from "vitest";

import { continuityAttentionItems } from "../src/knowledge-continuity-attention.js";
import { continuityRemediation } from "../src/knowledge-continuity-remediation.js";

const observedAt = "2026-11-28T06:00:00.000Z";
const RETIRED = "The Hub is retired (ADR-0694), so this cause no longer applies.";

it("reads every Hub cause an earlier release recorded as the retired-Hub advice (ADR-0694)", () => {
  for (const finding of [
    { code: "owner_host_hub_unusable", detail: "hub_credential_absent" },
    { code: "owner_host_hub_unusable", detail: "hub_forbidden" },
    { code: "hub_unavailable", detail: "hub_unreachable" },
    { code: "definition_exchange_unavailable", detail: "hub_definitions_unsupported" },
  ] as const) {
    const [item, ...rest] = continuityAttentionItems(
      [{ ...finding, severity: "attention" }],
      observedAt,
    );
    expect(rest).toEqual([]);
    // No Hub credential is the owner's to issue any more, so none is a credential notice.
    expect(item).toMatchObject({ state: "observed", requiresUserAction: false, blocking: false });
    expect(item!.instruction).toContain(RETIRED);
    expect(item!.instruction).not.toContain("hub-sync.token");
  }
});

it("reports Hub settings an earlier release left, never their path (ADR-0694)", () => {
  const [item] = continuityAttentionItems(
    [{ code: "hub_settings_unused", severity: "attention", detail: null }],
    observedAt,
  );
  expect(item).toMatchObject({
    itemId: "knowledge_convergence_continuity_hub_settings_unused",
    state: "observed",
    actionOwner: "user",
    requiresUserAction: false,
    blocking: false,
  });
  expect(item!.instruction).toContain("nodes/<projectId>/config.json");
  expect(item!.instruction).toContain("nodes/<projectId>/secrets/hub-sync.token");
  expect(item!.instruction).toContain("Lervo no longer reads or deletes them");
  expect(item!.instruction).toContain("Back them up");
});

it("names the retired-Hub owner file as the cause of an unverifiable lease (ADR-0694)", () => {
  const retired = continuityRemediation({
    code: "lease_unverifiable",
    severity: "attention",
    detail: "convergence_owner_hub_retired",
  });
  expect(retired).toContain("still names the retired Hub");
  expect(retired).toContain("remove .lervo/state/knowledge/convergence-owner-host.json");
  expect(
    continuityRemediation({ code: "lease_unverifiable", severity: "attention", detail: null }),
  ).toContain("lervo knowledge convergence owner status");
});

it("shows another host maintaining the project too, with the one-host remedy (ADR-0694)", () => {
  const [item] = continuityAttentionItems(
    [{ code: "standalone_peer_active", severity: "attention", detail: null }],
    observedAt,
  );
  expect(item).toMatchObject({ state: "observed", requiresUserAction: false, blocking: false });
  expect(item!.instruction).toContain("30 minutes");
  expect(item!.instruction).toContain("stop knowledge maintenance on the other host");
  expect(item!.instruction).not.toContain("Hub credential");
  expect(item!.instruction).not.toContain("hubSyncEnabled");
});

import type { OperatingAttentionItemV1 } from "@lervo/application-contract";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { cliResidentAttentionItems } from "../src/cli-resident-attention.js";
import type { StaleCliResident } from "../src/cli-resident-inspection.js";
import { AGENT_MEMORY_UNATTRIBUTED } from "../src/memory-session-agent.js";
import { ownerAttention, type OwnerAttentionChecks } from "../src/owner-attention-read.js";
import { SESSION_BLOCK_SIZE } from "../src/session-block-size.js";
import {
  ruleComplianceUncheckedItems,
  turnJudgmentsUnreadableItem,
} from "../src/turn-judgment-attention.js";

const observed = vi.hoisted(() => ({ stale: [] as unknown[], unknownCount: 0 }));
vi.mock("../src/cli-resident-inspection.js", async (original) => ({
  ...(await original<object>()),
  observeCliResidents: () => Promise.resolve({ status: "observed", ...observed }),
}));

const now = new Date("2026-12-23T00:00:00.000Z");
let root = "";
const place = () => ({ repositoryRoot: root, projectId: "prj_attention", now });
/** A check that raises `items`. */
const raises =
  (...items: OperatingAttentionItemV1[]) =>
  () =>
    Promise.resolve({ items });
const using = (checks: OwnerAttentionChecks) => ownerAttention(place(), checks);

const resident = (kind: StaleCliResident["resident"], processId: number): StaleCliResident => ({
  resident: kind,
  processId,
  runningVersion: "0.105.3",
  installedVersion: "0.105.4",
  startedAt: "2026-12-22T00:00:00.000Z",
  ageSeconds: 86_400,
});

/** Writes `text` where the repository keeps a private record. */
async function record(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true, mode: 0o700 });
  await writeFile(join(root, path), text, { mode: 0o600 });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-owner-attention-"));
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "user-state"));
  observed.stale = [];
  observed.unknownCount = 0;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("names the next step a person takes, and leaves out what an agent does", async () => {
  const unchecked = ruleComplianceUncheckedItems([], [{ at: now.toISOString() }], now);
  expect(unchecked).toHaveLength(1);
  const result = await using({
    agents: raises(...unchecked),
    newer: raises(turnJudgmentsUnreadableItem("entry")),
    residents: raises(
      ...cliResidentAttentionItems({
        status: "observed",
        stale: [resident("host_follow", 7)],
        unknownCount: 0,
      } as never),
    ),
  });
  expect(result.unread).toEqual([]);
  expect(result.items).toEqual([
    expect.objectContaining({
      code: "turn_judgments_unreadable",
      command: "lervo host upgrade --follow --apply --once",
      reason: "entry",
    }),
    {
      id: "cli_resident_stale_7",
      code: "cli_resident_stale",
      path: null,
      name: "lervo host follow",
      command: expect.stringContaining("launchctl kickstart -k gui/$UID/"),
      reason: "host_follow",
    },
  ]);
});

it("offers no command for a record a person repairs", async () => {
  const { items } = await using({ broken: raises(turnJudgmentsUnreadableItem("json")) });
  expect(items).toEqual([expect.objectContaining({ command: null, reason: "json" })]);
});

it("names a check that failed and keeps what the others found", async () => {
  const result = await using({
    fails: () => Promise.reject(new Error("EACCES")),
    partly: () => Promise.resolve({ items: [], partial: true }),
    finds: raises(turnJudgmentsUnreadableItem("file")),
  });
  expect(result.items.map(({ code }) => code)).toEqual(["turn_judgments_unreadable"]);
  expect(result.unread).toEqual(["fails", "partly"]);
});

it("says a record that is there and does not read is unread, never clear", async () => {
  const before = await ownerAttention(place());
  expect(before.unread).not.toContain("agent_memory_unattributed");
  expect(before.unread).not.toContain("session_block_unsupported");
  await record(AGENT_MEMORY_UNATTRIBUTED, "{");
  await record(SESSION_BLOCK_SIZE, "[]");
  expect((await ownerAttention(place())).unread).toEqual(
    expect.arrayContaining(["agent_memory_unattributed", "session_block_unsupported"]),
  );
});

it("leaves an outdated core to the application's own restart", async () => {
  observed.stale = [resident("application_serve", 1), resident("knowledge_worker", 2)];
  observed.unknownCount = 1;
  const { items, unread } = await ownerAttention(place());
  const shown = items.filter(({ code }) => code === "cli_resident_stale");
  expect(shown.map(({ name }) => name)).toEqual(["lervo knowledge worker"]);
  // A resident whose version could not be told is not one that is current.
  expect(unread).toContain("cli_resident_stale");
});

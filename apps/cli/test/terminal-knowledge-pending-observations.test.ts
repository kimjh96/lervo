// ADR-0900: each delivery waits in a private file of its own, oldest first, up to a bound.
import { mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import {
  keepPendingKnowledgeObservation,
  listPendingKnowledgeObservations,
  MAXIMUM_OBSERVATION_WAIT_MS,
  MAXIMUM_WAITING_OBSERVATIONS,
  removePendingKnowledgeObservations,
} from "../src/terminal-knowledge-pending-observations.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";

const target = {
  provider: "claude" as const,
  providerSessionId: "session-1",
  transcriptPath: "/transcripts/session-1.jsonl",
};
const delivery = (second: number, ruleIds = ["rule_a"]) => ({
  turnDigest: `sha256:${String(second).padStart(64, "0")}`,
  version: 3,
  deliveredAt: new Date(Date.UTC(2026, 11, 22, 0, 0, second)).toISOString(),
  transcriptOffset: 10,
  rules: ruleIds.map((ruleId) => ({ ruleId, contentHash: "sha256:a" })),
});
const root = () => mkdtemp(resolve(tmpdir(), "lervo-pending-observations-"));
const folderOf = async (at: string) =>
  resolve((await knowledgeDeliveryStateDirectory(at, true))!, "pending");

it("keeps deliveries made at once apart, and lists them oldest first", async () => {
  const at = await root();
  expect(await listPendingKnowledgeObservations(at)).toEqual({ waiting: [], unreadable: [] });
  await Promise.all(
    [3, 1, 2, 1].map((second) => keepPendingKnowledgeObservation(at, target, delivery(second))),
  );
  const { waiting } = await listPendingKnowledgeObservations(at);
  expect(waiting.map(({ pending }) => pending)).toEqual([1, 1, 2, 3].map((n) => delivery(n)));
  expect(waiting[0]).toMatchObject(target);
  const folder = await folderOf(at);
  expect((await stat(folder)).mode & 0o777).toBe(0o700);
  expect((await stat(resolve(folder, waiting[0]!.name))).mode & 0o777).toBe(0o600);
  await removePendingKnowledgeObservations(at, [waiting[0]!.name]);
  expect((await listPendingKnowledgeObservations(at)).waiting).toHaveLength(3);
  // Nothing half written is left beside them.
  expect(await readdir(folder)).toHaveLength(3);
});

it("keeps nothing for a delivery that loaded no rule and no memory", async () => {
  const at = await root();
  expect(await keepPendingKnowledgeObservation(at, target, delivery(1, []))).toBe(false);
  expect((await listPendingKnowledgeObservations(at)).waiting).toEqual([]);
  const memory = [{ itemId: "memory_a", contentHash: "sha256:a", form: "text" as const }];
  const kept = { ...delivery(1, []), memory };
  expect(await keepPendingKnowledgeObservation(at, target, kept)).toBe(true);
  expect((await listPendingKnowledgeObservations(at)).waiting).toHaveLength(1);
});

it("keeps a delivery that only ended with the rules for every reply (ADR-0931)", async () => {
  const at = await root();
  const kept = { ...delivery(1, []), endingRules: delivery(1).rules };
  expect(await keepPendingKnowledgeObservation(at, target, kept)).toBe(true);
  expect((await listPendingKnowledgeObservations(at)).waiting[0]?.pending).toEqual(kept);
  const damaged = { ...delivery(2), endingRules: [{ ruleId: "rule_a" }] };
  await keepPendingKnowledgeObservation(at, target, damaged as typeof kept);
  const listed = await listPendingKnowledgeObservations(at);
  expect([listed.waiting.length, listed.unreadable.length]).toEqual([1, 1]);
});

it("drops the oldest delivery past the bound", async () => {
  const at = await root();
  await keepPendingKnowledgeObservation(at, target, delivery(0));
  const folder = await folderOf(at);
  const [first] = await readdir(folder);
  const uuid = first!.slice(16);
  await Promise.all(
    Array.from({ length: MAXIMUM_WAITING_OBSERVATIONS - 1 }, (_, index) =>
      writeFile(resolve(folder, `${900_000_000_000_000 + index}-${uuid}`), "{}"),
    ),
  );
  expect(await readdir(folder)).toContain(first);
  await keepPendingKnowledgeObservation(at, target, delivery(1));
  const names = await readdir(folder);
  expect(names).toHaveLength(MAXIMUM_WAITING_OBSERVATIONS);
  expect(names).not.toContain(first);
});

it("removes a write cut short once it is a day old, and no name it did not make", async () => {
  const at = await root();
  await keepPendingKnowledgeObservation(at, target, delivery(0));
  const folder = await folderOf(at);
  const [first] = await readdir(folder);
  const made = (deliveredAt: number) =>
    `${String(deliveredAt).padStart(15, "0")}${first!.slice(15)}.tmp`;
  const now = Date.parse(delivery(1).deliveredAt);
  const old = made(now - MAXIMUM_OBSERVATION_WAIT_MS);
  const recent = made(now - MAXIMUM_OBSERVATION_WAIT_MS + 1);
  const others = ["notes.tmp", "000000000000001-notes.tmp"];
  for (const name of [old, recent, ...others]) await writeFile(resolve(folder, name), "{");
  await keepPendingKnowledgeObservation(at, target, delivery(1));
  const names = await readdir(folder);
  expect(names).toHaveLength(5);
  expect(names).toEqual(expect.arrayContaining([first, recent, ...others]));
  expect(names).not.toContain(old);
});

it("names each file that does not read, with when it was made, and never follows a link", async () => {
  const at = await root();
  for (const second of [1, 2, 3, 4, 5])
    await keepPendingKnowledgeObservation(at, target, delivery(second));
  const folder = await folderOf(at);
  const names = (await readdir(folder)).sort();
  await writeFile(resolve(folder, names[0]!), "{");
  await writeFile(
    resolve(folder, names[1]!),
    JSON.stringify({ ...target, pending: { ...delivery(2), deliveredAt: "someday" } }),
  );
  await writeFile(
    resolve(folder, names[4]!),
    JSON.stringify({ ...target, pending: { ...delivery(5), toolUseId: 7 } }),
  );
  await rename(resolve(folder, names[2]!), resolve(at, "moved.json"));
  await symlink(resolve(at, "moved.json"), resolve(folder, names[2]!));
  const listed = await listPendingKnowledgeObservations(at);
  expect(listed.waiting.map(({ name }) => name)).toEqual([names[3]]);
  expect(listed.unreadable.map(({ name, at: made }) => [name, made])).toEqual(
    [1, 2, 3, 5].map((second) => [names[second - 1], Date.parse(delivery(second).deliveredAt)]),
  );
  await rm(folder, { recursive: true });
  await symlink(at, folder);
  await expect(listPendingKnowledgeObservations(at)).rejects.toThrow("Unsafe");
});

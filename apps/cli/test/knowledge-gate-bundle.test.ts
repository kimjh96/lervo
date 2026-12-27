// The built CLI's Git-hook gate as a hook runs it: a new process for one commit (pli_6867c925).
import { execFile } from "node:child_process";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { knowledgeStoreDirectoryOf, openKnowledgeStoreStorage } from "@lervo/project-storage";
import { acknowledgeKnowledge } from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it } from "vitest";

import { STARTUP_EFFECTS_VARIABLE } from "../src/startup-effects.js";
import { repository, sessionStart, storeEvents } from "./knowledge-delivery-fixture.js";

const run = promisify(execFile);
const builtDirectory = resolve(import.meta.dirname, "../dist");
const VALIDATOR_MEMBER = /^repository-runtime-validator-(.+)\.cjs$/u;
/** More ledger events than the 256 a read folds before it keeps its fold beside the store. */
const LEDGER_EVENTS = 300;
/** What a gate checks: the checkout's manifest, what the store's readers take, and its one record. */
const GATE_VALIDATORS = new Set([
  "project",
  "eventReaderCapabilities",
  "event",
  "knowledgeActionCheckedEventPayload",
]);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A copy of the built CLI with only the validators `kept` allows; loading another one fails. */
async function builtCli(kept: (validator: string) => boolean): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-gate-bundle-"));
  roots.push(root);
  await cp(builtDirectory, join(root, "dist"), {
    recursive: true,
    filter: (source) => {
      const validator = VALIDATOR_MEMBER.exec(basename(source))?.[1];
      return validator === undefined || kept(validator);
    },
  });
  await cp(resolve(builtDirectory, "../package.json"), join(root, "package.json"));
  return join(root, "dist/bin.js");
}

/** Runs an AI session's commit gate in a new process: what it wrote, and whether it refused. */
async function commitGate(entry: string, root: string) {
  return await run(process.execPath, [entry, "knowledge", "gate", "--action", "commit"], {
    cwd: root,
    env: {
      ...process.env,
      HOME: dirname(dirname(entry)),
      CLAUDE_CODE_SESSION_ID: "session-1",
      [STARTUP_EFFECTS_VARIABLE]: "skip",
    },
  }).then(
    ({ stderr }) => ({ code: 0, stderr }),
    ({ code, stderr }: { code: number; stderr: string }) => ({ code, stderr }),
  );
}

/** A gate that let the commit run and had nothing to say. */
const RAN = { code: 0, stderr: "" };

const outcomes = async (root: string) =>
  (await storeEvents(root, "knowledge.action.checked")).map(({ outcome }) => outcome);

async function fillLedger(root: string): Promise<void> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    for (let session = 1; session <= LEDGER_EVENTS; session += 1)
      await acknowledgeKnowledge(storage, {
        sessionDigest: `sha256:${session.toString(16).padStart(64, "0")}`,
        agentId: `agt_${"a".repeat(24)}`,
        version: 0,
        appliedRuleIds: [],
        checkoutRuleSetDigest: `sha256:${"c".repeat(64)}`,
        checkoutRules: [],
        now: new Date("2026-12-09T10:00:00.000Z"),
      });
  } finally {
    await storage.close();
  }
}

/** Makes the store's first acknowledgement unreadable, so a fold from the start meets it. */
async function breakFirstLedgerEvent(root: string): Promise<void> {
  const database = new DatabaseSync(join(await knowledgeStoreDirectoryOf(root), "events.sqlite"));
  try {
    // The store refuses an update, so its guard is set aside for this one.
    const guard = database
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'events_no_update'")
      .get() as { sql: string };
    database.exec("DROP TRIGGER events_no_update");
    const changed = database
      .prepare(
        "UPDATE events SET payload_json = '{}' WHERE seq = (SELECT min(seq) FROM events WHERE type = 'knowledge.delivery.acknowledged')",
      )
      .run();
    database.exec(guard.sql);
    expect(changed.changes).toBe(1);
  } finally {
    database.close();
  }
}

it("records its check with no validator but those of what it reads and writes", async () => {
  const root = await repository(32);
  await sessionStart(root, "startup");
  const ran = await commitGate(await builtCli((name) => GATE_VALIDATORS.has(name)), root);
  expect({ ran, outcomes: await outcomes(root) }).toEqual({ ran: RAN, outcomes: ["allowed"] });
}, 60_000);

it("records its check without reading the ledger from its first event again", async () => {
  const root = await repository(32);
  await sessionStart(root, "startup");
  await fillLedger(root);
  const entry = await builtCli(() => true);
  const folds = join(await knowledgeStoreDirectoryOf(root), "ledger");
  const before = await readdir(folds);
  expect(await commitGate(entry, root)).toEqual(RAN);
  // This test folds from its modules' own files, so the bundle keeps a fold of its own (ADR-0969).
  expect(await readdir(folds)).toHaveLength(before.length + 1);

  await breakFirstLedgerEvent(root);
  const next = await commitGate(entry, root);
  // Another install of the same fold rules folds on from the first one's fold (ADR-1017).
  const nextInstall = await commitGate(await builtCli(() => true), root);
  await rm(folds, { recursive: true });
  const fromStart = await commitGate(entry, root);
  expect({ next, nextInstall, fromStart }).toEqual({
    next: RAN,
    nextInstall: RAN,
    fromStart: { code: 3, stderr: expect.stringContaining("knowledge_gate_check_failed") },
  });
}, 60_000);

// A capture cycle over a knowledge store, with a provider that answers from the plans a test writes:
// what the owner's words mean, whether the check agrees, and how it judges two rules.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { GroundedDurableInstruction } from "@lervo/repository-knowledge";
import { afterEach, beforeEach } from "vitest";

import { enqueueInstructionCapture } from "../src/instruction-capture-queue.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import { checkoutFixture } from "./fixture.js";
import { activateEventWriter } from "./knowledge-store-checkout-fixture.js";
import { migrateRulesToStore } from "./rule-store-fixture.js";

const execute = promisify(execFile);
const fixtureProvider = resolve(
  import.meta.dirname,
  "../../../scripts/distribution/fixtures/instruction-capture-claude.mjs",
);

export const digest = (value: string) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;
export const messageOf = (turn: string) => `msg_${digest(turn).slice(7, 31)}`;

const fixtures: Array<{ storage: { close(): Promise<void> }; directory: string }> = [];
/**
 * Every fixture shares one project ID, so each test of the calling file gets its own host store: a
 * rule one test applies must not be current in the next one's.
 */
export function captureStoreScene(): void {
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  let state = "";
  beforeEach(async () => {
    state = await mkdtemp(resolve(tmpdir(), "lervo-capture-held-state-"));
    process.env.LERVO_USER_STATE_DIRECTORY = state;
  });
  afterEach(async () => {
    for (const f of fixtures.splice(0)) {
      await f.storage.close();
      await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await rm(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
}

/** What the fixture provider answers for one owner turn. */
export function captureAnswer(
  durableInstruction: Partial<GroundedDurableInstruction> &
    Pick<GroundedDurableInstruction, "title" | "statement">,
  coveredBy: string | null = null,
) {
  const grounded: GroundedDurableInstruction = {
    disposition: "canonical",
    speechAct: "directive",
    authority: "explicit_user",
    durability: "repository",
    operation: "add",
    scope: { kind: "repository", paths: [] },
    exceptions: [],
    risk: "low",
    conflict: "none",
    confidence: "high",
    reasonIds: ["owner_stated_repository_rule"],
    replaces: [],
    ...durableInstruction,
  };
  return {
    crossCheck: "agree",
    response: {
      schemaVersion: 1,
      captureClass: "durable_instruction",
      durableInstruction: grounded,
      coveredBy,
      decision: null,
      reasonIds: [],
    },
  };
}

/** A capture fixture whose store holds `rules`, as a migrated checkout's does. */
export async function storeCaptureFixture(
  answers: Record<string, unknown>,
  rules: Record<string, string>,
) {
  const base = await checkoutFixture(true, false, false, 0, 4);
  fixtures.push(base);
  const providerDirectory = resolve(base.directory, "capture-provider");
  await mkdir(providerDirectory, { recursive: true });
  const executable = resolve(providerDirectory, "claude");
  await copyFile(fixtureProvider, executable);
  await execute("chmod", ["0700", executable]);
  await activateEventWriter(base.root, 20);
  await migrateRulesToStore(base.root, new Map(Object.entries(rules)));
  const plan = (next: Record<string, unknown>) =>
    writeFile(resolve(providerDirectory, "instruction-capture-plan.json"), JSON.stringify(next));
  await plan(answers);
  /** Runs before each call of the cycle, as another writer can. */
  let beforeCall = async (): Promise<void> => {};
  const cycle = (now = new Date()) =>
    runInstructionCaptureCycle({
      storage: base.storage,
      provider: "claude",
      executable,
      admissionDirectory: base.admissionDirectory,
      signal: new AbortController().signal,
      liveWorkPending: async () => {
        await beforeCall();
        return false;
      },
      now: () => now,
    });
  return {
    ...base,
    cycle,
    /** Replaces what the provider answers for each owner turn. */
    plan,
    onEachCall: (run: () => Promise<void>) => void (beforeCall = run),
    /** Runs a shell line inside each call for `task`: it was sent and has no answer yet. */
    async insideCall(task: string, line: string): Promise<void> {
      const provider = resolve(providerDirectory, "answers.mjs");
      await rename(executable, provider);
      const asked = `case "$*" in *--version*) request= ;; *) request=$(cat) ;; esac`;
      const run = `case "$request" in *'"task":"${task}"'*) ${line} ;; esac`;
      const answer = `printf '%s' "$request" | "${provider}" "$@"`;
      await writeFile(executable, ["#!/bin/sh", asked, run, answer, ""].join("\n"), {
        mode: 0o700,
      });
    },
    sameWordsAnswer: (value: unknown) =>
      writeFile(resolve(providerDirectory, "same-words-plan.json"), JSON.stringify(value)),
    conflictAnswer: (value: unknown) =>
      writeFile(resolve(providerDirectory, "rule-conflict-plan.json"), JSON.stringify(value)),
    async calls(): Promise<Array<Record<string, unknown>>> {
      return (await readFile(resolve(providerDirectory, "instruction-capture-calls.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    async capture(said: { turn: string; at?: Date }) {
      await enqueueInstructionCapture({
        repositoryRoot: base.root,
        source: "terminal_prompt",
        provider: "claude",
        ownerTurn: said.turn,
        precedingAgentTurn: null,
        conversation: null,
        messageId: messageOf(said.turn),
        ...(said.at === undefined ? {} : { saidAt: said.at }),
        now: new Date(),
      });
      return cycle();
    },
  };
}

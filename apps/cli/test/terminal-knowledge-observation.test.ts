import { createHash } from "node:crypto";
import { appendFile, chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  observeTerminalKnowledgeDeliveries,
  settleKnowledgeObservations,
} from "../src/terminal-knowledge-observation.js";
import { readKnowledgeObserverFailures } from "../src/knowledge-observer-failures.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { withKnowledgeObserver } from "../src/terminal-knowledge-observer-lock.js";
import { promptKnowledge } from "../src/terminal-turn-start-knowledge.js";
import {
  knowledgeDeliveryStateDirectory,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import {
  MAXIMUM_REDELIVERIES,
  withoutUnobservedDeliveries,
} from "../src/terminal-knowledge-unobserved.js";
import { pathRule, repository, required, storeEvents, tool } from "./knowledge-delivery-fixture.js";

/** The kept failures; a record that does not read fails the test. */
const keptFailures = async (root: string) => {
  const reading = await readKnowledgeObserverFailures(root);
  if (reading.status !== "read")
    throw new Error(`the failure record does not read: ${reading.reason}`);
  return reading.failures;
};

/** A Claude Code transcript record of the context a hook added, as the model received it. */
function contextRecord(content: string): string {
  return `${JSON.stringify({
    type: "attachment",
    attachment: { type: "hook_additional_context", hookEvent: "PreToolUse", content: [content] },
  })}\n`;
}

describe("observing which delivered rules reached the model (ADR-0687)", () => {
  it("records observed only for rule text found whole in context the model received", () => {
    const pending = {
      turnDigest: `sha256:${"a".repeat(64)}`,
      version: 2,
      transcriptOffset: 10,
      rules: [
        { ruleId: "rule_a", contentHash: "sha256:a" },
        { ruleId: "rule_b", contentHash: "sha256:b" },
        { ruleId: "rule_c", contentHash: "sha256:old" },
      ],
    };
    const currentRules = new Map([
      ["rule_a", { contentHash: "sha256:a", text: "# A\n\nAlpha body.\n" }],
      ["rule_b", { contentHash: "sha256:b", text: "# B\n\nBeta body.\n" }],
      ["rule_c", { contentHash: "sha256:new", text: "# C\n\nGamma body.\n" }],
    ]);
    const contexts = [
      "Owner rule rule_a:\n# A\n\nAlpha body.\n\nOwner rule rule_c:\n# C\n\nGamma body.",
    ];
    expect(
      settleKnowledgeObservations({
        pending: [pending],
        transcriptSize: 99,
        contexts,
        currentRules,
      }),
    ).toEqual([
      {
        pending,
        observed: ["rule_a"],
        unknown: ["rule_b", "rule_c"],
        observedMemory: [],
        unknownMemory: [],
      },
    ]);
    // Nothing was written after the delivery yet, so it stays pending.
    expect(
      settleKnowledgeObservations({
        pending: [pending],
        transcriptSize: 10,
        contexts,
        currentRules,
      }),
    ).toEqual([]);
  });

  it("observes a pre-tool delivery from the session's transcript, once", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "session-1.jsonl",
    );
    await writeFile(transcriptPath, `${JSON.stringify({ type: "user", message: "hi" })}\n`);
    const read = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath },
    );
    const delivered = read.hookSpecificOutput!.additionalContext!;
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).observation?.pending,
    ).toHaveLength(1);

    // The provider writes the context it gave the model after the hook answered.
    await appendFile(transcriptPath, contextRecord(delivered));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const [observed] = await storeEvents(root, "knowledge.delivery.observed");
    // With no session start, the first read brings the required rule beside the path rule.
    expect(observed).toMatchObject({
      observedRuleIds: [required, pathRule],
      unknownRuleIds: [],
      evidence: "provider_transcript_match",
    });
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).observation?.pending,
    ).toEqual([]);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(0);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
  });

  it("records a delivery once, however many observers run or a hook rewrites the state", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "session-1.jsonl",
    );
    await writeFile(transcriptPath, "");
    const read = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath },
    );
    await appendFile(transcriptPath, contextRecord(read.hookSpecificOutput!.additionalContext!));
    const waiting = await readTerminalKnowledgeSession(root, "claude", "session-1");

    // Two observers at once: one runs, the other leaves the work to it.
    const counts = await Promise.all([
      observeTerminalKnowledgeDeliveries(root),
      observeTerminalKnowledgeDeliveries(root),
    ]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);

    // A hook that read the state before the observer settled it writes the entry back.
    await writeTerminalKnowledgeSession(root, "claude", "session-1", waiting);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(0);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).observation?.pending,
    ).toEqual([]);
  });

  it("keeps a run that cannot open the observer slot lock until a run succeeds (pli_85ab3e21)", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "session-1.jsonl",
    );
    await writeFile(transcriptPath, "");
    const read = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath },
    );
    await appendFile(transcriptPath, contextRecord(read.hookSpecificOutput!.additionalContext!));
    // The slot lock exists once an observer took it; another user's lock reads like this one.
    const lock = resolve(
      (await knowledgeDeliveryStateDirectory(root, true))!,
      "observer-slot.lock",
    );
    await withKnowledgeObserver(root, async () => null);
    await chmod(lock, 0o000);
    try {
      for (const at of ["2026-12-18T09:00:00.000Z", "2026-12-18T09:10:00.000Z"])
        await expect(observeTerminalKnowledgeDeliveries(root, new Date(at))).rejects.toMatchObject({
          code: "EACCES",
        });
    } finally {
      await chmod(lock, 0o600);
    }
    expect(await keptFailures(root)).toEqual([
      {
        step: "observer",
        code: expect.stringContaining("EACCES"),
        firstAt: "2026-12-18T09:00:00.000Z",
        lastAt: "2026-12-18T09:10:00.000Z",
        failures: 2,
      },
    ]);
    // Nothing was observed meanwhile; the next run observes it and clears the failure.
    expect(await storeEvents(root, "knowledge.delivery.observed")).toEqual([]);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    expect(await keptFailures(root)).toEqual([]);
  });

  it("queues nothing to observe for a provider without a knowledge reading", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "codex.jsonl",
    );
    await writeFile(transcriptPath, "");
    expect(
      await promptKnowledge({
        evidenceRoot: root,
        executionRoot: root,
        provider: "codex",
        providerSessionId: "codex-1",
        agentId: null,
        transcriptPath,
        deadline: performance.now() + 10_000,
        now: new Date(),
      }),
    ).toContain("Respond in Korean.");
    expect(
      (await readTerminalKnowledgeSession(root, "codex", "codex-1")).observation,
    ).toBeUndefined();
  });

  it("leaves a rule unknown when the transcript shows it cut short", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "session-1.jsonl",
    );
    await writeFile(transcriptPath, "");
    const read = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath },
    );
    const delivered = read.hookSpecificOutput!.additionalContext!;
    await appendFile(transcriptPath, contextRecord(delivered.slice(0, delivered.length - 20)));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const [observed] = await storeEvents(root, "knowledge.delivery.observed");
    // The cut falls in the last rule delivered, the rule for every action that follows the path
    // rule (ADR-0719); the one before it arrived whole.
    expect(observed).toMatchObject({ observedRuleIds: [pathRule], unknownRuleIds: [required] });
  });

  it("sends a delivery again when the transcript never showed it, as after a hook's deadline", async () => {
    const root = await repository();
    const transcriptPath = resolve(
      await mkdtemp(resolve(tmpdir(), "lervo-observe-transcript-")),
      "session-1.jsonl",
    );
    await writeFile(transcriptPath, "");
    let call = 0;
    // Each call is its own tool use, as the provider numbers them.
    const read = () =>
      tool(
        root,
        "Read",
        { file_path: resolve(root, "apps/a.ts") },
        { transcript_path: transcriptPath, tool_use_id: `toolu_read_${(call += 1)}` },
      );
    // The hook recorded its delivery, but past its deadline it printed nothing: the transcript
    // grows with the call and holds no context from it.
    await read();
    await appendFile(transcriptPath, `${JSON.stringify({ type: "user", message: "ran" })}\n`);
    expect((await read()).hookSpecificOutput?.additionalContext ?? "").not.toContain(required);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const [missed] = await storeEvents(root, "knowledge.delivery.observed");
    expect(missed).toMatchObject({ observedRuleIds: [], unknownRuleIds: [required, pathRule] });
    const after = await readTerminalKnowledgeSession(root, "claude", "session-1");
    expect(after.delivered[required]).toBeUndefined();
    expect(after.delivered[pathRule]).toBeUndefined();

    // The next call sends both again, and once they show, the session keeps them.
    const again = (await read()).hookSpecificOutput!.additionalContext!;
    expect(again).toContain(`Owner rule ${required}:`);
    expect(again).toContain(`Owner rule ${pathRule}:`);
    await appendFile(transcriptPath, contextRecord(again));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const kept = await readTerminalKnowledgeSession(root, "claude", "session-1");
    expect(Object.keys(kept.delivered)).toEqual(expect.arrayContaining([required, pathRule]));
    expect((await read()).hookSpecificOutput?.additionalContext ?? "").not.toContain(
      `Owner rule ${required}:`,
    );
  });

  it("releases only what the session still holds, at most a bounded number of times", () => {
    const pending = {
      turnDigest: `sha256:${"b".repeat(64)}`,
      version: 3,
      transcriptOffset: 0,
      rules: [
        { ruleId: "rule_a", contentHash: "sha256:a" },
        { ruleId: "rule_b", contentHash: "sha256:b-old" },
      ],
      memory: [
        { itemId: "memory_s", contentHash: "sha256:s", form: "subject" as const },
        { itemId: "memory_t", contentHash: "sha256:t", form: "text" as const },
      ],
    };
    const session: TerminalKnowledgeSession = {
      delivered: {
        rule_a: "sha256:a",
        // Delivered again with a newer text since: what the session holds now stays.
        rule_b: "sha256:b-new",
        memory_s: "subject:sha256:s",
        memory_t: "sha256:t",
      },
      deniedScopes: [],
      preToolHookObservedAt: null,
    };
    const settled = [
      { pending, unknown: ["rule_a", "rule_b"], unknownMemory: ["memory_s", "memory_t"] },
    ];
    const once = withoutUnobservedDeliveries(session, settled);
    expect(once.redelivered).toEqual(["rule_a", "memory_s", "memory_t"]);
    expect(once.session.delivered).toEqual({ rule_b: "sha256:b-new" });
    expect(once.session.redelivered).toEqual({
      "rule_a@sha256:a": 1,
      "memory_s@sha256:s": 1,
      "memory_t@sha256:t": 1,
    });
    // An item that never shows goes again a bounded number of times, then stays delivered.
    let current = session;
    for (let attempt = 0; attempt < MAXIMUM_REDELIVERIES; attempt += 1) {
      const next = withoutUnobservedDeliveries(current, settled).session;
      expect(next.delivered.rule_a).toBeUndefined();
      current = { ...next, delivered: { ...next.delivered, rule_a: "sha256:a" } };
    }
    const settledAfter = withoutUnobservedDeliveries(current, settled);
    expect(settledAfter.session.delivered.rule_a).toBe("sha256:a");
    expect(settledAfter.redelivered).not.toContain("rule_a");
  });

  it("reads a delivered set from before revision 2 as empty, once", async () => {
    const root = await repository();
    const directory = resolve(root, ".lervo/state/terminal-integration/knowledge-delivery");
    await mkdir(directory, { recursive: true });
    const digest = createHash("sha256").update("claude\0old-session").digest("hex").slice(0, 32);
    await writeFile(
      resolve(directory, `${digest}.json`),
      `${JSON.stringify({ delivered: { [required]: "sha256:never-shown" }, deniedScopes: ["action:x"], preToolHookObservedAt: "2026-12-04T00:00:00.000Z" })}\n`,
    );
    const old = await readTerminalKnowledgeSession(root, "claude", "old-session");
    expect(old.delivered).toEqual({});
    expect(old.deniedScopes).toEqual(["action:x"]);
    await writeTerminalKnowledgeSession(root, "claude", "old-session", {
      ...old,
      delivered: { [required]: "sha256:shown" },
    });
    expect((await readTerminalKnowledgeSession(root, "claude", "old-session")).delivered).toEqual({
      [required]: "sha256:shown",
    });
  });

  it("records nothing as delivered once the hook no longer answers with it", async () => {
    const root = await repository();
    const deliver = (answering: () => boolean, occasion: string) =>
      deliverTerminalKnowledge({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-late",
        calls: [{ kind: "read", paths: [] }],
        characterLimit: 1500,
        occasion,
        agentId: null,
        deadlineMs: Number.POSITIVE_INFINITY,
        now: new Date(),
        answering,
      });
    // Past its deadline the hook prints nothing, whatever the delivery work went on to choose.
    expect((await deliver(() => false, "late")).text).toContain(`Owner rule ${required}:`);
    expect((await readTerminalKnowledgeSession(root, "claude", "session-late")).delivered).toEqual(
      {},
    );
    expect(await storeEvents(root, "knowledge.delivery.recorded")).toEqual([]);
    // An answer the hook gives is recorded and kept.
    expect((await deliver(() => true, "on-time")).text).toContain(`Owner rule ${required}:`);
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-late")).delivered[required],
    ).toBeDefined();
    expect(await storeEvents(root, "knowledge.delivery.recorded")).toHaveLength(1);
  });
});

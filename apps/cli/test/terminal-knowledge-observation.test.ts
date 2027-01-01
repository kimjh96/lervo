import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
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
import {
  keepPendingKnowledgeObservation,
  listPendingKnowledgeObservations,
  type PendingKnowledgeObservation,
} from "../src/terminal-knowledge-pending-observations.js";
import { promptKnowledge } from "../src/terminal-session-knowledge.js";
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
import {
  heldCallRecord,
  otherRecord,
  resultRecord,
  shownCall,
  transcript,
} from "./claude-transcript-fixture.js";
import {
  commitRule,
  pathRule,
  repository,
  required,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

/** The kept failures; a record that does not read fails the test. */
const keptFailures = async (root: string) => {
  const reading = await readKnowledgeObserverFailures(root);
  if (reading.status !== "read")
    throw new Error(`the failure record does not read: ${reading.reason}`);
  return reading.failures;
};

/** Reads the path rule's file, as the tool use `id`, and returns the context the hook added. */
const readFileCall = async (root: string, transcriptPath: string, id = "toolu_Read") =>
  (
    await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath, tool_use_id: id },
    )
  ).hookSpecificOutput?.additionalContext ?? "";

const waitingIn = async (root: string) => (await listPendingKnowledgeObservations(root)).waiting;
const observations = (root: string) => storeEvents(root, "knowledge.delivery.observed");
const later = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);

describe("observing which delivered rules reached the model (ADR-0687)", () => {
  it("records observed only for rule text found whole in context the model received", () => {
    const pending = {
      turnDigest: `sha256:${"a".repeat(64)}`,
      version: 2,
      deliveredAt: "2026-12-22T00:00:00.000Z",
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
      // Given before this delivery, so it shows nothing of it.
      { at: 9, text: "Owner rule rule_b:\n# B\n\nBeta body." },
      {
        at: 10,
        text: "Owner rule rule_a:\n# A\n\nAlpha body.\n\nOwner rule rule_c:\n# C\n\nGamma body.",
      },
    ];
    const settle = (end: number | null, now: string) =>
      settleKnowledgeObservations({
        pending: [pending],
        prompts: [],
        transcript:
          end === null
            ? null
            : { end, contexts, promptContexts: [], repliedAt: null, answered: new Set() },
        current: { rules: currentRules, memory: new Map() },
        now: new Date(now),
      });
    expect(settle(99, "2026-12-22T00:01:00.000Z")).toEqual([
      {
        pending,
        observed: ["rule_a"],
        unknown: ["rule_b", "rule_c"],
        observedMemory: [],
        unknownMemory: [],
      },
    ]);
    // Nothing was written after the delivery yet, so it stays pending.
    expect(settle(10, "2026-12-22T23:59:59.999Z")).toEqual([]);
    expect(settle(null, "2026-12-22T23:59:59.999Z")).toEqual([]);
    // A day without that ends the wait: what never showed is recorded as unknown.
    expect(settle(null, "2026-12-23T00:00:00.000Z")).toMatchObject([
      { observed: [], unknown: ["rule_a", "rule_b", "rule_c"] },
    ]);
  });

  it("settles a call's delivery at the call's result, however far the transcript grew", () => {
    const pending = {
      turnDigest: `sha256:${"a".repeat(64)}`,
      version: 2,
      deliveredAt: "2026-12-22T00:00:00.000Z",
      transcriptOffset: 10,
      toolUseId: "toolu_a",
      rules: [{ ruleId: "rule_a", contentHash: "sha256:a" }],
    };
    const settle = (answered: string[], now = "2026-12-22T00:01:00.000Z") =>
      settleKnowledgeObservations({
        pending: [pending],
        prompts: [],
        transcript: {
          end: 9999,
          contexts: [],
          promptContexts: [],
          repliedAt: null,
          answered: new Set(answered),
        },
        current: { rules: new Map(), memory: new Map() },
        now: new Date(now),
      });
    expect(settle(["toolu_b"])).toEqual([]);
    expect(settle(["toolu_a"])).toMatchObject([{ unknown: ["rule_a"] }]);
    expect(settle(["toolu_b"], "2026-12-23T00:00:00.000Z")).toMatchObject([
      { unknown: ["rule_a"] },
    ]);
  });

  describe("a prompt's ending (ADR-0931)", () => {
    const rule = { ruleId: "rule_a", contentHash: "sha256:a" };
    const whole = "Owner rule rule_a:\n# A\n\nAlpha body.";
    const prompt = (minute: number, transcriptOffset: number): PendingKnowledgeObservation => ({
      turnDigest: `sha256:${String(minute).repeat(64)}`,
      version: 2,
      deliveredAt: `2026-12-22T00:0${minute}:00.000Z`,
      transcriptOffset,
      rules: [],
      endingRules: [rule],
    });
    /** Each settled prompt's place and whether its rule was observed. */
    const settle = (
      pending: PendingKnowledgeObservation[],
      promptContexts: { at: number; text: string }[],
      repliedAt: number | null,
      { prompts = pending, now = "2026-12-22T00:09:00.000Z" } = {},
    ) =>
      settleKnowledgeObservations({
        pending,
        prompts,
        transcript: {
          end: 9999,
          contexts: promptContexts,
          promptContexts,
          repliedAt,
          answered: new Set(),
        },
        current: {
          rules: new Map([["rule_a", { contentHash: "sha256:a", text: "# A\n\nAlpha body.\n" }]]),
          memory: new Map(),
        },
        now: new Date(now),
      }).map(({ pending: { transcriptOffset }, observed, unknown }) => {
        expect([...observed, ...unknown]).toEqual(["rule_a"]);
        return [transcriptOffset, observed.length];
      });
    const at = (...places: number[]) => places.map((place) => ({ at: place, text: whole }));
    const [first, second] = [prompt(1, 10), prompt(2, 50)];

    it("is settled once the model replied after its context, or after a day", () => {
      expect(settle([first], at(10), 11)).toEqual([[10, 1]]);
      expect(settle([first], at(10), 9)).toEqual([]);
      expect(settle([first], at(10), null)).toEqual([]);
      // The only context is an earlier prompt's, whatever the model wrote since.
      expect(settle([first], at(9), 99)).toEqual([]);
      const day = { now: "2026-12-23T00:01:00.000Z" };
      expect(settle([first], at(9), 99, day)).toEqual([[10, 0]]);
      expect(settle([first], at(10), null, day)).toEqual([[10, 1]]);
      // A context without the whole rule is not its context.
      expect(settle([first], [{ at: 10, text: "# A\n\nAlpha" }], 99)).toEqual([]);
    });

    it("takes one context, and no two prompts take the same", () => {
      const two = [first, second];
      expect(settle(two, at(20, 60), 70)).toEqual([
        [10, 1],
        [50, 1],
      ]);
      // The first one's never came: the second one's says nothing of it.
      expect(settle(two, at(60), 70)).toEqual([
        [10, 0],
        [50, 1],
      ]);
      // Only the first was answered.
      expect(settle(two, at(20), 30)).toEqual([[10, 1]]);
      expect(settle(two, at(20, 60), 30)).toEqual([[10, 1]]);
      // A prompt that came while the transcript was read keeps its own.
      expect(settle([first], at(60), 70, { prompts: two })).toEqual([[10, 0]]);
      // Another program's context, before or after, takes no prompt.
      const other = (place: number) => ({ at: place, text: "Another program's words." });
      expect(settle(two, [other(15), ...at(20), other(55), ...at(60), other(65)], 70)).toEqual([
        [10, 1],
        [50, 1],
      ]);
    });

    it("is found for prompts queued together, whose contexts all follow the last one's place", () => {
      const queued = [prompt(1, 10), prompt(2, 50), prompt(3, 50), prompt(4, 50)];
      const listed = [queued[2]!, queued[0]!, queued[3]!, queued[1]!];
      const outcome = (places: number[]) =>
        settle(listed, at(...places), 99)
          .map(([, count]) => count)
          .reduce((sum, count) => sum! + count!, 0);
      expect(outcome([60, 63, 66, 69])).toBe(4);
      // One is missing: as many are observed as contexts came, and the last prompt has one.
      expect(outcome([60, 63, 66])).toBe(3);
      expect(settle([queued[3]!, queued[1]!], at(60), 99, { prompts: listed })).toEqual([
        [50, 1],
        [50, 0],
      ]);
    });

    it("pairs contexts in the order of their prompts", () => {
      const changed = {
        ...prompt(3, 50),
        endingRules: [{ ruleId: "rule_a", contentHash: "sha256:old" }],
      };
      // The last prompt's rule changed since, so the last context can only be an earlier one's.
      expect(settle([first, second, changed], at(60, 63), 99)).toEqual([
        [10, 1],
        [50, 1],
      ]);
    });

    it("has nothing to do with a delivery that is no prompt's ending", () => {
      const { endingRules: _ending, ...loaded } = { ...prompt(2, 10), rules: [rule] };
      const call = { ...prompt(2, 10), toolUseId: "toolu_a" };
      expect(settle([loaded], at(60), null, { prompts: [first, second] })).toEqual([[10, 1]]);
      for (const other of [loaded, call])
        expect(settle([first], at(20), 30, { prompts: [first, other] })).toEqual([[10, 1]]);
    });

    it("gives a rule both loaded and in the ending one outcome, observed when either was shown", () => {
      const old = { ...rule, contentHash: "sha256:old" };
      expect(settle([{ ...first, rules: [old] }], at(20), 30)).toEqual([[10, 1]]);
      const day = { now: "2026-12-23T00:01:00.000Z" };
      expect(
        settle([{ ...first, rules: [rule], endingRules: [rule, old] }], at(20), 30, day),
      ).toEqual([[10, 1]]);
    });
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
    expect(await waitingIn(root)).toHaveLength(1);

    // The provider writes the context it gave the model after the hook answered.
    await appendFile(transcriptPath, shownCall(delivered));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const [observed] = await storeEvents(root, "knowledge.delivery.observed");
    // With no session start, the first read brings the required rule beside the path rule.
    expect(observed).toMatchObject({
      observedRuleIds: [required, pathRule],
      unknownRuleIds: [],
      evidence: "provider_transcript_match",
    });
    expect(await waitingIn(root)).toEqual([]);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(0);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
  });

  it("records a delivery once, however many observers run or a failed run left it waiting", async () => {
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
    await appendFile(transcriptPath, shownCall(read.hookSpecificOutput!.additionalContext!));
    const [first] = await waitingIn(root);
    const folder = resolve((await knowledgeDeliveryStateDirectory(root, false))!, "pending");
    const file = await readFile(resolve(folder, first!.name));

    // Two observers at once: one runs, the other leaves the work to it.
    const counts = await Promise.all([
      observeTerminalKnowledgeDeliveries(root),
      observeTerminalKnowledgeDeliveries(root),
    ]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);

    // A run that recorded it and ended before it removed the file leaves the file waiting.
    await writeFile(resolve(folder, first!.name), file);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(0);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
    expect(await waitingIn(root)).toEqual([]);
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
    await appendFile(transcriptPath, shownCall(read.hookSpecificOutput!.additionalContext!));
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
        characterLimit: async () => null,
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
    expect(await waitingIn(root)).toEqual([]);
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
    await appendFile(transcriptPath, shownCall(delivered.slice(0, delivered.length - 20)));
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
    await appendFile(transcriptPath, resultRecord("toolu_read_1"));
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
    await appendFile(transcriptPath, shownCall(again, "toolu_read_3"));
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
      deliveredAt: "2026-12-22T00:00:00.000Z",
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
    await writeTerminalKnowledgeSession(
      root,
      "claude",
      "old-session",
      {
        ...old,
        delivered: { [required]: "sha256:shown" },
      },
      new Date(),
    );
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

describe("settling every delivery (ADR-0900)", () => {
  it("observes the reason of a held call, and no output that repeats it", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    const held = await tool(
      root,
      "Bash",
      { command: "git commit -m x" },
      { transcript_path: transcriptPath },
    );
    expect(held.hookSpecificOutput?.permissionDecision).toBe("deny");
    const reason = held.hookSpecificOutput!.permissionDecisionReason!;
    expect(reason).toContain(`Owner rule ${commitRule}:`);
    // A command that printed the same words proves nothing of what the hook gave.
    const printed = JSON.parse(heldCallRecord(reason)) as Record<string, unknown>;
    delete printed.toolDenialKind;
    await appendFile(transcriptPath, `${JSON.stringify(printed)}\n${heldCallRecord(reason)}`);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    const [observed] = await observations(root);
    expect(observed!.observedRuleIds).toContain(commitRule);
    expect(observed!.unknownRuleIds).toEqual([]);
  });

  it("leaves a held call unknown when only a command's output shows its words", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    const held = await tool(
      root,
      "Bash",
      { command: "git commit -m x" },
      { transcript_path: transcriptPath },
    );
    const printed = JSON.parse(
      heldCallRecord(held.hookSpecificOutput!.permissionDecisionReason!),
    ) as Record<string, unknown>;
    delete printed.toolDenialKind;
    await appendFile(transcriptPath, `${JSON.stringify(printed)}\n`);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    expect((await observations(root))[0]).toMatchObject({ observedRuleIds: [] });
  });

  it("settles every delivery of a turn that made more than sixteen", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    await readFileCall(root, transcriptPath);
    const [first] = await waitingIn(root);
    const { name: _name, pending, ...target } = first!;
    for (let index = 1; index < 20; index += 1)
      await keepPendingKnowledgeObservation(root, target, {
        ...pending,
        turnDigest: `sha256:${String(index).padStart(64, "0")}`,
      });
    await appendFile(transcriptPath, resultRecord());
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(20);
    const digests = (await observations(root)).map(({ turnDigest }) => turnDigest);
    expect(new Set(digests).size).toBe(20);
    expect(await waitingIn(root)).toEqual([]);
  });

  it("keeps both deliveries of two hooks that answer at once", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    const calls = ["toolu_one", "toolu_two"];
    const shown = await Promise.all(calls.map((id) => readFileCall(root, transcriptPath, id)));
    const recorded = (await storeEvents(root, "knowledge.delivery.recorded")).filter(
      ({ loadedRuleIds }) => (loadedRuleIds as string[]).length > 0,
    );
    expect(await waitingIn(root)).toHaveLength(recorded.length);
    await appendFile(
      transcriptPath,
      calls.map((id, index) => shownCall(shown[index]!, id)).join(""),
    );
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(recorded.length);
  });

  it("does not take an earlier delivery's text for a later one of the same hook answer", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    const text = await readFileCall(root, transcriptPath);
    const [first] = await waitingIn(root);
    const { name: _name, pending, ...target } = first!;
    const record = shownCall(text);
    await appendFile(transcriptPath, record);
    // The same answer's digest, given again where the transcript now stands.
    await keepPendingKnowledgeObservation(root, target, {
      ...pending,
      deliveredAt: new Date(Date.parse(pending.deliveredAt) + 1000).toISOString(),
      transcriptOffset: Buffer.byteLength(record),
    });
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(2);
    expect(await observations(root)).toMatchObject([
      { turnDigest: pending.turnDigest, observedRuleIds: [required, pathRule] },
      { turnDigest: pending.turnDigest, observedRuleIds: [] },
    ]);
  });

  it("settles one hook answer's deliveries apart, each once the transcript passed it", async () => {
    const root = await repository();
    const transcriptPath = await transcript();
    const text = await readFileCall(root, transcriptPath);
    const [first] = await waitingIn(root);
    const { name: _name, pending, ...target } = first!;
    const record = shownCall(text);
    await appendFile(transcriptPath, record);
    // One given for no call, as at a prompt, has only the transcript's growth to go by.
    const { toolUseId: _call, ...given } = pending;
    await keepPendingKnowledgeObservation(root, target, {
      ...given,
      transcriptOffset: Buffer.byteLength(record),
      rules: [{ ruleId: commitRule, contentHash: "sha256:changed-since" }],
    });
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    expect(await waitingIn(root)).toMatchObject([{ pending: { rules: [{ ruleId: commitRule }] } }]);
    // The answer has a record already, but not of this delivery's rule.
    await appendFile(transcriptPath, otherRecord);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    expect(await observations(root)).toMatchObject([
      { turnDigest: pending.turnDigest, observedRuleIds: [required, pathRule] },
      { turnDigest: pending.turnDigest, unknownRuleIds: [commitRule] },
    ]);
    expect(await waitingIn(root)).toEqual([]);
  });

  it.each([
    { name: "is gone", after: async () => "/nonexistent/lervo/session-1.jsonl", code: null },
    { name: "never grew", after: async (path: string) => path, code: null },
    {
      name: "does not read",
      after: async (path: string) => {
        await symlink(path, `${path}.link`);
        return `${path}.link`;
      },
      code: "ELOOP",
    },
  ])("records unknown after a day when the transcript $name", async ({ after, code }) => {
    const root = await repository();
    await readFileCall(root, await after(await transcript()));
    expect(await observeTerminalKnowledgeDeliveries(root, later(23))).toBe(0);
    expect(await waitingIn(root)).toHaveLength(1);
    const failure = [{ step: "session", code: expect.stringContaining(code ?? "") as string }];
    expect(await keptFailures(root)).toMatchObject(code === null ? [] : failure);
    expect(await observeTerminalKnowledgeDeliveries(root, later(25))).toBe(1);
    expect((await observations(root))[0]).toMatchObject({
      observedRuleIds: [],
      unknownRuleIds: [required, pathRule],
    });
    expect(await waitingIn(root)).toEqual([]);
    // The unread transcript's failure outlives its delivery until a run finds nothing waiting.
    expect(await keptFailures(root)).toMatchObject(code === null ? [] : failure);
    await observeTerminalKnowledgeDeliveries(root, later(26));
    expect(await keptFailures(root)).toEqual([]);
  });

  it("reads one session's transcript although another's does not read", async () => {
    const root = await repository();
    const broken = await transcript();
    await symlink(broken, `${broken}.link`);
    await readFileCall(root, `${broken}.link`);
    const transcriptPath = await transcript();
    const other = await tool(
      root,
      "Read",
      { file_path: resolve(root, "apps/a.ts") },
      { transcript_path: transcriptPath, session_id: "session-2" },
    );
    await appendFile(transcriptPath, shownCall(other.hookSpecificOutput!.additionalContext!));
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(1);
    expect(await waitingIn(root)).toMatchObject([{ providerSessionId: "session-1" }]);
    expect(await keptFailures(root)).toMatchObject([{ step: "session" }]);
  });

  it("keeps a waiting file that does not read as a failure, and removes it after a day", async () => {
    const root = await repository();
    await readFileCall(root, await transcript());
    const [first] = await waitingIn(root);
    const folder = resolve((await knowledgeDeliveryStateDirectory(root, false))!, "pending");
    await truncate(resolve(folder, first!.name), 5);
    expect(await observeTerminalKnowledgeDeliveries(root, later(23))).toBe(0);
    expect(await keptFailures(root)).toMatchObject([{ step: "session", failures: 1 }]);
    expect((await listPendingKnowledgeObservations(root)).unreadable).toHaveLength(1);
    await observeTerminalKnowledgeDeliveries(root, later(25));
    expect(await listPendingKnowledgeObservations(root)).toEqual({ waiting: [], unreadable: [] });
    expect(await observations(root)).toEqual([]);
  });
});

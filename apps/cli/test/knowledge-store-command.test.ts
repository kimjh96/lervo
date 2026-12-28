import { execFile } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import {
  knowledgeStoreDirectory,
  openKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";
import { assertReadableEventEnvelope } from "@lervo/event-contract";
import {
  canonicalJson,
  decideKnowledgeRuleChange,
  knowledgeDeliverySetDigest,
  type KnowledgeRuleChangeRequest,
  serializeKnowledgeRuleProfile,
  sha256,
} from "@lervo/repository-knowledge";
import { validateSchema } from "@lervo/schemas";
import {
  changeKnowledgeRule,
  readDeliverableKnowledgeRules,
  readRuleSource,
  recordRuleSource,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
  writeKnowledge,
  writeOwnerKnowledgeRule,
  recordKnowledgeRuleViolation,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_KNOWLEDGE_STORE_NOTICE,
  NO_OWNER_RULES_NOTICE,
} from "../src/knowledge-store-format.js";
import {
  runKnowledgeAck,
  runKnowledgeRules,
  runKnowledgeSkills,
} from "../src/knowledge-store-command.js";
import type { TerminalConfirmation } from "../src/terminal-confirmation.js";
import {
  migrateRulesToStore,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";
import { ruleSourceCheck, type RuleCheckOccasion } from "@lervo/repository-knowledge-runtime";

const agreed = (occasion: RuleCheckOccasion) =>
  ruleSourceCheck(
    occasion,
    { verdict: "agree", reasonIds: [] },
    new Date("2026-12-01T00:00:00.000Z"),
  );

const execute = promisify(execFile);
const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
/** This test's Lervo state directory, where ADR-0687 keeps the project's knowledge store. */
let stateDirectory = "";
// The CLI resolves the store through the existing user-state setting, which each test points at
// its own directory; no new setting and no HOME change.
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-knowledge-store-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;
const agentId = `agt_${"c".repeat(24)}`;
const korean =
  "---\nlervo:\n  durableInstruction:\n    ruleId: x\n---\n\n# Use Korean for owner-facing responses.\n\nRespond to the owner in Korean.\n";

const io = storeCommandIo;
const repository = (schema?: 18 | 19 | 20) => storeCommandRepository(roots, korean, schema);
const migrate = (root: string, rules: Map<string, string>) =>
  migrateRulesToStore(root, rules, stateDirectory);

// A rule recorded before Lervo kept who said it.
const unsourced =
  "--- Who said it (kept on this Mac only) ---\nNot confirmed: this Mac keeps no source for this rule. It stays in force; Lervo takes back only a rule shown not to be the owner's.\n";
const yes: TerminalConfirmation = async () => true;
const no: TerminalConfirmation = async () => false;
const noTerminal: TerminalConfirmation = async () => null;

describe("lervo knowledge rules, skills, and ack (ADR-0687)", () => {
  it("reads the repository's rule files until the repository migrates", async () => {
    const root = await repository();
    const listing = io(root);
    expect(await runKnowledgeRules(["--json"], listing.value), listing.stderr.join("")).toBe(0);
    expect(JSON.parse(listing.stdout.join(""))).toMatchObject({
      authority: "repository",
      version: null,
      rules: [{ ruleId, title: "Use Korean for owner-facing responses." }],
    });
    const shown = io(root);
    expect(await runKnowledgeRules(["show", ruleId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toBe(`${korean}${unsourced}`);
    const skills = io(root);
    expect(await runKnowledgeSkills([], skills.value)).toBe(0);
    expect(skills.stdout.join("")).toContain("still files in this repository");
  });

  // pli_b060a24e: the owner's quoted words stay on this Mac, out of Git and the store exports carry.
  it("keeps who said a rule, with the owner's words, out of Git and the store", async () => {
    const root = await repository();
    const words = "Respond in Korean, said only in the app.";
    await recordRuleSource(root, {
      ruleId,
      statement: "Respond in Korean.",
      exceptions: [],
      turns: [
        {
          turn: words,
          precedingAgentTurn: null,
          via: "app",
          messageId: `msg_${"a".repeat(24)}`,
          saidAt: "2026-12-02T10:00:00.000Z",
        },
      ],
      quotes: [words],
      check: agreed("registered"),
      now: new Date("2026-12-02T10:00:00.000Z"),
    });
    expect(await readRuleSource(root, ruleId)).toMatchObject({ ownerWords: [words] });
    // Git does not see the record: it is ignored, neither tracked nor shown as new.
    const status = await execute("git", ["-C", root, "status", "--porcelain", "--ignored=no"]);
    expect(status.stdout).not.toContain("rule-sources");
    await execute("git", [
      "-C",
      root,
      "check-ignore",
      "-q",
      `.lervo/state/knowledge/instruction-capture/rule-sources/${ruleId}.json`,
    ]);
    // The store, which exports carry, holds the rule's text and nothing of who said it.
    await migrate(root, new Map([[ruleId, korean]]));
    const shown = io(root);
    expect(await runKnowledgeRules(["show", ruleId, "--json"], shown.value)).toBe(0);
    const rule = JSON.parse(shown.stdout.join("")) as { text: string; source: unknown };
    expect(rule.text).not.toContain(words);
    expect(rule.source).toMatchObject({ ownerWords: [words] });
  });

  // pli_2423dd90: which rules have a source on this Mac; nothing is taken back for having none.
  it("audits each owner rule's source and takes nothing back", async () => {
    const root = await repository();
    const listed = io(root);
    expect(await runKnowledgeRules(["audit"], listed.value)).toBe(0);
    expect(listed.stdout.join("")).toContain(
      "1 owner rules; 0 with a source on this Mac, 1 without.",
    );
    expect(listed.stdout.join("")).toContain(`${ruleId}  Use Korean for owner-facing responses.`);
    expect(listed.stdout.join("")).toContain("no source on this Mac: not confirmed, in force");
    await recordRuleSource(root, {
      ruleId,
      statement: "Respond in Korean. Keep it short.",
      exceptions: [],
      turns: [
        {
          turn: "Respond in Korean.",
          precedingAgentTurn: null,
          via: "app",
          messageId: `msg_${"b".repeat(24)}`,
          saidAt: "2026-12-02T10:00:00.000Z",
        },
      ],
      quotes: [],
      check: agreed("registered"),
      now: new Date("2026-12-02T10:00:00.000Z"),
    });
    const audited = io(root);
    expect(await runKnowledgeRules(["audit", "--json"], audited.value)).toBe(0);
    expect(JSON.parse(audited.stdout.join(""))).toMatchObject({
      rules: [
        {
          ruleId,
          source: {
            sentences: [
              { text: "Respond in Korean", label: "owner_words" },
              { text: "Keep it short", label: "checked_wording" },
            ],
          },
        },
      ],
    });
    await access(resolve(root, `docs/instructions/generated/${ruleId}.md`));
  });

  it("reads the store after migration, with the version, and ignores the stale files", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, "# Use Korean always.\n\nAlways answer in Korean.\n"]]));
    const listing = io(root);
    expect(await runKnowledgeRules([], listing.value)).toBe(0);
    expect(listing.stdout.join("")).toMatch(/^Lervo knowledge v1 \(sha256:[a-f0-9]{64}\)/u);
    expect(listing.stdout.join("")).toContain(`${ruleId}  Use Korean always.`);
    const shown = io(root);
    expect(await runKnowledgeRules(["show", ruleId], shown.value)).toBe(0);
    expect(shown.stdout.join("")).toBe(
      `# Use Korean always.\n\nAlways answer in Korean.\n--- Where it applies ---\nScope: every action (no narrower scope; not placed in every_reply).\nHow: not derived yet; the scope is what the rule's text names.\nEnforced at: not decided for this text yet; the turn judge reads the rule at every Stop.\n${unsourced}`,
    );
  });

  it("keeps the store in the user-state directory, so a second clone of the project reads it", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, korean]]));
    // Another checkout of the same project on this host: no store of its own in its .lervo/state.
    const clone = await repository();
    const listing = io(clone);
    expect(await runKnowledgeRules(["--json"], listing.value), listing.stderr.join("")).toBe(0);
    expect(JSON.parse(listing.stdout.join(""))).toMatchObject({ authority: "store", version: 1 });
    await expect(
      access(resolve(stateDirectory, "knowledge/prj_knowledgecmd01/events.sqlite")),
    ).resolves.toBeUndefined();
  });

  it("resolves the store where the knowledge resident is configured to keep its state", () => {
    // The resident's service sets LERVO_USER_STATE_DIRECTORY to the registry's directory; with no
    // override the CLI's default must be that same directory.
    delete process.env.LERVO_USER_STATE_DIRECTORY;
    expect(knowledgeStoreDirectory("prj_knowledgecmd01")).toBe(
      resolve(dirname(defaultRepositoryRegistryPath({})), "knowledge", "prj_knowledgecmd01"),
    );
  });

  it("says plainly when a migrated store has no owner rule", async () => {
    const root = await repository();
    await migrate(root, new Map());
    const listing = io(root);
    expect(await runKnowledgeRules([], listing.value)).toBe(0);
    // The store is here and holds the move, so this host is not empty.
    expect(listing.stdout.join("")).toContain(NO_OWNER_RULES_NOTICE);
    expect(listing.stdout.join("")).not.toContain(EMPTY_KNOWLEDGE_STORE_NOTICE);
  });

  it("acknowledges a version for an agent session and refuses one without an agent", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, "# Rule\n\nText.\n"]]));
    // A rule that version 1 does not hold is refused by its id, and the command exits 1.
    const unknown = `rule_${"0".repeat(24)}`;
    const refused = io(root);
    expect(
      await runKnowledgeAck(
        ["--version", "1", "--applied", ruleId, "--applied", unknown, "--agent", agentId, "--json"],
        refused.value,
        { CLAUDE_CODE_SESSION_ID: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e" },
      ),
    ).toBe(1);
    expect(refused.stdout.join("")).toContain("knowledge_acknowledgement_invalid");
    expect(refused.stdout.join("")).toContain(
      `${unknown} is not in version 1; nothing was recorded.`,
    );
    const acknowledged = io(root);
    expect(
      // No launch record names the agent here, so the command names it; `LERVO_AGENT_ID` alone
      // names no one (ADR-0696 part 1).
      await runKnowledgeAck(
        ["--version", "1", "--applied", ruleId, "--agent", agentId, "--json"],
        acknowledged.value,
        { CLAUDE_CODE_SESSION_ID: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e" },
      ),
      acknowledged.stderr.join(""),
    ).toBe(0);
    expect(JSON.parse(acknowledged.stdout.join(""))).toMatchObject({ version: 1 });
    // pli_d5ca9411: without --json the refusal still leads with its fixed code.
    const absent = io(root);
    expect(
      await runKnowledgeAck(["--version", "9", "--agent", agentId], absent.value, {
        CLAUDE_CODE_SESSION_ID: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e",
      }),
    ).toBe(1);
    expect(absent.stderr.join("")).toBe(
      "knowledge_acknowledgement_invalid: Version 9 does not exist; the store is at version 1.\n",
    );
    const person = io(root);
    expect(await runKnowledgeAck(["--version", "1"], person.value, {})).toBe(1);
    expect(person.stderr.join("")).toContain("Only an agent session acknowledges a version");
    const sessionless = io(root);
    expect(
      await runKnowledgeAck(["--version", "1", "--agent", agentId], sessionless.value, {}),
    ).toBe(1);
    expect(sessionless.stderr.join("")).toContain("pass --session");
  });

  // pli_5e6ad4d4: while the repository holds its rules, the checkout's rule files are the set.
  it("acknowledges the checkout's rules, unreadable ones too, and names every absent id", async () => {
    const root = await repository();
    // A rule file without a title is unreadable, yet the checkout still delivers it by its id.
    const unreadableId = `rule_${"b".repeat(24)}`;
    await writeFile(
      resolve(root, `docs/instructions/generated/${unreadableId}.md`),
      "No title here.\n",
    );
    const session = { CLAUDE_CODE_SESSION_ID: "5b1e7d2a-3c4f-4a6b-8e9d-1f2a3b4c5d6e" };
    const acknowledgements = async () => {
      const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
      try {
        return storage.events
          .list({ afterSeq: 0, limit: 500 })
          .filter((event) => event.type === "knowledge.delivery.acknowledged").length;
      } finally {
        await storage.close();
      }
    };
    const ack = (applied: string[]) => [
      "--version",
      "0",
      ...applied.flatMap((id) => ["--applied", id]),
      "--agent",
      agentId,
      "--json",
    ];
    const first = `rule_${"0".repeat(24)}`;
    const second = `rule_${"1".repeat(24)}`;
    const refused = io(root);
    expect(await runKnowledgeAck(ack([ruleId, second, first]), refused.value, session)).toBe(1);
    expect(refused.stdout.join("")).toContain(
      `${first}, ${second} are not in the rules this checkout delivers; nothing was recorded.`,
    );
    expect(await acknowledgements()).toBe(0);
    const acknowledged = io(root);
    expect(
      await runKnowledgeAck(ack([ruleId, unreadableId]), acknowledged.value, session),
      acknowledged.stdout.join("") + acknowledged.stderr.join(""),
    ).toBe(0);
    expect(JSON.parse(acknowledged.stdout.join(""))).toMatchObject({ version: 0 });
    expect(await acknowledgements()).toBe(1);
  });

  it("refuses an acknowledgement before the repository activates writer 20", async () => {
    const root = await repository(19);
    const output = io(root);
    expect(
      await runKnowledgeAck(["--version", "0", "--agent", agentId, "--json"], output.value, {
        CLAUDE_CODE_SESSION_ID: "session",
      }),
    ).toBe(1);
    expect(output.stdout.join("") + output.stderr.join("")).toContain("knowledge_store_inactive");
  });
});

describe("the rule lifecycle in the store (ADR-0687, rule lifecycle)", () => {
  const scoped =
    "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    scope:\n      paths: [apps/**]\n---\n\n# Keep CLI modules small\n\nSplit by responsibility.\n";

  async function events(root: string) {
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      return storage.events.list({ afterSeq: 0, limit: 500 });
    } finally {
      await storage.close();
    }
  }

  async function ledger(root: string) {
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      return readKnowledgeStore(storage);
    } finally {
      await storage.close();
    }
  }

  it("records a rule profile only at schema 20 and keeps the rule-set digest", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    const before = await ledger(root);
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      await changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      });
    } finally {
      await storage.close();
    }
    // Every event is written at schema 20 and reads by its envelope. Schema 19, as 0.76.0 shipped
    // it, refuses the version that publishes a rule_profile item, so a 0.76.0 reader never folds
    // one; it blocks the writer from activating 20 instead.
    const recorded = await events(root);
    const published = recorded.filter((event) => event.type === "knowledge.version.published");
    expect(recorded.some((event) => event.type === "knowledge.rule.state_changed")).toBe(true);
    for (const event of recorded) {
      expect(event.schemaVersion).toBe(20);
      expect(() => assertReadableEventEnvelope(event)).not.toThrow();
    }
    expect(
      published.map((event) => validateSchema("event", { ...event, schemaVersion: 19 }).valid),
    ).toEqual([true, false]);
    const after = await ledger(root);
    expect([...after.items.values()].map((item) => item.kind).sort()).toEqual([
      "owner_rule",
      "rule_profile",
    ]);
    expect(after.version).toBe(before.version + 1);
    expect(after.ruleSetDigest).toBe(before.ruleSetDigest);
    // The acknowledgement gate compares what delivery gives, which the change did move.
    expect(knowledgeDeliverySetDigest(after.items.values())).not.toBe(
      knowledgeDeliverySetDigest(before.items.values()),
    );
  });

  it("stores a decided change as a version with its evidence, and restores it without retyping", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    const ruleHash = (await ledger(root)).items.get(ruleId)!.contentHash;
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      // Lervo names no evidence: refused, and nothing is stored.
      await expect(
        changeKnowledgeRule(storage, {
          ruleId,
          request: {
            kind: "state",
            toState: "dormant",
            reason: "scope_unmatched",
            by: "lervo",
            evidenceRefs: [],
          },
        }),
      ).rejects.toMatchObject({ code: "knowledge_rule_change_refused" });
      const dormant = await changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      });
      const delivered = await readDeliverableKnowledgeRules(storage, root);
      expect(delivered.rules.find((rule) => rule.ruleId === ruleId)).toMatchObject({
        state: "dormant",
        dormantBecause: "scope_unmatched",
      });
      expect(dormant.profile.state).toBe("dormant");
    } finally {
      await storage.close();
    }
    const restore = io(root);
    // A person at an interactive terminal confirms the restore as their own decision.
    expect(await runKnowledgeRules(["restore", ruleId, "--json"], restore.value, yes)).toBe(0);
    expect(JSON.parse(restore.stdout.join(""))).toMatchObject({ ruleId, state: "active" });
    const changes = (await events(root))
      .filter((event) => event.type === "knowledge.rule.state_changed")
      .map((event) => event.payload);
    expect(changes).toMatchObject([
      {
        fromState: "active",
        toState: "dormant",
        by: "lervo",
        reason: "scope_unmatched",
        evidenceRefs: ["evt_lastmatch01"],
      },
      {
        fromState: "dormant",
        toState: "active",
        by: "owner",
        reason: "restored",
        evidenceRefs: [],
      },
    ]);
    // The rule's own text never changed.
    expect((await ledger(root)).items.get(ruleId)!.contentHash).toBe(ruleHash);
  });

  it("refuses lifecycle changes while the repository holds its rules", async () => {
    const root = await repository();
    const restore = io(root);
    expect(await runKnowledgeRules(["restore", ruleId], restore.value, yes)).toBe(1);
    expect(restore.stderr.join("")).toContain("still holds its owner rules");
  });

  async function withStore<T>(root: string, work: (storage: KnowledgeStoreStorage) => Promise<T>) {
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      return await work(storage);
    } finally {
      await storage.close();
    }
  }

  const sleep = (storage: KnowledgeStoreStorage) =>
    changeKnowledgeRule(storage, {
      ruleId,
      request: {
        kind: "state",
        toState: "dormant",
        reason: "scope_unmatched",
        by: "lervo",
        evidenceRefs: ["evt_lastmatch01"],
      },
    });

  it("refuses to acknowledge a rule superseded or retired at the version, and takes it before then", async () => {
    // pli_6c439a8f: the rule item stays at every version, so only its profile tells it is out of
    // force. A dormant rule is still offered by its title line, so it is acknowledged.
    const [dormant, superseded, retired, successor] = ["b", "d", "e", "f"].map(
      (letter) => `rule_${letter.repeat(24)}`,
    ) as [string, string, string, string];
    const title = (name: string) => `# ${name}\n\nText.\n`;
    const root = await repository();
    await migrate(
      root,
      new Map([
        [ruleId, title("Active")],
        [dormant, title("Dormant")],
        [superseded, title("Superseded")],
        [retired, title("Retired")],
        [successor, title("Successor")],
      ]),
    );
    await withStore(root, async (storage) => {
      const change = (id: string, request: KnowledgeRuleChangeRequest) =>
        changeKnowledgeRule(storage, { ruleId: id, request });
      await change(dormant, {
        kind: "state",
        toState: "dormant",
        reason: "scope_unmatched",
        by: "lervo",
        evidenceRefs: ["evt_lastmatch01"],
      });
      await change(superseded, {
        kind: "state",
        toState: "superseded",
        reason: "conflict_check",
        by: "lervo",
        supersededBy: successor,
        evidenceRefs: [sha256("the matched sentences")],
      });
      await change(retired, {
        kind: "state",
        toState: "retired",
        reason: "owner_said",
        by: "owner",
        evidenceRefs: [],
      });
    });
    const version = (await ledger(root)).version;
    const session = { CLAUDE_CODE_SESSION_ID: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e" };
    const ack = (at: number, applied: readonly string[]) => [
      "--version",
      String(at),
      ...applied.flatMap((id) => ["--applied", id]),
      "--agent",
      agentId,
      "--json",
    ];
    const acknowledged = async () =>
      (await events(root)).filter((event) => event.type === "knowledge.delivery.acknowledged")
        .length;
    const refused = io(root);
    expect(
      await runKnowledgeAck(ack(version, [superseded, ruleId, retired]), refused.value, session),
    ).toBe(1);
    expect(refused.stdout.join("")).toContain("knowledge_acknowledgement_invalid");
    expect(refused.stdout.join("")).toContain(
      `${retired} is retired at version ${version}; ${superseded} is superseded at version ${version}; nothing was recorded.`,
    );
    expect(await acknowledged()).toBe(0);
    const active = io(root);
    expect(
      await runKnowledgeAck(ack(version, [ruleId, dormant]), active.value, session),
      active.stdout.join("") + active.stderr.join(""),
    ).toBe(0);
    expect(JSON.parse(active.stdout.join(""))).toMatchObject({ version });
    // Version 1 delivered both before they left force, so a session that saw it applied them.
    const earlier = io(root);
    expect(
      await runKnowledgeAck(ack(1, [superseded, retired]), earlier.value, session),
      earlier.stdout.join("") + earlier.stderr.join(""),
    ).toBe(0);
    expect(await acknowledged()).toBe(2);
  });

  it("names absent rules before rules out of force, and takes a rule whose state cannot be read", async () => {
    const [superseded, successor, absent] = ["d", "f", "9"].map(
      (letter) => `rule_${letter.repeat(24)}`,
    ) as [string, string, string];
    const title = (name: string) => `# ${name}\n\nText.\n`;
    const root = await repository();
    await migrate(
      root,
      new Map([
        [ruleId, title("Active")],
        [superseded, title("Superseded")],
        [successor, title("Successor")],
      ]),
    );
    await withStore(root, (storage) =>
      changeKnowledgeRule(storage, {
        ruleId: superseded,
        request: {
          kind: "state",
          toState: "superseded",
          reason: "conflict_check",
          by: "lervo",
          supersededBy: successor,
          evidenceRefs: [sha256("the matched sentences")],
        },
      }),
    );
    const { version, items } = await ledger(root);
    const session = { CLAUDE_CODE_SESSION_ID: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e" };
    const ack = (applied: readonly string[]) => [
      "--version",
      String(version),
      ...applied.flatMap((id) => ["--applied", id]),
      "--agent",
      agentId,
    ];
    const acknowledged = async () =>
      (await events(root)).filter((event) => event.type === "knowledge.delivery.acknowledged")
        .length;
    // The rules are given out of force first, so the order of the sentence is the refusal's own.
    const refused = io(root);
    expect(await runKnowledgeAck(ack([superseded, absent]), refused.value, session)).toBe(1);
    expect(refused.stderr.join("")).toBe(
      `knowledge_acknowledgement_invalid: ${absent} is not in version ${version}; ${superseded} is superseded at version ${version}; nothing was recorded.\n`,
    );
    expect(await acknowledged()).toBe(0);
    // With the rule's text gone from the store, its state at the version is unknown, and an
    // unknown state is not a reason to refuse: the rule is in the set, so it is taken.
    const text = items.get(superseded)?.contentHash.slice("sha256:".length) ?? "";
    const directory = await withStore(root, async (storage) => storage.directory ?? "");
    await rm(resolve(directory, "cas", "sha256", text.slice(0, 2), text.slice(2)));
    const unknown = io(root);
    expect(
      await runKnowledgeAck(ack([ruleId, superseded]), unknown.value, session),
      unknown.stdout.join("") + unknown.stderr.join(""),
    ).toBe(0);
    expect(await acknowledged()).toBe(1);
  });

  it("refuses to acknowledge a checkout rule whose frontmatter supersedes it", async () => {
    const root = await storeCommandRepository(
      roots,
      "---\nlervo:\n  durableInstruction:\n    ruleId: x\n    state: superseded\n---\n\n# Old rule\n\nText.\n",
    );
    const session = { CLAUDE_CODE_SESSION_ID: "0f6a3c1e-4b6d-4c1a-9d6e-2f4b8a1c3d5e" };
    const refused = io(root);
    expect(
      await runKnowledgeAck(
        ["--version", "0", "--applied", ruleId, "--agent", agentId],
        refused.value,
        session,
      ),
    ).toBe(1);
    expect(refused.stderr.join("")).toBe(
      `knowledge_acknowledgement_invalid: ${ruleId} is superseded in this checkout; nothing was recorded.\n`,
    );
    expect(
      (await events(root)).filter((event) => event.type === "knowledge.delivery.acknowledged"),
    ).toEqual([]);
  });

  it("records a restore as Lervo with evidence, and as the owner only on a confirmed terminal", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    const changes = async () =>
      (await events(root))
        .filter((event) => event.type === "knowledge.rule.state_changed")
        .map((event) => event.payload);
    const restore = async (args: string[], confirm: TerminalConfirmation) => {
      const output = io(root);
      const status = await runKnowledgeRules(["restore", ruleId, ...args], output.value, confirm);
      return { status, stderr: output.stderr.join("") };
    };
    await withStore(root, sleep);

    // No terminal and no evidence: an agent with no identity variables, a script, or a pipe.
    // Whatever the environment holds, the restore is refused, never recorded as the owner's.
    const unmanaged = await restore([], noTerminal);
    expect(unmanaged.status).toBe(1);
    expect(unmanaged.stderr).toContain("--evidence");
    expect(unmanaged.stderr).toContain("Nothing was changed");
    expect(await changes()).toHaveLength(1);

    // A terminal where the person answers no changes nothing either.
    const declined = await restore([], no);
    expect(declined.status).toBe(1);
    expect(declined.stderr).toContain("not confirmed");
    expect(await changes()).toHaveLength(1);

    // Evidence makes it Lervo's restore, without asking, whoever runs it.
    const turn = sha256("owner turn asking for the restore");
    const asked = vi.fn(noTerminal);
    expect((await restore(["--evidence", turn], asked)).status).toBe(0);
    expect(asked).not.toHaveBeenCalled();
    await withStore(root, sleep);

    // Only a person who types yes at the terminal records the owner's decision.
    expect((await restore([], yes)).status).toBe(0);
    expect(await changes()).toMatchObject([
      { toState: "dormant", by: "lervo" },
      { toState: "active", by: "lervo", reason: "restored", evidenceRefs: [turn] },
      { toState: "dormant", by: "lervo" },
      { toState: "active", by: "owner", reason: "restored", evidenceRefs: [] },
    ]);
  });

  it("delivers a rule the owner rewrote after Lervo made it dormant, with the change recorded in its version", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    await withStore(root, async (storage) => {
      await sleep(storage);
      const rewritten =
        "---\nlervo:\n  durableInstruction:\n    weight: required\n    scope:\n      paths: [packages/**]\n---\n\n# Keep CLI modules small\n\nSplit by responsibility, in packages too.\n";
      const written = await writeOwnerKnowledgeRule(storage, {
        statementId: "kinstruction_rewrite",
        ruleId,
        text: rewritten,
        supersedes: [],
      });
      expect(written.outcome).toBe("publish");
      const version = (written as { version: number }).version;
      const delivered = (await readDeliverableKnowledgeRules(storage, root)).rules.find(
        (rule) => rule.ruleId === ruleId,
      );
      // The rewrite is the owner stating the rule again: Lervo's dormancy ends, and the text
      // decides scope and weight, so the rule is delivered again.
      expect(delivered).toMatchObject({
        contentHash: sha256(rewritten),
        weight: "required",
        scope: { paths: ["packages/**"] },
        state: "active",
        dormantBecause: null,
      });
      // pli_bfba1327: the owner's statement is recorded in the version that publishes it.
      const changes = storage.events
        .list({ afterSeq: 0, limit: 500 })
        .filter((event) => event.type.startsWith("knowledge.rule."))
        .map((event): Record<string, unknown> => ({ type: event.type, ...event.payload }));
      expect(changes.filter((change) => change.version === version)).toEqual([
        expect.objectContaining({
          type: "knowledge.rule.state_changed",
          fromState: "dormant",
          toState: "active",
          by: "owner",
          reason: "stated",
          evidenceRefs: [],
        }),
        expect.objectContaining({
          type: "knowledge.rule.weight_changed",
          fromWeight: "normal",
          toWeight: "required",
          by: "owner",
          reason: "stated",
        }),
      ]);
      // The same statement again is the same request: no second version, no second event.
      expect(
        await writeOwnerKnowledgeRule(storage, {
          statementId: "kinstruction_rewrite",
          ruleId,
          text: rewritten,
          supersedes: [],
        }),
      ).toEqual({
        outcome: "already_applied",
        version,
        enforcementCarried: false,
        scopeTakenBack: false,
        checkedSupersededRuleIds: [],
        partlyReplacedRuleIds: [],
        returnedParts: [],
        heldKept: [],
      });
    });
  });

  /** `storage` whose next content write first lets `other` land, as a concurrent writer would. */
  function interleaved(
    storage: KnowledgeStoreStorage,
    other: () => Promise<unknown>,
  ): KnowledgeStoreStorage {
    let pending = true;
    const artifacts = new Proxy(storage.artifacts, {
      get(target, property) {
        if (property === "put")
          return async (bytes: Uint8Array) => {
            if (pending) {
              pending = false;
              await other();
            }
            return target.put(bytes);
          };
        const value = Reflect.get(target, property) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { ...storage, artifacts };
  }

  const rewritten =
    "---\nlervo:\n  durableInstruction:\n    scope:\n      paths: [packages/**]\n---\n\n# Keep CLI modules small\n\nSplit by responsibility, in packages too.\n";
  const stateChanges = (storage: KnowledgeStoreStorage) =>
    storage.events
      .list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] })
      .map((event) => event.payload as Record<string, unknown>);

  it("decides an owner rewrite again when Lervo changed the profile first", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    await withStore(root, async (storage) => {
      // The owner writer read an active rule; Lervo's dormancy lands before its write.
      const written = await writeOwnerKnowledgeRule(
        interleaved(storage, () => sleep(storage)),
        { statementId: "kinstruction_race_a", ruleId, text: rewritten, supersedes: [] },
      );
      expect(written.outcome).toBe("publish");
      // Its event names the state it really changed, and the stale attempt is recorded.
      expect(stateChanges(storage)).toEqual([
        expect.objectContaining({ toState: "dormant", by: "lervo" }),
        expect.objectContaining({
          fromState: "dormant",
          toState: "active",
          by: "owner",
          reason: "stated",
          version: (written as { version: number }).version,
        }),
      ]);
      expect(
        storage.events
          .list({ afterSeq: 0, limit: 500, types: ["knowledge.write.failed"] })
          .map((event) => event.payload),
      ).toEqual([
        expect.objectContaining({
          origin: "owner",
          failureCode: "base_superseded",
          retryable: true,
        }),
      ]);
      expect(
        await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId),
      ).toMatchObject({ state: "active", basedOn: sha256(rewritten) });
    });
  });

  it("decides a Lervo change again when the owner's rewrite landed first", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    await withStore(root, async (storage) => {
      await sleep(storage);
      // Lervo read a dormant rule and decides to restore it; the owner's rewrite lands first and
      // already reactivated it, so Lervo's stale profile never replaces the owner's.
      await expect(
        changeKnowledgeRule(
          interleaved(storage, () =>
            writeOwnerKnowledgeRule(storage, {
              statementId: "kinstruction_race_b",
              ruleId,
              text: rewritten,
              supersedes: [],
            }),
          ),
          {
            ruleId,
            request: {
              kind: "state",
              toState: "active",
              reason: "restored",
              by: "lervo",
              evidenceRefs: ["evt_ownerturn01"],
            },
          },
        ),
      ).rejects.toMatchObject({ code: "knowledge_rule_change_refused" });
      expect(stateChanges(storage)).toEqual([
        expect.objectContaining({ toState: "dormant", by: "lervo" }),
        expect.objectContaining({ fromState: "dormant", toState: "active", by: "owner" }),
      ]);
      expect(
        await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId),
      ).toMatchObject({ state: "active", basedOn: sha256(rewritten) });
    });
  });

  it("keeps a dormant rule dormant through a byte change no owner wrote (pli_7a29c70d)", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    await withStore(root, async (storage) => {
      await sleep(storage);
      // A formatter or a migration import changes the bytes, and the scope the text names.
      const formatted = new TextEncoder().encode(
        "---\nlervo:\n  durableInstruction:\n    weight: reference\n    scope:\n      paths: [packages/**]\n---\n\n# Keep CLI modules small\n\nSplit by responsibility.\n\n",
      );
      const contentHash = sha256(formatted);
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${"9".repeat(24)}`,
          origin: "lervo",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [{ itemId: ruleId, kind: "owner_rule", contentHash }],
        },
        contents: new Map([[contentHash, formatted]]),
        writer: "local",
      });
      const delivered = (await readDeliverableKnowledgeRules(storage, root)).rules.find(
        (rule) => rule.ruleId === ruleId,
      );
      // Only the scope follows the text; the state and the weight stay as decided.
      expect(delivered).toMatchObject({
        contentHash,
        state: "dormant",
        dormantBecause: "scope_unmatched",
        weight: "normal",
        scope: { paths: ["packages/**"] },
      });
      expect(
        storage.events
          .list({ afterSeq: 0, limit: 500 })
          .filter((event) => event.type === "knowledge.rule.state_changed"),
      ).toHaveLength(1);
    });
  });

  it("raises a weight to required only on three distinct recent violations of that rule", async () => {
    const root = await repository();
    await migrate(
      root,
      new Map([
        [ruleId, scoped],
        [`rule_${"b".repeat(24)}`, "# Other rule\n\nText.\n"],
      ]),
    );
    const now = new Date("2026-12-01T10:00:00.000Z");
    await withStore(root, async (storage) => {
      // Recorded the way Lervo records them: in this knowledge store, where a raise looks.
      const violation = (name: string, of: string, occurredAt: string) =>
        recordKnowledgeRuleViolation(
          storage,
          { ruleId: of, source: "check_failed", evidenceRef: `chk_${name}` },
          new Date(occurredAt),
        );
      const recent = ["1", "2", "3"].map((name) =>
        violation(name, ruleId, "2026-11-30T10:00:00.000Z"),
      );
      const other = violation("other", `rule_${"b".repeat(24)}`, "2026-11-30T10:00:00.000Z");
      const old = violation("old", ruleId, "2026-10-01T10:00:00.000Z");
      // The same check result seen again later is the same violation event.
      expect(violation("1", ruleId, "2026-11-30T12:00:00.000Z")).toBe(recent[0]);
      // A rule the store does not hold has no violations to record.
      expect(() =>
        violation("ghost", `rule_${"c".repeat(24)}`, "2026-11-30T10:00:00.000Z"),
      ).toThrow(expect.objectContaining({ code: "knowledge_rule_missing" }));
      const raise = (evidenceRefs: string[]) =>
        changeKnowledgeRule(storage, {
          ruleId,
          now,
          request: {
            kind: "weight",
            toWeight: "required",
            reason: "violations",
            by: "lervo",
            evidenceRefs,
          },
        });
      for (const refs of [
        [recent[0]!, recent[0]!, recent[0]!],
        [recent[0]!, recent[1]!, other],
        [recent[0]!, recent[1]!, old],
        [recent[0]!, recent[1]!, "evt_neverrecorded"],
      ])
        await expect(raise(refs)).rejects.toMatchObject({ code: "knowledge_rule_change_refused" });
      expect(readKnowledgeStore(storage).items.has(`profile_${"a".repeat(24)}`)).toBe(false);
      const raised = await raise(recent);
      expect(raised.profile).toMatchObject({ weight: "required", raisedByLervo: true });
      expect(storage.events.get(raised.eventId)?.payload).toMatchObject({
        toWeight: "required",
        evidenceRefs: recent,
      });
    });
  });

  it("fills a change event a stopped write left out exactly once, and a retry adds none", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    const request = {
      kind: "state" as const,
      toState: "dormant" as const,
      reason: "scope_unmatched" as const,
      by: "lervo" as const,
      evidenceRefs: ["evt_lastmatch01"],
    };
    const stateEvents = (storage: KnowledgeStoreStorage) =>
      storage.events
        .list({ afterSeq: 0, limit: 500 })
        .filter((event) => event.type === "knowledge.rule.state_changed");
    await withStore(root, async (storage) => {
      // A write that stopped after the profile version and before its event.
      const ledgerBefore = readKnowledgeStore(storage);
      const current = await readKnowledgeRuleProfile(storage, ledgerBefore, ruleId);
      const decided = decideKnowledgeRuleChange(current, request);
      if (decided.outcome !== "change") throw new Error("expected a change");
      const bytes = serializeKnowledgeRuleProfile({ ...current, ...decided.next });
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${sha256(canonicalJson({ ruleId, base: ledgerBefore.version, request })).slice(7, 31)}`,
          origin: "lervo",
          baseVersion: ledgerBefore.version,
          afterRequestIds: [],
          changes: [
            {
              itemId: `profile_${"a".repeat(24)}`,
              kind: "rule_profile",
              contentHash: sha256(bytes),
            },
          ],
        },
        contents: new Map([[sha256(bytes), bytes]]),
        writer: "local",
      });
      const stopped = readKnowledgeStore(storage).version;
      expect(stateEvents(storage)).toHaveLength(0);

      const retried = await changeKnowledgeRule(storage, { ruleId, request });
      expect(retried.version).toBe(stopped);
      expect(readKnowledgeStore(storage).version).toBe(stopped);
      expect(stateEvents(storage).map((event) => event.payload)).toMatchObject([
        {
          version: stopped,
          fromState: "active",
          toState: "dormant",
          evidenceRefs: ["evt_lastmatch01"],
        },
      ]);
      // Retrying a change that is complete writes nothing and returns its event.
      const again = await changeKnowledgeRule(storage, { ruleId, request });
      expect(again).toMatchObject({ version: stopped, eventId: retried.eventId });
      expect(stateEvents(storage)).toHaveLength(1);
      expect(readKnowledgeStore(storage).version).toBe(stopped);
    });
  });

  it("retries a complete change without a second version or event", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    await withStore(root, async (storage) => {
      const first = await sleep(storage);
      const second = await sleep(storage);
      expect(second).toMatchObject({ version: first.version, eventId: first.eventId });
      expect(readKnowledgeStore(storage).version).toBe(first.version);
      expect(
        storage.events
          .list({ afterSeq: 0, limit: 500 })
          .filter((event) => event.type === "knowledge.rule.state_changed"),
      ).toHaveLength(1);
    });
  });

  it("publishes a profile version only together with its change event", async () => {
    const root = await repository();
    await migrate(root, new Map([[ruleId, scoped]]));
    await withStore(root, async (storage) => {
      const before = readKnowledgeStore(storage);
      const bytes = new TextEncoder().encode("{}\n");
      // An event the store refuses rolls the version back with it.
      await expect(
        writeKnowledge(storage, {
          request: {
            requestId: `kwr_${"8".repeat(24)}`,
            origin: "lervo",
            baseVersion: before.version,
            afterRequestIds: [],
            changes: [
              {
                itemId: `profile_${"a".repeat(24)}`,
                kind: "rule_profile",
                contentHash: sha256(bytes),
              },
            ],
          },
          contents: new Map([[sha256(bytes), bytes]]),
          writer: "local",
          withVersion: () => [{ type: "knowledge.rule.state_changed", payload: { ruleId } }],
        }),
      ).rejects.toThrow();
      expect(readKnowledgeStore(storage).version).toBe(before.version);
      const changed = await sleep(storage);
      const recorded = storage.events
        .list({ afterSeq: 0, limit: 500 })
        .filter((event) => event.type === "knowledge.rule.state_changed");
      expect(recorded.map((event) => event.eventId)).toEqual([changed.eventId]);
      expect(recorded[0]!.payload).toMatchObject({ version: changed.version });
    });
  });
});

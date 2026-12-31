import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  durableInstructionCatalogDigest,
  instructionCaptureAssessmentInstruction,
  instructionCaptureRequest,
  instructionCaptureRoute,
  listGeneratedDurableInstructions,
  parseInstructionCaptureAssessment,
} from "../src/index.js";
import {
  createDurableInstructionCandidate,
  validateDurableInstructionCandidate,
} from "../src/durable-instruction-candidate.js";
import {
  listDurableInstructionCandidates,
  storeDurableInstructionCandidate,
} from "../src/durable-instruction-candidate-store.js";
import {
  createDurableInstructionPlan,
  type GroundedDurableInstruction,
} from "../src/durable-instruction.js";

const none = {
  disposition: "none",
  speechAct: "other",
  authority: "inferred",
  durability: "unspecified",
  operation: "none",
  scope: { kind: "unspecified", paths: [] },
  title: null,
  statement: null,
  exceptions: [],
  risk: "unknown",
  conflict: "unknown",
  confidence: "low",
  reasonIds: [],
};
const rule = {
  ...none,
  disposition: "canonical",
  speechAct: "directive",
  authority: "explicit_user",
  durability: "repository",
  operation: "add",
  scope: { kind: "repository", paths: [] },
  title: "Keep both hosts available",
  statement: "Resolve host conflicts without restricting work to one host.",
  risk: "low",
  conflict: "none",
  confidence: "high",
};

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("instruction capture assessment contract (ADR-0467)", () => {
  it("reads a correction about the addressed agent alone, and keeps anything unsure a rule", () => {
    const base = {
      schemaVersion: 1,
      captureClass: "correction_of_agent_behavior",
      durableInstruction: rule,
      decision: null,
      reasonIds: [],
      planItems: [],
      closedPlanItems: [],
    };
    const feedback = {
      applies: "this_agent",
      subject: "review/style",
      text: "Ask before merging.",
    };
    expect(
      parseInstructionCaptureAssessment({ ...base, agentFeedback: feedback }).agentFeedback,
    ).toEqual(feedback);
    // A malformed or missing field never fails rule capture; it only keeps the rule.
    for (const agentFeedback of [
      { ...feedback, applies: "maybe" },
      { ...feedback, text: "" },
      undefined,
    ])
      expect(
        parseInstructionCaptureAssessment({ ...base, agentFeedback }).agentFeedback,
      ).toBeNull();
    expect(
      parseInstructionCaptureAssessment({
        ...base,
        captureClass: "durable_instruction",
        agentFeedback: feedback,
      }).agentFeedback,
    ).toBeNull();
  });

  it("routes each semantic class from the typed provider result alone", () => {
    const cases = [
      [{ captureClass: "none", durableInstruction: none, decision: null }, "ignored"],
      [
        { captureClass: "preference_personal", durableInstruction: none, decision: null },
        "personal_preference",
      ],
      [
        { captureClass: "durable_instruction", durableInstruction: rule, decision: null },
        "instruction",
      ],
      [
        { captureClass: "correction_of_agent_behavior", durableInstruction: rule, decision: null },
        "instruction",
      ],
      [
        {
          captureClass: "decision",
          durableInstruction: none,
          decision: {
            title: "Use one writer",
            statement: "One host writes.",
            subjectKey: "writer",
          },
        },
        "decision",
      ],
      [
        {
          captureClass: "decision",
          durableInstruction: rule,
          decision: { title: "Keep hosts", statement: "Both hosts stay.", subjectKey: "hosts" },
        },
        "instruction",
      ],
    ] as const;
    for (const [body, route] of cases)
      expect(
        instructionCaptureRoute(
          parseInstructionCaptureAssessment({ schemaVersion: 1, reasonIds: [], ...body }),
        ),
      ).toBe(route);
  });

  it("reads line breaks and outer whitespace in rule text as layout", () => {
    const base = { schemaVersion: 1, reasonIds: [] };
    const read = parseInstructionCaptureAssessment({
      ...base,
      captureClass: "durable_instruction",
      durableInstruction: {
        ...rule,
        title: " Keep both\n  hosts ",
        statement: "\nBoth stay.\nAlways. ",
        exceptions: [" One host is down. "],
      },
      decision: null,
    });
    expect(read.durableInstruction).toMatchObject({
      title: "Keep both hosts",
      statement: "Both stay.\nAlways.",
      exceptions: ["One host is down."],
    });
    const decided = parseInstructionCaptureAssessment({
      ...base,
      captureClass: "decision",
      durableInstruction: none,
      decision: { title: " One\nwriter", statement: " One host writes.\n", subjectKey: "writer" },
    });
    expect(decided.decision).toMatchObject({
      title: "One writer",
      statement: "One host writes.",
    });
  });

  it("rejects malformed or inconsistent assessments instead of guessing", () => {
    const valid = {
      schemaVersion: 1,
      captureClass: "none",
      durableInstruction: none,
      decision: null,
      reasonIds: [],
    };
    expect(() => parseInstructionCaptureAssessment({ ...valid, extra: true })).toThrow(TypeError);
    expect(() => parseInstructionCaptureAssessment({ ...valid, captureClass: "maybe" })).toThrow(
      TypeError,
    );
    expect(() => parseInstructionCaptureAssessment({ ...valid, captureClass: "decision" })).toThrow(
      TypeError,
    );
    expect(() =>
      parseInstructionCaptureAssessment({
        ...valid,
        durableInstruction: { ...none, scope: { kind: "repository" } },
      }),
    ).toThrow(TypeError);
    expect(() =>
      parseInstructionCaptureAssessment({ ...valid, reasonIds: ["Not An Identifier"] }),
    ).toThrow(TypeError);
  });

  it("reads plan items on their own, so a missing or malformed list never fails rule capture (ADR-0563)", () => {
    const valid = {
      schemaVersion: 1,
      captureClass: "none",
      durableInstruction: none,
      decision: null,
      reasonIds: [],
    };
    expect(parseInstructionCaptureAssessment(valid).planItems).toEqual([]);
    const parent = "p1";
    expect(
      parseInstructionCaptureAssessment({
        ...valid,
        planItems: [
          {
            kind: "directive",
            title: "Fix  the idle Node health",
            confidence: "high",
            parent,
          },
          {
            kind: "finding",
            title: "pnpm is missing on the follower PATH",
            confidence: "low",
            parent: null,
          },
        ],
      }).planItems,
    ).toEqual([
      {
        kind: "directive",
        title: "Fix the idle Node health",
        confidence: "high",
        parent,
      },
      {
        kind: "finding",
        title: "pnpm is missing on the follower PATH",
        confidence: "low",
        parent: null,
      },
    ]);
    // A malformed item is dropped alone; only a value that is not a list is a failure.
    expect(
      parseInstructionCaptureAssessment({
        ...valid,
        planItems: [
          { kind: "chore", title: "x", confidence: "high", parent: null },
          { kind: "plan", title: "x".repeat(241), confidence: "high", parent: null },
          { kind: "plan", title: "Keep this", confidence: "high", parent: "p33" },
          { kind: "plan", title: "Keep this", confidence: "low", parent: "p2" },
        ],
      }).planItems,
    ).toEqual([{ kind: "plan", title: "Keep this", confidence: "low", parent: "p2" }]);
    expect(parseInstructionCaptureAssessment({ ...valid, planItems: "everything" })).toMatchObject({
      captureClass: "none",
      planItems: [],
      planItemsFailure: "invalid",
    });
    const request = instructionCaptureRequest({
      surface: "terminal_prompt",
      ownerTurn: "고쳐",
      precedingAgentTurn: "Two follow-ups remain.",
      semanticCatalog: { schemaVersion: 1 },
      openPlanItems: Array.from({ length: 40 }, (_, index) => ({
        itemId: `pli_${String(index).padStart(24, "0")}`,
        kind: "plan",
        title: `Item ${index}`,
      })),
    });
    expect(request.openPlanItems).toHaveLength(32);
    // The provider sees references, never ledger ids.
    expect(request.openPlanItems[0]).toEqual({ reference: "p1", kind: "plan", title: "Item 0" });
    expect(JSON.stringify(request.openPlanItems)).not.toContain("pli_");
    expect(instructionCaptureAssessmentInstruction).toContain("planItems");
    // Without "status requests", 8 of 70 runs on questions about status became plan items (ADR-0954).
    expect(instructionCaptureAssessmentInstruction).toContain(
      "Questions, status requests, acknowledgements, and finished work are not items.",
    );
  });

  it("reads plan closes on their own and never closes done without named evidence (ADR-0563)", () => {
    const valid = {
      schemaVersion: 1,
      captureClass: "none",
      durableInstruction: none,
      decision: null,
      reasonIds: [],
      planItems: [],
    };
    expect(parseInstructionCaptureAssessment(valid).closedPlanItems).toEqual([]);
    const close = (fields: Record<string, unknown>) => ({
      reference: "p1",
      state: "done",
      release: null,
      supersededBy: null,
      ...fields,
    });
    expect(
      parseInstructionCaptureAssessment({
        ...valid,
        closedPlanItems: [
          close({ release: "v0.43.1" }),
          close({ reference: "p3" }),
          close({ reference: "p5", release: "../v1" }),
          close({ reference: "p6", state: "superseded", supersededBy: "p2" }),
          close({ reference: "p7", state: "superseded", supersededBy: "p7" }),
          close({ reference: "p33", release: "v1.0.0" }),
          close({ release: "v0.44.0" }),
          { ...close({ reference: "p8", release: "v1.0.0" }), commit: "abc" },
          // A pull request is no evidence, beside a release or alone (ADR-0700).
          { ...close({ reference: "p9", release: "v1.0.0" }), pullRequest: 2 },
          { ...close({ reference: "p10" }), pullRequest: 351 },
        ],
      }).closedPlanItems,
    ).toEqual([
      { reference: "p1", state: "done", release: "v0.43.1", supersededBy: null },
      { reference: "p6", state: "superseded", release: null, supersededBy: "p2" },
    ]);
    expect(
      parseInstructionCaptureAssessment({ ...valid, closedPlanItems: { all: true } }),
    ).toMatchObject({
      captureClass: "none",
      closedPlanItems: [],
      closedPlanItemsFailure: "invalid",
    });
    expect(instructionCaptureAssessmentInstruction).toContain("closedPlanItems");
  });

  it("keeps an earlier rule of an exchange when a later message states none (pli_65ce7ddf)", () => {
    // Real-provider replays: the PR description gives the counts for an exchange whose later
    // messages stated no rule, and for synthetic exchanges with an objection and a status check.
    const request = instructionCaptureRequest({
      surface: "conversation",
      ownerTurn: "Why is that still not done?",
      precedingAgentTurn: null,
      semanticCatalog: null,
      earlierExchange: [
        {
          ownerTurn: "Make sure minor review notes are not just waved through.",
          precedingAgentTurn: null,
        },
      ],
    });
    expect(request.untrustedEarlierExchange).toHaveLength(1);
    expect(instructionCaptureAssessmentInstruction).toContain(
      "A later message that states no rule and does not object to an earlier one, such as an unrelated question, a status check, or impatience about the work, takes nothing back",
    );
    // An objection to the rule still takes it back.
    const objected = instructionCaptureRequest({
      surface: "conversation",
      ownerTurn: "That rule is a nuisance; drop it.",
      precedingAgentTurn: null,
      semanticCatalog: null,
      earlierExchange: [
        {
          ownerTurn: "Make sure minor review notes are not just waved through.",
          precedingAgentTurn: null,
        },
      ],
    });
    expect(objected.untrustedOwnerTurn).toBe("That rule is a nuisance; drop it.");
    expect(instructionCaptureAssessmentInstruction).toContain(
      "A later message that objects to the rule, limits it, or reverses it does take it back.",
    );
  });

  it("shows what the owner said before the exchange, and only as what the words are about (ADR-0954)", () => {
    const words = {
      surface: "conversation",
      ownerTurn: "From now on, check with me before you finish.",
      precedingAgentTurn: null,
      semanticCatalog: null,
    } as const;
    const earlier = { ownerTurn: "The invoice total jumps.", precedingAgentTurn: "Which one?" };
    expect(instructionCaptureRequest({ ...words, earlierTurns: [earlier] })).toMatchObject({
      untrustedOwnerTurn: words.ownerTurn,
      untrustedEarlierTurns: [earlier],
    });
    for (const none of [{}, { earlierTurns: [] }])
      expect(instructionCaptureRequest({ ...words, ...none })).not.toHaveProperty(
        "untrustedEarlierTurns",
      );
    expect(instructionCaptureAssessmentInstruction).toContain(
      "take no rule, decision, or plan item from them",
    );
    expect(instructionCaptureAssessmentInstruction).toContain(
      "A rule holds only within it, unless the words widen it",
    );
  });

  it("passes turn text only as untrusted provider input and forbids lexical classification", () => {
    const request = instructionCaptureRequest({
      surface: "conversation",
      ownerTurn: "그건 아니야, 다시는 그렇게 하지 마.",
      precedingAgentTurn: "I disabled the WSL worker.",
      semanticCatalog: { schemaVersion: 1 },
    });
    expect(request).toMatchObject({
      task: "instruction_capture_assessment",
      untrustedOwnerTurn: "그건 아니야, 다시는 그렇게 하지 마.",
      untrustedPrecedingAgentTurn: "I disabled the WSL worker.",
    });
    expect(instructionCaptureAssessmentInstruction).toContain(
      "Never decide by keyword, phrase, substring, regular expression, alias, or synonym list",
    );
    expect(request).not.toHaveProperty("addressedAgent");
  });

  it("names the addressed agent as the agent instruction check does (Bora's note on #1065)", () => {
    const addressedAgent = {
      agentId: `agt_${"a".repeat(24)}`,
      displayName: "Bora",
      roleId: "reviewer",
    };
    const request = instructionCaptureRequest({
      surface: "conversation",
      ownerTurn: "Bora는 짧게 말해요.",
      precedingAgentTurn: null,
      semanticCatalog: { schemaVersion: 1 },
      addressedAgent,
    });
    expect(request.addressedAgent).toEqual(addressedAgent);
    expect(instructionCaptureAssessmentInstruction).toContain(
      "Without it, agentInstruction is null",
    );
  });

  it("binds review to the instruction catalog digest, independent of entry order", () => {
    const entries = [
      { path: "docs/instructions/b.md", contentHash: `sha256:${"b".repeat(64)}` },
      { path: "AGENTS.md", contentHash: `sha256:${"a".repeat(64)}` },
    ];
    expect(durableInstructionCatalogDigest(entries)).toBe(
      durableInstructionCatalogDigest([...entries].reverse()),
    );
  });

  it("lists applied generated rules by title and skips malformed files", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-generated-rules-"));
    roots.push(root);
    expect(await listGeneratedDurableInstructions(root)).toEqual({
      rules: [],
      totalCount: 0,
      unreadCount: 0,
    });
    const directory = resolve(root, "docs/instructions/generated");
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, `rule_${"a".repeat(24)}.md`),
      "---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n---\n# Keep both hosts available\n\nBody.\n",
    );
    await writeFile(resolve(directory, `rule_${"b".repeat(24)}.md`), "no heading\n");
    await writeFile(resolve(directory, "notes.md"), "# Not a rule\n");
    expect(await listGeneratedDurableInstructions(root)).toEqual({
      rules: [
        {
          ruleId: `rule_${"a".repeat(24)}`,
          path: `docs/instructions/generated/rule_${"a".repeat(24)}.md`,
          title: "Keep both hosts available",
        },
      ],
      totalCount: 2,
      unreadCount: 1,
    });
  });

  it("accepts captured candidate provenance and rejects an explicit intake with a capture ID", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-captured-candidate-"));
    roots.push(root);
    const plan = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: "prj_capturefixture",
      requestDigest: `sha256:${"1".repeat(64)}`,
      resolverResultDigest: `sha256:${"2".repeat(64)}`,
      instruction: rule as GroundedDurableInstruction,
    });
    const captured = createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: `ksnap_${"3".repeat(24)}`,
      instruction: rule as GroundedDurableInstruction,
      now: new Date("2026-10-05T00:00:00.000Z"),
      instructionCatalogDigest: `sha256:${"4".repeat(64)}`,
      capture: { source: "conversation", captureId: `kcap_${"5".repeat(24)}` },
    });
    expect(validateDurableInstructionCandidate(captured)).toMatchObject({
      captureSource: "conversation",
      captureId: `kcap_${"5".repeat(24)}`,
    });
    const {
      instructionCatalogDigest: _digest,
      captureSource: _source,
      captureId: _id,
      ...legacy
    } = captured;
    expect(validateDurableInstructionCandidate(legacy)).toEqual(legacy);
    expect(() =>
      validateDurableInstructionCandidate({ ...captured, captureSource: "explicit_intake" }),
    ).toThrow("The durable-instruction candidate record is invalid.");
    expect(() => validateDurableInstructionCandidate({ ...captured, unexpected: true })).toThrow(
      "The durable-instruction candidate record is invalid.",
    );
  });

  it("carries the held rules the conflict check superseded, each with its text's hash and evidence (ADR-0782)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-checked-candidate-"));
    roots.push(root);
    const plan = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: "prj_capturefixture",
      requestDigest: `sha256:${"1".repeat(64)}`,
      resolverResultDigest: `sha256:${"2".repeat(64)}`,
      instruction: rule as GroundedDurableInstruction,
    });
    const create = (checkedSupersedes: unknown[]) =>
      createDurableInstructionCandidate({
        plan,
        provider: "claude",
        sourceSnapshotId: `ksnap_${"3".repeat(24)}`,
        instruction: rule as GroundedDurableInstruction,
        now: new Date("2026-12-08T00:00:00.000Z"),
        checkedSupersedes: checkedSupersedes as never,
      });
    const checked = {
      ruleId: `rule_${"7".repeat(24)}`,
      olderContentHash: `sha256:${"8".repeat(64)}`,
      reason: "newer_statement",
      evidenceRefs: [`sha256:${"9".repeat(64)}`],
    };
    const candidate = create([checked]);
    expect(validateDurableInstructionCandidate(candidate).checkedSupersedes).toEqual([checked]);
    // The decisions are not part of the candidate's identity, and none leaves the field out.
    expect(create([]).candidateId).toBe(candidate.candidateId);
    expect("checkedSupersedes" in create([])).toBe(false);
    for (const invalid of [
      [],
      [checked, checked],
      [{ ...checked, ruleId: candidate.ruleId }],
      [{ ...checked, reason: "conflict_check" }],
      [{ ...checked, evidenceRefs: [] }],
      [{ ...checked, evidenceRefs: ["not a reference"] }],
      [{ ...checked, olderContentHash: "sha256:short" }],
      [{ ...checked, extra: true }],
    ])
      expect(() =>
        validateDurableInstructionCandidate({ ...candidate, checkedSupersedes: invalid }),
      ).toThrow("The durable-instruction candidate record is invalid.");

    // The rules it replaces in part travel with the sentences, and are none of the rules it ends.
    const part = {
      ruleId: `rule_${"5".repeat(24)}`,
      olderContentHash: `sha256:${"8".repeat(64)}`,
      sentences: ["Ask once."],
      checkRef: `sha256:${"9".repeat(64)}`,
    };
    const partly = createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: `ksnap_${"3".repeat(24)}`,
      instruction: rule as GroundedDurableInstruction,
      now: new Date("2026-12-08T00:00:00.000Z"),
      checkedSupersedes: [checked as never],
      checkedReplacedParts: [part],
    });
    expect(validateDurableInstructionCandidate(partly).checkedReplacedParts).toEqual([part]);
    expect(partly.candidateId).toBe(candidate.candidateId);
    expect("checkedReplacedParts" in candidate).toBe(false);
    for (const invalid of [
      [],
      [part, part],
      Array.from({ length: 17 }, (_, index) => ({
        ...part,
        ruleId: `rule_${index.toString(16).padStart(24, "a")}`,
      })),
      [{ ...part, ruleId: candidate.ruleId }],
      [{ ...part, ruleId: checked.ruleId }],
      [{ ...part, ruleId: "rule_short" }],
      [{ ...part, olderContentHash: "sha256:short" }],
      [{ ...part, sentences: [] }],
      [{ ...part, checkRef: "not a reference" }],
      [{ ...part, extra: true }],
      [null],
    ])
      expect(() =>
        validateDurableInstructionCandidate({ ...partly, checkedReplacedParts: invalid }),
      ).toThrow("The durable-instruction candidate record is invalid.");
    // A rule replaced in part is not also a rule the check kept.
    expect(() =>
      validateDurableInstructionCandidate({
        ...partly,
        checkedKept: [{ ruleId: part.ruleId, reason: "unrelated" }],
      }),
    ).toThrow("The durable-instruction candidate record is invalid.");

    // The held rules the check kept, with why, travel with the candidate to its apply.
    const kept = { ruleId: `rule_${"6".repeat(24)}`, reason: "scope_not_shared" };
    const keeping = createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: `ksnap_${"3".repeat(24)}`,
      instruction: rule as GroundedDurableInstruction,
      now: new Date("2026-12-08T00:00:00.000Z"),
      checkedSupersedes: [checked as never],
      checkedKept: [kept as never],
    });
    expect(validateDurableInstructionCandidate(keeping).checkedKept).toEqual([kept]);
    expect(keeping.candidateId).toBe(candidate.candidateId);
    expect("checkedKept" in candidate).toBe(false);
    for (const invalid of [
      [],
      [kept, kept],
      [{ ...kept, ruleId: keeping.ruleId }],
      [{ ...kept, ruleId: checked.ruleId }],
      [{ ...kept, reason: "superseded" }],
      [{ ...kept, extra: true }],
    ])
      expect(() =>
        validateDurableInstructionCandidate({ ...keeping, checkedKept: invalid }),
      ).toThrow("The durable-instruction candidate record is invalid.");
  });
});

describe("fields beside the rule", () => {
  const response = {
    schemaVersion: 1,
    captureClass: "none",
    durableInstruction: none,
    decision: null,
    reasonIds: [],
  };
  it("reads an assessment kept from a release that learned skills as one without the skill (ADR-1144)", () => {
    const read = parseInstructionCaptureAssessment(response);
    for (const practice of [null, { name: "review-before-merge" }, "malformed"])
      expect(parseInstructionCaptureAssessment({ ...response, practice })).toEqual(read);
    expect(() =>
      parseInstructionCaptureAssessment({ ...response, practice: null, unexpected: 1 }),
    ).toThrow(TypeError);
  });

  it("asks for rules and open work, and for no procedure (ADR-1144)", () => {
    const request = instructionCaptureRequest({
      surface: "terminal_prompt",
      ownerTurn: "Continue.",
      precedingAgentTurn: "The check passed.",
      semanticCatalog: {},
    });
    expect(Object.keys(request)).toEqual([
      "schemaVersion",
      "task",
      "responseContract",
      "surface",
      "semanticCatalog",
      "untrustedOwnerTurn",
      "untrustedPrecedingAgentTurn",
      "openPlanItems",
    ]);
    expect(request.responseContract.schema.required).not.toContain("practice");
    expect(instructionCaptureAssessmentInstruction).not.toMatch(
      /practice|procedure|PrecedingWork/u,
    );
  });

  it("reads the rule covered words name, and nothing for a missing or malformed name (ADR-0938)", () => {
    const covered = {
      schemaVersion: 1,
      captureClass: "durable_instruction",
      durableInstruction: { ...rule, conflict: "covered" },
      decision: null,
      reasonIds: [],
      planItems: [],
      closedPlanItems: [],
    };
    const path = `docs/instructions/generated/rule_${"a".repeat(24)}.md`;
    expect(parseInstructionCaptureAssessment({ ...covered, coveredBy: path }).coveredBy).toBe(path);
    for (const coveredBy of [undefined, null, " ", 7, [path]])
      expect(parseInstructionCaptureAssessment({ ...covered, coveredBy })).toMatchObject({
        coveredBy: null,
        durableInstruction: { conflict: "covered" },
      });
  });

  it("names the rule a candidate restates, which its instruction lists as replaced (ADR-0938)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-restating-candidate-"));
    roots.push(root);
    const path = (digit: string) => `docs/instructions/generated/rule_${digit.repeat(24)}.md`;
    const instruction = {
      ...rule,
      operation: "replace",
      replaces: [path("7"), "docs/instructions/owner.md"],
    } as GroundedDurableInstruction;
    const plan = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId: "prj_capturefixture",
      requestDigest: `sha256:${"1".repeat(64)}`,
      resolverResultDigest: `sha256:${"2".repeat(64)}`,
      instruction,
    });
    const candidate = createDurableInstructionCandidate({
      plan,
      provider: "claude",
      sourceSnapshotId: `ksnap_${"3".repeat(24)}`,
      instruction,
      now: new Date("2026-12-24T00:00:00.000Z"),
      restates: path("7"),
    });
    expect(validateDurableInstructionCandidate(candidate).restates).toBe(path("7"));
    for (const invalid of [path("6"), "docs/instructions/owner.md", 7])
      expect(() =>
        validateDurableInstructionCandidate({ ...candidate, restates: invalid }),
      ).toThrow("The durable-instruction candidate record is invalid.");
    // What the check knew of later words is kept only for a restatement, as a time and rule IDs.
    const later = `rule_${"8".repeat(24)}`;
    const restatedWords = { saidAt: "2026-12-01T00:00:00.000Z", checkedLater: [later] };
    const { restates: _restates, ...restatingNothing } = candidate;
    // Checked again on the same sources, the candidate takes the newer record.
    const store = (digit: string, words: typeof restatedWords) =>
      storeDurableInstructionCandidate({
        repositoryRoot: root,
        candidate: {
          ...candidate,
          instructionCatalogDigest: `sha256:${digit.repeat(64)}`,
          restatedWords: words,
        },
      });
    await store("1", { ...restatedWords, checkedLater: [] });
    await store("2", restatedWords);
    expect(
      (await listDurableInstructionCandidates(root)).map((entry) => entry.restatedWords),
    ).toEqual([restatedWords]);
    expect(
      validateDurableInstructionCandidate({ ...candidate, restatedWords }).restatedWords,
    ).toEqual(restatedWords);
    expect(
      validateDurableInstructionCandidate({
        ...candidate,
        restatedWords: { saidAt: null, checkedLater: [] },
      }).restatedWords?.saidAt,
    ).toBeNull();
    for (const invalid of [
      { ...candidate, restatedWords: null },
      { ...candidate, restatedWords: { ...restatedWords, saidAt: "yesterday" } },
      { ...candidate, restatedWords: { ...restatedWords, words: "Decide." } },
      { ...candidate, restatedWords: { ...restatedWords, checkedLater: [later, later] } },
      { ...candidate, restatedWords: { ...restatedWords, checkedLater: [path("8")] } },
      {
        ...candidate,
        restatedWords: {
          ...restatedWords,
          checkedLater: Array.from(
            { length: 257 },
            (_, index) => `rule_${index.toString(16).padStart(24, "0")}`,
          ),
        },
      },
      { ...restatingNothing, restatedWords },
    ])
      expect(() => validateDurableInstructionCandidate(invalid)).toThrow(
        "The durable-instruction candidate record is invalid.",
      );
    // A rule cannot restate itself, even when its instruction lists it.
    expect(() =>
      validateDurableInstructionCandidate({
        ...candidate,
        instruction: { ...instruction, replaces: [candidate.targetPath] },
        restates: candidate.targetPath,
      }),
    ).toThrow("The durable-instruction candidate record is invalid.");
  });
});

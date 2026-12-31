import { describe, expect, it, vi } from "vitest";

import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_SESSION_START_CHARACTERS,
  MAXIMUM_DELIVERED,
  knowledgeGlobMatch,
  knowledgeRuleProfile,
  knowledgeScopeMatch,
  selectKnowledgeDelivery,
  type KnowledgeDeliveryTrigger,
  type KnowledgeRuleProfile,
} from "../src/index.js";

const HEADER = "Lervo knowledge v3 (sha256:abc)";
const anyone = { role: null, phase: null };

function rule(
  id: string,
  fields: string,
  body = `Body of ${id}.`,
  hash = `sha256:${id}`,
): KnowledgeRuleProfile {
  const ruleId = `rule_${id.padEnd(24, "0")}`;
  const text = `---\nlervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n${fields
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => `    ${line}`)
    .join("\n")}\n---\n\n# Rule ${id}\n\n${body}\n`;
  return knowledgeRuleProfile(ruleId, text, hash)!;
}

/** The rule with a judge that reads the agent's own words for it. */
function judgedInWords(profile: KnowledgeRuleProfile): KnowledgeRuleProfile {
  return {
    ...profile,
    enforcement: {
      basedOn: "sha256:r",
      points: [{ point: "turn_words", check: "what an answer says" }],
      none: null,
      noMechanism: [],
      by: "lervo",
      evidenceRefs: [],
      decidedAt: "2026-12-27T00:00:00.000Z",
    },
  };
}

function select(
  rules: readonly KnowledgeRuleProfile[],
  trigger: KnowledgeDeliveryTrigger,
  session = EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  characterLimit = KNOWLEDGE_ACTION_CHARACTERS,
) {
  return selectKnowledgeDelivery({
    header: HEADER,
    rules,
    trigger,
    actor: anyone,
    session,
    characterLimit,
  });
}

describe("owner rule profiles", () => {
  it("reads weight, scope, and state, and treats an older rule as active, normal, unscoped", () => {
    const scoped = rule(
      "a1",
      "weight: required\nscope:\n  paths: [apps/cli/**, /etc/passwd, ../up]\n  actions: [commit, fly]\n  phases: implementation",
    );
    expect(scoped).toMatchObject({
      weight: "required",
      state: "active",
      scope: { paths: ["apps/cli/**"], actions: ["commit"], phases: ["implementation"], roles: [] },
    });
    const old = knowledgeRuleProfile(
      "rule_b",
      "---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n---\n\n# Old rule\n",
      "sha256:b",
    );
    expect(old).toMatchObject({ weight: "normal", state: "active", dormantBecause: null });
    expect(rule("c1", "weight: loud\nstate: dormant\ndormantBecause: imported")).toMatchObject({
      weight: "normal",
      state: "dormant",
      dormantBecause: "imported",
    });
    expect(knowledgeRuleProfile("rule_x", "no heading\n", "sha256:x")).toBeNull();
    // The top-level `paths` list applied instruction preparation reads is scope too.
    const topLevel = knowledgeRuleProfile(
      "rule_t",
      "---\npaths:\n  - packages/api\n---\n\n# Keep the API stable\n",
      "sha256:t",
    );
    expect(topLevel?.scope.paths).toEqual(["packages/api"]);
  });
});

describe("delivery scope", () => {
  it("matches globs, ranks narrower ones higher, and keeps a directory from narrower globs", () => {
    expect(knowledgeGlobMatch("apps/**", "apps/cli/src/a.ts")).not.toBeNull();
    expect(knowledgeGlobMatch("apps/cli/src/*.ts", "apps/cli/src/a.ts")!).toBeGreaterThan(
      knowledgeGlobMatch("apps/**", "apps/cli/src/a.ts")!,
    );
    expect(knowledgeGlobMatch("apps/cli/src/*.ts", "apps/cli/src/nested/a.ts")).toBeNull();
    expect(knowledgeGlobMatch("**/*.md", "README.md")).not.toBeNull();
    expect(knowledgeGlobMatch("apps/cli/**", "apps/cli/")).not.toBeNull();
    expect(knowledgeGlobMatch("apps/cli/**", "apps/")).toBeNull();
    expect(knowledgeGlobMatch("docs/", "docs/a.md")).not.toBeNull();
    // A literal path covers itself and what is below it, never a sibling sharing its prefix.
    expect(knowledgeGlobMatch("apps/cli", "apps/cli/src/a.ts")).not.toBeNull();
    expect(knowledgeGlobMatch("apps/cli", "apps/cli-two/a.ts")).toBeNull();
  });

  it("compiles a glob only when the text before its first wildcard can match", () => {
    // Each tool call compares every kept memory's paths, so a compile for each one that names
    // another folder made the call slower with every memory kept.
    const compiled: string[] = [];
    vi.stubGlobal(
      "RegExp",
      new Proxy(RegExp, {
        construct(target, args: [string, string]) {
          compiled.push(args[0]);
          return new target(...args);
        },
      }),
    );
    try {
      const path = "apps/cli/src/a.ts";
      for (let index = 0; index < 100; index += 1) {
        expect(knowledgeGlobMatch(`packages/kept-${index}/**`, path)).toBeNull();
        expect(knowledgeGlobMatch(`packages/kept-${index}/a.ts`, path)).toBeNull();
        expect(knowledgeGlobMatch(`docs/kept-${index}/`, path)).toBeNull();
      }
      expect(compiled).toEqual([]);
      expect(knowledgeGlobMatch("apps/*/src/**", path)).not.toBeNull();
      expect(knowledgeGlobMatch("**/a.ts", path)).not.toBeNull();
      expect(compiled).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("brings a rule narrowed to edit at prompts and writes, never at reads, the start, or other actions", () => {
    // The scope derivation's instructions say this of `edit`; a rule that also governs another act
    // lists that act too. A read, or a call Lervo does not classify, is not an edit (ADR-0856).
    const edit = rule("e1", "scope:\n  actions: [edit]");
    expect(knowledgeScopeMatch(edit, { kind: "session_start" }, anyone)).toBeNull();
    expect(knowledgeScopeMatch(edit, { kind: "prompt" }, anyone)).toBe(1);
    expect(knowledgeScopeMatch(edit, { kind: "read", paths: ["apps/x.ts"] }, anyone)).toBeNull();
    expect(knowledgeScopeMatch(edit, { kind: "read", paths: [] }, anyone)).toBeNull();
    expect(knowledgeScopeMatch(edit, { kind: "write", paths: ["apps/x.ts"] }, anyone)).toBe(1);
    // A rule naming both paths and edit governs edits there; a read of its path does not bring it.
    const editHere = rule("e2", "scope:\n  paths: [apps/**]\n  actions: [edit]");
    expect(
      knowledgeScopeMatch(editHere, { kind: "read", paths: ["apps/x.ts"] }, anyone),
    ).toBeNull();
    expect(knowledgeScopeMatch(editHere, { kind: "write", paths: ["apps/x.ts"] }, anyone)).toBe(
      knowledgeGlobMatch("apps/**", "apps/x.ts")! + 1,
    );
    // A path rule that names no action governs every act there, a read included.
    const here = rule("p1", "scope:\n  paths: [apps/**]");
    expect(
      knowledgeScopeMatch(here, { kind: "read", paths: ["apps/x.ts"] }, anyone),
    ).not.toBeNull();
    for (const action of [
      "commit",
      "push",
      "merge",
      "claim",
      "pull_request",
      "review",
      "release",
      "assign",
    ] as const)
      expect(knowledgeScopeMatch(edit, { kind: "action", action }, anyone)).toBeNull();
  });

  it("holds a possible write only for the rules for editing, never for a path rule or a rule for every action (ADR-0860)", () => {
    // A shell statement Lervo does not model may write the names it carries, or nothing.
    const possible = { kind: "write", paths: ["apps/x.ts"], possible: true } as const;
    const edit = rule("e1", "scope:\n  actions: [edit]");
    const editHere = rule("e2", "scope:\n  paths: [apps/**]\n  actions: [edit]");
    const here = rule("p1", "scope:\n  paths: [apps/**]");
    expect(knowledgeScopeMatch(edit, possible, anyone)).toBe(1);
    expect(knowledgeScopeMatch(editHere, possible, anyone)).toBe(
      knowledgeGlobMatch("apps/**", "apps/x.ts")! + 1,
    );
    // A path rule that names no action comes with the read of its paths, not with a possible write.
    expect(knowledgeScopeMatch(here, possible, anyone)).toBeNull();
    expect(
      knowledgeScopeMatch(here, { kind: "write", paths: ["apps/x.ts"] }, anyone),
    ).not.toBeNull();

    const held = select([edit, editHere, here], possible);
    expect(held).toMatchObject({
      decision: "deny",
      loadedRuleIds: [editHere.ruleId, edit.ruleId],
    });
    expect(held.text).not.toContain("Body of p1");
    // The rules held, the same call runs; no once-per-scope denial is left behind.
    expect(held.session.deniedScopes).toEqual([]);
    expect(select([edit, editHere, here], possible, held.session).decision).toBe("none");

    // A rule for every action rides on a possible write as context and never holds it.
    const everywhere = rule("a1", "weight: required");
    const wide = select([everywhere, here], possible);
    expect(wide).toMatchObject({ decision: "context", loadedRuleIds: [everywhere.ruleId] });
    expect(wide.session.deniedScopes).toEqual([]);
  });

  it("brings files already written the rules a write of them would, says why, and denies nothing (ADR-0886)", () => {
    const written = { kind: "written", paths: ["apps/x.ts", "a", "b", "c", "d"] } as const;
    const edit = rule("e1", "scope:\n  actions: [edit]", "E".repeat(900));
    const here = rule("p1", "scope:\n  paths: [apps/**]", "P".repeat(900));
    const elsewhere = rule("p2", "scope:\n  paths: [docs/**]");
    const first = select([edit, here, elsewhere], written);
    expect(first).toMatchObject({ decision: "context", loadedRuleIds: [here.ruleId] });
    expect(first.text).toContain("an earlier command wrote (apps/x.ts, a, b, +2 more)");
    expect(first.text).toContain("1 more owner rule for editing files comes in full");
    expect(first.deferredRuleIds).toEqual([edit.ruleId]);
    expect(first.session.deniedScopes).toEqual([]);
    const next = select([edit, here, elsewhere], written, first.session);
    expect(next).toMatchObject({ decision: "context", loadedRuleIds: [edit.ruleId] });
    expect(select([edit, here, elsewhere], written, next.session).decision).toBe("none");
    // A failed look is told whether or not a written file is known (ADR-0908).
    expect(first.text).not.toContain("could not see");
    const partly = select([edit], { kind: "written", paths: ["README.md"], unseen: true });
    expect(partly.text).toContain("wrote (README.md). Lervo could not see whether");
    // An earlier turn's files are not sent back to be checked again (ADR-1054).
    const past = select([edit], { kind: "written", paths: ["README.md"], earlierTurn: true });
    expect(past.text).toContain("an earlier turn of this session wrote (README.md). Follow them");
    expect(past.text).not.toContain("Check those files");
    const blind = select([edit], { kind: "written", paths: [], unseen: true });
    expect(blind.text).toContain("Lervo could not see which files");
  });

  it("selects by trigger: session start takes every rule that applies to every action", () => {
    const required = rule("r1", "weight: required");
    const requiredScoped = rule("r2", "weight: required\nscope:\n  paths: [apps/**]");
    const normal = rule("n1", "");
    const commit = rule("c1", "scope:\n  actions: [commit]");
    const start = { kind: "session_start" } as const;
    expect(knowledgeScopeMatch(required, start, anyone)).toBe(0);
    expect(knowledgeScopeMatch(requiredScoped, start, anyone)).toBeNull();
    expect(knowledgeScopeMatch(normal, start, anyone)).toBe(0);
    const read = { kind: "read", paths: ["apps/x.ts"] } as const;
    expect(knowledgeScopeMatch(requiredScoped, read, anyone)).toBeGreaterThan(0);
    expect(knowledgeScopeMatch(commit, read, anyone)).toBeNull();
    expect(knowledgeScopeMatch(commit, { kind: "action", action: "commit" }, anyone)).toBe(1);
    expect(knowledgeScopeMatch(commit, { kind: "action", action: "push" }, anyone)).toBeNull();
    expect(knowledgeScopeMatch(normal, { kind: "action", action: "push" }, anyone)).toBe(0);
    const reviewer = rule("v1", "scope:\n  roles: [reviewer]");
    expect(knowledgeScopeMatch(reviewer, read, { role: "engineer", phase: null })).toBeNull();
    expect(knowledgeScopeMatch(reviewer, read, anyone)).toBe(0);
  });
});

describe("knowledge delivery selection", () => {
  it("starts a session with the version, every rule for every action, and counts the rest", () => {
    const rules = [
      rule("r1", "weight: required"),
      rule("n1", ""),
      rule("f1", "weight: reference"),
      rule("p1", "scope:\n  paths: [a/**]"),
    ];
    const start = select(
      rules,
      { kind: "session_start" },
      undefined,
      KNOWLEDGE_SESSION_START_CHARACTERS,
    );
    expect(start.decision).toBe("context");
    // ADR-0719: whatever its weight, in rule ID order, in full.
    expect(start.loadedRuleIds).toEqual([rules[2]!.ruleId, rules[1]!.ruleId, rules[0]!.ruleId]);
    expect(start.text.startsWith(HEADER)).toBe(true);
    expect(start.text).toContain("Body of n1");
    expect(start.text).toContain("Body of f1");
    expect(start.text).toContain("1 more owner rule reach you");
    expect(start.text).not.toContain("Body of p1");
  });

  it("never leaves out a rule for every action: what does not fit comes next, in full", () => {
    const rules = Array.from({ length: 12 }, (_, index) =>
      rule(`w${String(index).padStart(2, "0")}`, "", "z".repeat(400)),
    );
    const read = { kind: "read", paths: ["apps/a.ts"] } as const;
    const first = select(rules, read);
    expect(first.omittedRules).toEqual([]);
    expect(first.loadedRuleIds.length).toBeGreaterThan(0);
    expect(first.deferredRuleIds.length).toBe(12 - first.loadedRuleIds.length);
    expect(first.text).toContain(
      `${first.deferredRuleIds.length} more owner rules that apply to every action come in full`,
    );
    expect(first.text).not.toContain("not shown for space");
    // Each later call carries the next ones until the session holds every rule.
    let session = first.session;
    const delivered = new Set(first.loadedRuleIds);
    for (let call = 0; call < 12 && delivered.size < 12; call += 1) {
      const next = select(rules, read, session);
      expect(next.omittedRules).toEqual([]);
      for (const ruleId of next.loadedRuleIds) delivered.add(ruleId);
      session = next.session;
    }
    expect(delivered.size).toBe(12);
    expect(select(rules, read, session).decision).toBe("none");
    // One longer than the room still comes whole.
    const huge = rule("h1", "", "y".repeat(5000));
    const alone = select([huge], read);
    expect(alone.loadedRuleIds).toEqual([huge.ruleId]);
    expect(alone.text).toContain("y".repeat(5000));
  });

  it("defers a rule for every action that passes the text's own room, and records none of it (ADR-0919)", () => {
    const short = rule("s1", "");
    const long = rule("t1", "", "y".repeat(3300));
    const start = (textCharacterLimit: number, session = EMPTY_KNOWLEDGE_DELIVERY_SESSION) =>
      selectKnowledgeDelivery({
        header: HEADER,
        rules: [short, long],
        trigger: { kind: "session_start" },
        actor: anyone,
        session,
        characterLimit: KNOWLEDGE_SESSION_START_CHARACTERS,
        repositoryWideCharacterLimit: 9000,
        textCharacterLimit,
      });
    expect(start(9000).loadedRuleIds).toEqual([short.ruleId, long.ruleId]);
    const bounded = start(3000);
    expect(bounded.loadedRuleIds).toEqual([short.ruleId]);
    expect(bounded.deferredRuleIds).toEqual([long.ruleId]);
    expect(bounded.omittedRules).toEqual([]);
    expect(bounded.session.delivered[long.ruleId]).toBeUndefined();
    expect(bounded.ruleForms).toContainEqual({ ruleId: long.ruleId, form: "counted" });
    expect(bounded.text.length).toBeLessThanOrEqual(3000);
    expect(bounded.text).toContain("1 more owner rule");
    // The next answer has only the deferred rule left, and brings it whole.
    expect(select([short, long], { kind: "prompt" }, bounded.session).loadedRuleIds).toEqual([
      long.ruleId,
    ]);
    // With no room for even the first, none is loaded rather than one the answer would drop.
    const none = start(300, start(3000).session);
    expect(none.loadedRuleIds).toEqual([]);
    expect(none.deferredRuleIds).toEqual([long.ruleId]);
  });

  it("delivers once per session, and again only when the text changed", () => {
    const first = rule("p1", "scope:\n  paths: [apps/**]");
    const read = { kind: "read", paths: ["apps/a.ts"] } as const;
    const once = select([first], read);
    expect(once.loadedRuleIds).toEqual([first.ruleId]);
    const again = select([first], read, once.session);
    expect(again).toMatchObject({ decision: "none", text: "", alreadyDelivered: 1 });
    const changed = rule("p1", "scope:\n  paths: [apps/**]", "New body.", "sha256:changed");
    const update = select([changed], read, once.session);
    expect(update.loadedRuleIds).toEqual([changed.ruleId]);
    expect(update.text).toContain("changed since this session last received it");
    expect(select([first], read, EMPTY_KNOWLEDGE_DELIVERY_SESSION).loadedRuleIds).toHaveLength(1);
  });

  it("delivers a rule again, with the note, once a later rule replaced part of it", () => {
    const first = rule("p1", "scope:\n  paths: [apps/**]");
    const read = { kind: "read", paths: ["apps/a.ts"] } as const;
    const once = select([first], read);
    const partly = {
      ...first,
      replacedParts: [{ by: "rule_later", sentences: ["Body of p1."], checkRef: "sha256:c" }],
    };
    const update = select([partly], read, once.session);
    expect(update.loadedRuleIds).toEqual([first.ruleId]);
    expect(update.text).toContain("rule_later");
    expect(select([partly], read, update.session)).toMatchObject({ text: "", alreadyDelivered: 1 });
  });

  it("holds a rule for every action, and one a read named, by the parts it was given with", () => {
    const replacedParts = [{ by: "rule_later", sentences: ["Body."], checkRef: "sha256:c" }];
    const start = { kind: "session_start" } as const;
    const everywhere = { ...rule("p1", ""), replacedParts };
    const told = select([everywhere], start);
    expect(told.loadedRuleIds).toEqual([everywhere.ruleId]);
    expect(select([everywhere], start, told.session)).toMatchObject({ alreadyDelivered: 1 });

    const read = { kind: "read", paths: ["apps/a.ts"] } as const;
    const scope = "scope:\n  paths: [apps/**]";
    const long = { ...rule("p2", scope, "x".repeat(1600)), replacedParts };
    const named = select([long], read, EMPTY_KNOWLEDGE_DELIVERY_SESSION, 1500);
    expect(named.ruleForms).toEqual([{ ruleId: long.ruleId, form: "id" }]);
    expect(select([long], read, named.session, 1500)).toMatchObject({ alreadyDelivered: 1 });
  });

  it("names a rule for every action that no hook answer holds whole, once, never sent cut off", () => {
    // Bora's review of #1145: a rule past one part of a 9,000-character answer would reach the
    // model only as a preview, so it is named by ID and not counted as loaded.
    const long = rule("l1", "", "q".repeat(12_000));
    const short = rule("s1", "");
    const read = { kind: "read", paths: ["apps/a.ts"] } as const;
    const delivery = selectKnowledgeDelivery({
      header: HEADER,
      rules: [long, short],
      trigger: read,
      actor: anyone,
      session: EMPTY_KNOWLEDGE_DELIVERY_SESSION,
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      repositoryWideCharacterLimit: 4000,
      answerCharacterLimit: 9000,
    });
    expect(delivery.loadedRuleIds).toEqual([short.ruleId]);
    expect(delivery.omittedRules).toEqual([{ itemId: long.ruleId, reason: "character_limit" }]);
    expect(delivery.text).toContain(`too long for one hook answer`);
    expect(delivery.text).toContain(long.ruleId);
    expect(delivery.text.length).toBeLessThanOrEqual(9000);
    const again = selectKnowledgeDelivery({
      header: HEADER,
      rules: [long, short],
      trigger: read,
      actor: anyone,
      session: delivery.session,
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      answerCharacterLimit: 9000,
    });
    expect(again).toMatchObject({ decision: "none", alreadyDelivered: 2 });
  });

  it("orders by weight, then narrowness, and names what does not fit within the budget", () => {
    const long = "x".repeat(450);
    const broad = rule("b1", "scope:\n  paths: [apps/**]", long);
    const narrow = rule("n1", "scope:\n  paths: [apps/cli/src/*.ts]", long);
    const required = rule("q1", "weight: required\nscope:\n  paths: [apps/**]", long);
    const huge = rule("h1", "scope:\n  paths: [apps/**]", "y".repeat(5000));
    const delivery = select([broad, narrow, huge, required], {
      kind: "read",
      paths: ["apps/cli/src/a.ts"],
    });
    expect(delivery.loadedRuleIds).toEqual([required.ruleId, narrow.ruleId]);
    expect(delivery.omittedRules).toEqual([
      { itemId: broad.ruleId, reason: "character_limit" },
      { itemId: huge.ruleId, reason: "character_limit" },
    ]);
    expect(delivery.text).toContain(broad.ruleId);
    expect(delivery.text.length).toBeLessThanOrEqual(KNOWLEDGE_ACTION_CHARACTERS);
    // A rule left out beside others comes with a later call; one too long for any is named once.
    const next = select(
      [broad, narrow, huge, required],
      { kind: "read", paths: ["apps/b.ts"] },
      delivery.session,
    );
    expect(next.loadedRuleIds).toEqual([broad.ruleId]);
    expect(next.omittedRules).toEqual([]);
    expect(next.text).not.toContain(huge.ruleId);
    // A changed text is named again.
    const longer = { ...huge, contentHash: "sha256:h2" };
    expect(
      select([longer], { kind: "read", paths: ["apps/b.ts"] }, next.session).omittedRules,
    ).toEqual([{ itemId: huge.ruleId, reason: "character_limit" }]);
  });

  it("shows dormant and reference rules by a title line only", () => {
    const dormant = rule(
      "d1",
      "state: dormant\ndormantBecause: imported\nscope:\n  paths: [apps/**]",
    );
    const reference = rule("f1", "weight: reference\nscope:\n  paths: [apps/**]");
    const retired = rule("t1", "state: retired");
    const everywhere = rule("e1", "weight: reference");
    const delivery = select([dormant, reference, retired, everywhere], {
      kind: "read",
      paths: ["apps/a.ts"],
    });
    // A reference rule that applies to every action is delivered in full (ADR-0719).
    expect(delivery.loadedRuleIds).toEqual([everywhere.ruleId]);
    expect(delivery.titleRuleIds.sort()).toEqual([dormant.ruleId, reference.ruleId].sort());
    expect(delivery.text).toContain("Rule d1 (dormant, imported)");
    expect(delivery.text).not.toContain("Body of d1");
    expect(delivery.text).not.toContain("Rule t1");
    // A read never denies.
    expect(delivery.decision).toBe("context");
  });

  it("denies a write once per scope, and an action while it selects unseen required or normal rules", () => {
    const commit = rule("c1", "scope:\n  actions: [commit]");
    const action = { kind: "action", action: "commit" } as const;
    const denied = select([commit], action);
    expect(denied.decision).toBe("deny");
    expect(denied.text).toContain("Body of c1");
    const after = select([commit], action, denied.session);
    expect(after.decision).toBe("none");
    // A changed rule is delivered whole, and the action waits for it again (ADR-0729).
    const changed = rule("c1", "scope:\n  actions: [commit]", "Changed.", "sha256:c2");
    expect(select([changed], action, denied.session)).toMatchObject({
      decision: "deny",
      text: expect.stringContaining("Changed."),
    });
    // Only reference rules never deny.
    expect(
      select([rule("f1", "weight: reference\nscope:\n  actions: [commit]")], action).decision,
    ).toBe("context");
    // A write of a new file under a path rule is denied once for that pattern.
    const path = rule("p1", "scope:\n  paths: [docs/**]");
    const write = select([path], { kind: "write", paths: ["docs/new.md"] });
    expect(write.decision).toBe("deny");
    expect(write.session.deniedScopes).toEqual(["path:docs/**"]);
    // An action's rule longer than its budget still comes whole, never named (ADR-0729).
    const huge = rule("h1", "scope:\n  actions: [push]", "z".repeat(5000));
    const push = select([huge], { kind: "action", action: "push" });
    expect(push).toMatchObject({ decision: "deny", loadedRuleIds: [huge.ruleId] });
    expect(push.text).toContain("z".repeat(5000));
    expect(select([huge], { kind: "action", action: "push" }, push.session).decision).toBe("none");
  });

  it("denies an action again with the next rules while any it selects is undelivered (ADR-0729)", () => {
    // Three rules narrowed to `review`, together over the action's 1,500 characters.
    const reviews = ["r1", "r2", "r3"].map((id) =>
      rule(id, "scope:\n  actions: [review]", `${id} `.repeat(150)),
    );
    const review = { kind: "action", action: "review" } as const;
    const seen = new Set<string>();
    const answer = (session = EMPTY_KNOWLEDGE_DELIVERY_SESSION) => {
      const delivery = select(reviews, review, session);
      // No rule is ever named in place of its text.
      expect(delivery.text).not.toContain("lervo knowledge rules show");
      for (const ruleId of delivery.loadedRuleIds) {
        expect(delivery.text).toContain(`Owner rule ${ruleId}:`);
        seen.add(ruleId);
      }
      return delivery;
    };
    const first = answer();
    expect(first).toMatchObject({
      decision: "deny",
      loadedRuleIds: reviews.slice(0, 2).map((r) => r.ruleId),
    });
    expect(first.text).toContain(
      "1 more owner rule this call selects comes in full when you repeat it",
    );
    expect(first.deferredRuleIds).toEqual([reviews[2]!.ruleId]);
    const second = answer(first.session);
    expect(second).toMatchObject({ decision: "deny", loadedRuleIds: [reviews[2]!.ruleId] });
    const third = answer(second.session);
    expect(third.decision).toBe("none");
    expect([...seen].sort()).toEqual(reviews.map((r) => r.ruleId).sort());
  });

  it("holds a write to a path until every rule its scope selects arrived whole (ADR-0729)", () => {
    // Five ADE rules of about 720 characters each, about 3,600 in all: a write without a read
    // first is denied until all five came in full, and none is ever named in place of its text.
    const ade = ["a1", "a2", "a3", "a4", "a5"].map((id) =>
      rule(id, "scope:\n  paths: [apps/ade/**]", `${id} `.repeat(230)),
    );
    const write = { kind: "write", paths: ["apps/ade/src/app.tsx"] } as const;
    let session = EMPTY_KNOWLEDGE_DELIVERY_SESSION;
    const loaded: string[] = [];
    let denials = 0;
    for (;;) {
      const delivery = select(ade, write, session);
      expect(delivery.text).not.toContain("lervo knowledge rules show");
      for (const ruleId of delivery.loadedRuleIds)
        expect(delivery.text).toContain(`Owner rule ${ruleId}:`);
      loaded.push(...delivery.loadedRuleIds);
      session = delivery.session;
      if (delivery.decision !== "deny") break;
      denials += 1;
      expect(denials).toBeLessThan(6);
    }
    expect(denials).toBeGreaterThan(1);
    expect(loaded.sort()).toEqual(ade.map((r) => r.ruleId).sort());

    // A read names what does not fit, and a rule too long for its budget; the write brings each
    // of them whole all the same.
    const huge = rule("h2", "scope:\n  paths: [apps/ade/**]", "z".repeat(3000));
    const read = select([huge, ...ade], { kind: "read", paths: ["apps/ade/src/app.tsx"] });
    expect(read.decision).toBe("context");
    expect(read.text).toContain(huge.ruleId);
    expect(read.text).not.toContain("z".repeat(3000));
    let after = read.session;
    const brought: string[] = [...read.loadedRuleIds];
    for (let call = 0; call < 8; call += 1) {
      const next = select([huge, ...ade], write, after);
      brought.push(...next.loadedRuleIds);
      after = next.session;
      if (next.decision !== "deny") break;
    }
    expect(brought).toContain(huge.ruleId);
    expect(select([huge, ...ade], write, after).decision).toBe("none");
  });

  it("sends a narrower rule judged in words in full at the start, and holds an act for it until then (ADR-1050)", () => {
    const words = judgedInWords(rule("w1", "scope:\n  actions: [review]"));
    const acts = rule("a1", "scope:\n  actions: [review]");
    const start = select([words, acts], { kind: "session_start" });
    expect(start.loadedRuleIds).toEqual([words.ruleId]);
    expect(start.text).toContain("Body of w1");
    // Its scope still holds the act it names while the session lacks it, and no longer after that.
    const review = { kind: "action", action: "review" } as const;
    expect(select([words], review)).toMatchObject({
      decision: "deny",
      loadedRuleIds: [words.ruleId],
    });
    expect(select([words], review, start.session).decision).toBe("none");
    // An act outside its scope waits for it as for any rule for every action: once.
    const commit = { kind: "action", action: "commit" } as const;
    expect(select([words], commit)).toMatchObject({
      decision: "deny",
      loadedRuleIds: [words.ruleId],
    });
    // Once both acts waited, a changed text still holds the act its scope names, and only that one.
    const waited = {
      delivered: { [words.ruleId]: "sha256:earlier" },
      deniedScopes: ["action:commit", "action:review"],
    };
    expect(select([words], review, waited).decision).toBe("deny");
    expect(select([words], commit, waited)).toMatchObject({
      decision: "context",
      loadedRuleIds: [words.ruleId],
    });
  });

  it("sends a rule judged in words whole at a read, and never holds an act for a dormant or reference one (ADR-1050)", () => {
    const long = judgedInWords(rule("w1", "scope:\n  paths: [apps/**]", "Long. ".repeat(400)));
    const read = select([long], { kind: "read", paths: ["apps/a.ts"] });
    expect(read).toMatchObject({ decision: "context", loadedRuleIds: [long.ruleId] });
    expect(read.omittedRules).toEqual([]);
    const waited = { delivered: {}, deniedScopes: ["action:review"] };
    for (const fields of ["state: dormant\ndormantBecause: unused", "weight: reference"]) {
      const quiet = judgedInWords(rule("w2", `${fields}\nscope:\n  actions: [review]`));
      expect(select([quiet], { kind: "action", action: "review" }, waited)).toMatchObject({
        decision: "context",
        loadedRuleIds: [quiet.ruleId],
        titleRuleIds: [],
      });
    }
  });

  it("fills a denied write's answer with the rules it selects, so one denial carries them (ADR-0823)", () => {
    const ade = ["a1", "a2", "a3", "a4", "a5"].map((id) =>
      rule(id, "scope:\n  paths: [apps/ade/**]", `${id} `.repeat(230)),
    );
    const write = { kind: "write", paths: ["apps/ade/src/app.tsx"] } as const;
    const whole = (
      rules: readonly KnowledgeRuleProfile[],
      trigger: KnowledgeDeliveryTrigger,
      wholeCharacterLimit: number,
      session = EMPTY_KNOWLEDGE_DELIVERY_SESSION,
    ) =>
      selectKnowledgeDelivery({
        header: HEADER,
        rules,
        trigger,
        actor: anyone,
        session,
        characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
        repositoryWideCharacterLimit: 4000,
        wholeCharacterLimit,
      });
    const first = whole(ade, write, 8600);
    expect(first.decision).toBe("deny");
    expect(first.loadedRuleIds.sort()).toEqual(ade.map((r) => r.ruleId).sort());
    expect(first.text).not.toContain("when you repeat it");
    expect(first.text.length).toBeLessThanOrEqual(8600);
    expect(whole(ade, write, 8600, first.session).decision).toBe("none");

    // The rules for every action the session has not received come out of the room first.
    const wide = ["w1", "w2", "w3"].map((id) => rule(id, "", "z".repeat(900)));
    const shared = whole([...wide, ...ade], write, 5000);
    expect(shared.decision).toBe("deny");
    expect(shared.loadedRuleIds).toEqual(expect.arrayContaining(wide.map((r) => r.ruleId)));
    expect(shared.text.length).toBeLessThanOrEqual(5000);
    expect(shared.text).toContain("more owner rules this call selects come in full");

    // Never less than the action's own budget, and a read keeps it.
    const narrow = whole(ade, write, 1000);
    expect(narrow.loadedRuleIds).toEqual(select(ade, write).loadedRuleIds);
    const read = whole(ade, { kind: "read", paths: ["apps/ade/src/app.tsx"] }, 8600);
    expect(read.loadedRuleIds).toEqual(
      select(ade, { kind: "read", paths: ["apps/ade/src/app.tsx"] }).loadedRuleIds,
    );
  });
});

describe("the form each rule of an answer arrived in (ADR-0853)", () => {
  const long = (id: string) =>
    rule(id, "scope:\n  paths: [apps/**]", `${"Long words. ".repeat(80)}End of ${id}.`);
  const rules = [long("a1"), long("b1"), long("c1")];
  const forms = (trigger: KnowledgeDeliveryTrigger) =>
    select(rules, trigger, EMPTY_KNOWLEDGE_DELIVERY_SESSION, 1500).ruleForms.map(
      ({ form }) => form,
    );

  it("is id for a rule a read names for space, and counted for one a write only counts", () => {
    expect(forms({ kind: "read", paths: ["apps/a.ts"] })).toEqual(["full", "id", "id"]);
    expect(forms({ kind: "write", paths: ["apps/a.ts"] })).toEqual(["full", "counted", "counted"]);
  });
});

describe("the marks a long context keeps", () => {
  const paths = rule("a", "scope:\n  paths:\n    - apps/**");
  const read: KnowledgeDeliveryTrigger = { kind: "read", paths: ["apps/a.ts"] };
  const after = (others: number) => {
    const first = select([paths], read).session;
    const marks = Object.fromEntries(
      Array.from({ length: others }, (_, index) => [`memory_${index}`, "sha256:m"]),
    );
    const later = rule("b", "scope:\n  paths:\n    - docs/**");
    return select(
      [later],
      { kind: "read", paths: ["docs/b.md"] },
      { ...first, delivered: { ...first.delivered, ...marks } },
    ).session;
  };

  it("does not give a rule again after the marks of a whole context at work", () => {
    expect(select([paths], read, after(MAXIMUM_DELIVERED / 2)).selectedRuleIds).toEqual([]);
  });

  it("drops the oldest marks of a state that never empties", () => {
    const session = after(MAXIMUM_DELIVERED * 2);
    expect(Object.keys(session.delivered)).toHaveLength(MAXIMUM_DELIVERED);
    expect(select([paths], read, session).selectedRuleIds).toEqual([paths.ruleId]);
  });
});

import { access, chmod, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import { KNOWLEDGE_HOOK_TOOLS } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { runKnowledgeAck, runKnowledgeRules } from "../src/knowledge-store-command.js";
import { terminalHookFailureReason } from "../src/terminal-hook-budget.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";
import { promptKnowledge } from "../src/terminal-session-knowledge.js";
import {
  afterFixtureCommit,
  commitFile,
  deliveries,
  io,
  pathRule,
  repository,
  required,
  sessionStart,
  sideCheckout,
  tool,
} from "./knowledge-delivery-fixture.js";

describe("knowledge delivery through terminal hooks (ADR-0687)", () => {
  it("declares the same pre-tool tools in the installer and the adapter", () => {
    expect(KNOWLEDGE_HOOK_TOOLS.claude).toBe(claudeKnowledge.knowledgeTools);
  });

  it("starts with the required rules only, then delivers by scope once per session", async () => {
    const root = await repository();
    const start = await sessionStart(root, "startup");
    const base = start.hookSpecificOutput!.additionalContext!;
    expect(base).toMatch(/Lervo knowledge v0 \(sha256:[a-f0-9]{64}\)/u);
    expect(base).toContain("Respond in Korean.");
    expect(base).not.toContain("Split CLI modules");
    expect(base).toContain("2 more owner rules reach you");

    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    expect(read.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") })).toEqual({});

    const commit = await tool(root, "Bash", { command: "git commit -m 'feat: x'" });
    expect(commit.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(commit.hookSpecificOutput?.permissionDecisionReason).toContain(
      "Use Conventional Commits.",
    );
    // ADR-0716: without Lervo's pre-commit hook the pre-tool hook is the commit point; this
    // repository stores no relation web, so it says the commit was not checked, never that it passed.
    expect(await tool(root, "Bash", { command: "git commit -m 'feat: x'" })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext:
          "Lervo could not check documents for this commit (relation_web_missing); the turn end, else the resident, checks it.",
      },
    });

    const recorded = await deliveries(root);
    expect(recorded.map((delivery) => [delivery.trigger, delivery.decision])).toEqual([
      ["session_start", "context"],
      ["tool_call", "context"],
      ["tool_call", "deny"],
    ]);
    expect(recorded[1]).toMatchObject({ agentId: null, loadedRuleIds: [pathRule] });
    expect(JSON.stringify(recorded)).not.toContain("Split CLI modules");
  });

  it("measures the used share only where the session acknowledged", async () => {
    const root = await repository();
    await sessionStart(root, "startup");
    await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    const usage = async (json: boolean) => {
      const output = io(root);
      expect(await runKnowledgeRules(["usage", ...(json ? ["--json"] : [])], output.value)).toBe(0);
      return output.stdout.join("");
    };
    // No acknowledgement yet: the loads are counted apart and every share is unknown.
    const before = JSON.parse(await usage(true));
    expect(before.repository).toEqual({
      loaded: 0,
      used: 0,
      usedShare: null,
      loadedUnacknowledged: 2,
    });
    expect(before.byRule[pathRule]).toMatchObject({ usedShare: null, loadedUnacknowledged: 1 });
    expect(await usage(false)).toContain("unknown; 2 more in sessions with no acknowledgement");

    const agent = `agt_${"c".repeat(24)}`;
    const ack = io(root);
    expect(
      await runKnowledgeAck(
        ["--version", "0", "--applied", pathRule, "--session", "session-1", "--agent", agent],
        ack.value,
        {},
      ),
      ack.stderr.join(""),
    ).toBe(0);
    const use = JSON.parse(await usage(true));
    expect(use.repository).toEqual({ loaded: 2, used: 1, usedShare: 0.5, loadedUnacknowledged: 0 });
    expect(use.byAdapter).toEqual({
      claude: { loaded: 2, used: 1, usedShare: 0.5, loadedUnacknowledged: 0 },
    });
    expect(use.byRule[pathRule]).toMatchObject({ loaded: 1, used: 1, usedShare: 1 });
    expect(use.byRule[required]).toMatchObject({ loaded: 1, used: 0, usedShare: 0 });
    expect(await usage(false)).toContain("1/2 rule loads (50%)");
  });

  it("matches a path the provider names through a link to the checkout", async () => {
    const root = await repository();
    // Claude Code names `/private/tmp/…` for a checkout under `/tmp`; a link stands in for that.
    const link = `${root}-link`;
    await symlink(root, link);
    try {
      const read = await tool(root, "Read", { file_path: resolve(link, "apps/a.ts") });
      expect(read.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    } finally {
      await rm(link, { force: true });
    }
  });

  it("keeps a link inside the checkout in its place, wherever it points", async () => {
    const root = await repository();
    const elsewhere = await mkdtemp(resolve(tmpdir(), "lervo-delivery-elsewhere-"));
    await writeFile(resolve(elsewhere, "b.ts"), "export {};\n");
    await symlink(elsewhere, resolve(root, "apps/shared"));
    try {
      const read = await tool(root, "Read", { file_path: resolve(root, "apps/shared/b.ts") });
      expect(read.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("delivers again after a compaction, but not after a resume", async () => {
    const root = await repository();
    await sessionStart(root, "startup");
    const read = () => tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect((await read()).hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    await sessionStart(root, "resume");
    expect(await read()).toEqual({});
    await sessionStart(root, "compact");
    expect((await read()).hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
  });

  it("brings the rules of what a turn wrote back at the first call after a compaction (ADR-0908)", async () => {
    const root = await repository(23);
    await sessionStart(root, "startup");
    const look = () => tool(root, "Bash", { command: "ls" });
    await sessionStart(root, "compact");
    // A turn that wrote nothing gets none before a read that only looks.
    expect(JSON.stringify(await look())).not.toContain("Split CLI modules");
    const edit = () => tool(root, "Edit", { file_path: resolve(root, "apps/a.ts") });
    expect((await edit()).hookSpecificOutput?.permissionDecision).toBe("deny");
    expect((await edit()).hookSpecificOutput?.permissionDecision).toBeUndefined();
    await sessionStart(root, "compact");
    const back = await look();
    expect(back.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    expect(back.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(JSON.stringify(await look())).not.toContain("Split CLI modules");
  });

  it("keeps a compaction's reset when the store cannot open, and says the start could not deliver (pli_9928a4a4)", async () => {
    const root = await repository();
    await sessionStart(root, "startup");
    const read = () => tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect((await read()).hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    const putBack = await breakStore(root);
    let start: string | undefined;
    try {
      start = (await sessionStart(root, "compact")).hookSpecificOutput?.additionalContext;
    } finally {
      await putBack();
    }
    expect(start).toMatch(
      /Lervo could not deliver knowledge at this start \([a-z_]+\)\. Read the owner rules now with `lervo knowledge rules` and `lervo knowledge rules show <rule-id>`\./u,
    );
    expect((await read()).hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
  });

  it("throws the store's failure first and the failed reset beside it, and names the first at the start (pli_21035689)", async () => {
    const root = await repository();
    await sessionStart(root, "startup");
    expect(
      (await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") })).hookSpecificOutput
        ?.additionalContext,
    ).toContain("Split CLI modules");
    const state = (await knowledgeDeliveryStateDirectory(root, false))!;
    const putBack = await breakStore(root);
    // The session's file still reads, but no new one can be put in its place.
    await chmod(state, 0o500);
    let failure: unknown;
    let start: string | undefined;
    try {
      failure = await deliverTerminalKnowledge({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-1",
        calls: [],
        characterLimit: 1500,
        occasion: "compact",
        agentId: null,
        deadlineMs: Number.POSITIVE_INFINITY,
        now: new Date(),
        session: (current) => ({ ...current, delivered: {} }),
      }).then(
        () => null,
        (error: unknown) => error,
      );
      start = (await sessionStart(root, "compact")).hookSpecificOutput?.additionalContext;
    } finally {
      await chmod(state, 0o700);
      await putBack();
    }
    expect(failure).toBeInstanceOf(AggregateError);
    const [delivery, reset, ...rest] = (failure as AggregateError).errors as unknown[];
    expect(rest).toEqual([]);
    expect((reset as NodeJS.ErrnoException).code).toBe("EACCES");
    expect((delivery as NodeJS.ErrnoException).code).not.toBe("EACCES");
    expect(start).toContain(
      `Lervo could not deliver knowledge at this start (${terminalHookFailureReason(delivery)}).`,
    );
  });

  it("carries every rule a denied write selects in one denial, so the next write runs (ADR-0823)", async () => {
    const root = await repository();
    // Four more path rules, 2,900 characters with the fixture's: two denials under ADR-0729 alone.
    const bodies = ["a", "b", "c", "d"].map((id) => `${id}${" Keep this rule whole.".repeat(32)}`);
    for (const [index, body] of bodies.entries()) {
      const ruleId = `rule_${String(index + 5).repeat(24)}`;
      await writeFile(
        resolve(root, `docs/instructions/generated/${ruleId}.md`),
        `---\nlervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n    scope:\n      paths: [apps/**]\n---\n\n# Path rule ${index}\n\n${body}\n`,
      );
    }
    const edit = () =>
      tool(root, "Edit", {
        file_path: resolve(root, "apps/a.ts"),
        old_string: "x",
        new_string: "y",
      });
    const denied = (await edit()).hookSpecificOutput;
    expect(denied?.permissionDecision).toBe("deny");
    for (const body of [...bodies, "Split CLI modules by responsibility."])
      expect(denied?.permissionDecisionReason).toContain(body);
    expect(denied?.permissionDecisionReason).not.toContain("when you repeat it");
    expect((await edit()).hookSpecificOutput?.permissionDecision).not.toBe("deny");
  });

  it("runs a command that may write at once, and holds the commit of what it wrote until the rules for editing arrive (ADR-0886)", async () => {
    const root = await repository();
    const editRule = `rule_${"9".repeat(24)}`;
    await writeFile(
      resolve(root, `docs/instructions/generated/${editRule}.md`),
      `---\nlervo:\n  durableInstruction:\n    ruleId: ${editRule}\n    scope:\n      actions: [edit]\n---\n\n# Edit rule\n\nRun the touched tests.\n`,
    );
    const ran = (await tool(root, "Bash", { command: "python3 build.py" })).hookSpecificOutput;
    expect(ran?.permissionDecision).not.toBe("deny");
    expect(ran?.additionalContext ?? "").not.toContain("Run the touched tests.");
    await writeFile(resolve(root, "apps/a.ts"), "export const a = 1;\n");

    const reasons: string[] = [];
    let answer = (await tool(root, "Bash", { command: "git commit -am 'feat: x'" }))
      .hookSpecificOutput;
    while (answer?.permissionDecision === "deny" && reasons.length < 5) {
      reasons.push(answer.permissionDecisionReason ?? "");
      answer = (await tool(root, "Bash", { command: "git commit -am 'feat: x'" }))
        .hookSpecificOutput;
    }
    expect(answer?.permissionDecision).not.toBe("deny");
    expect(reasons.join("\n")).toContain("Run the touched tests.");
    // The changed file's path rule arrives before the commit too.
    expect(reasons.join("\n")).toContain("Split CLI modules by responsibility.");
  });

  it("holds a program that may commit until the rules for what earlier commands wrote arrive, and holds no read (ADR-1067)", async () => {
    const root = await repository(23);
    await sessionStart(root, "startup");
    const run = async (command: string) =>
      (await tool(root, "Bash", { command })).hookSpecificOutput;
    expect((await run("python3 build.py"))?.permissionDecision).not.toBe("deny");
    await writeFile(resolve(root, "apps/a.ts"), "export const a = 1;\n");

    const held = await run("sh land.sh");
    expect(held?.permissionDecision).toBe("deny");
    expect(held?.permissionDecisionReason).toContain("This call did not run");
    expect(held?.permissionDecisionReason).toContain("Split CLI modules by responsibility.");
    expect((await run("sh land.sh"))?.permissionDecision).not.toBe("deny");

    // The context is emptied: a read brings the rule back as context and runs.
    await sessionStart(root, "compact");
    const read = await run("ls");
    expect(read?.permissionDecision).not.toBe("deny");
    expect(read?.additionalContext).toContain("Split CLI modules by responsibility.");
    expect((await run("sh land.sh"))?.permissionDecision).not.toBe("deny");
  });

  it("brings the rules for a file one command wrote and committed with the next call (Nari, pli_962feadd)", async () => {
    const root = await repository(23);
    await sessionStart(root, "startup");
    await afterFixtureCommit();
    const command =
      "python3 -c \"open('apps/n.ts','w').write('x')\" && git add -A && git commit -qm x";
    const both = async () => (await tool(root, "Bash", { command })).hookSpecificOutput;
    expect((await both())?.permissionDecisionReason).toContain("Use Conventional Commits.");
    expect((await both())?.permissionDecision).not.toBe("deny");
    await commitFile(root, "apps/n.ts", "x");

    const next = (await tool(root, "Bash", { command: "ls" })).hookSpecificOutput;
    expect(next?.permissionDecision).not.toBe("deny");
    expect(next?.additionalContext).toContain("apps/n.ts");
    expect(next?.additionalContext).toContain("Split CLI modules by responsibility.");
  });

  it("holds a commit in another checkout of the project for that checkout's files (ADR-0936)", async () => {
    const root = await repository(23);
    const side = await sideCheckout(root);
    await sessionStart(root, "startup");
    const run = async (command: string) =>
      (await tool(root, "Bash", { command })).hookSpecificOutput;
    // The commit's own rule first, with nothing changed there yet.
    for (const _ of [1, 2]) await run(`git -C ${side} commit -m 'feat: x'`);
    await writeFile(resolve(side, "apps/s.ts"), "export const s = 1;\n");
    const held = await run(`cd ${side} && git commit -m 'feat: x'`);
    expect(held?.permissionDecision).toBe("deny");
    expect(held?.permissionDecisionReason).toContain("Split CLI modules by responsibility.");
    expect((await run(`cd ${side} && git commit -m 'feat: x'`))?.permissionDecision).not.toBe(
      "deny",
    );
  });

  it("brings the rules for a commit elsewhere beside one in a directory that is gone (Orin, pli_142bc23e)", async () => {
    const root = await repository(23);
    const side = await sideCheckout(root);
    await sessionStart(root, "startup");
    const run = async (command: string) =>
      (await tool(root, "Bash", { command })).hookSpecificOutput;
    // The commit's own rule first.
    for (const _ of [1, 2]) await run(`git -C ${side} commit -m 'feat: x'`);
    await afterFixtureCommit();
    // One command commits in both, so the next call looks in both.
    const both = `cd ${side} && node gen.js && git commit -am 'feat: x' && git -C ${side}-gone commit -m 'feat: x'`;
    expect((await run(both))?.permissionDecision).not.toBe("deny");
    await commitFile(side, "apps/s.ts", "export const s = 1;\n");
    const next = await run("ls");
    expect(next?.permissionDecision).not.toBe("deny");
    expect(next?.additionalContext).toContain("Split CLI modules by responsibility.");
  });

  it("holds nothing for output kept outside the checkout, and still holds a write inside it (ADR-0886)", async () => {
    const root = await repository();
    const outside = (await tool(root, "Bash", { command: "cat README.md > /tmp/lervo-out.txt" }))
      .hookSpecificOutput;
    expect(outside?.permissionDecision).not.toBe("deny");
    const inside = (await tool(root, "Bash", { command: "cat README.md > apps/b.ts" }))
      .hookSpecificOutput;
    expect(inside?.permissionDecision).toBe("deny");
    expect(inside?.permissionDecisionReason).toContain("Split CLI modules by responsibility.");
  });

  it("leaves a later call's rules to the repeat once a call of the command is denied (ADR-0823)", async () => {
    const root = await repository();
    const command = () =>
      tool(root, "Bash", { command: "echo x > apps/b.ts && git commit -m 'feat: x'" });
    const first = (await command()).hookSpecificOutput;
    expect(first?.permissionDecision).toBe("deny");
    // The commit is the command's first call here; the write's rules wait for the repeat.
    expect(first?.permissionDecisionReason).toContain("Use Conventional Commits.");
    expect(first?.permissionDecisionReason).not.toContain("Split CLI modules by responsibility.");
    const second = (await command()).hookSpecificOutput;
    expect(second?.permissionDecision).toBe("deny");
    expect(second?.permissionDecisionReason).toContain("Split CLI modules by responsibility.");
    expect((await command()).hookSpecificOutput?.permissionDecision).not.toBe("deny");
  });

  it("carries rules with a prompt only while the session's pre-tool hook was never seen", async () => {
    const root = await repository();
    const prompt = () =>
      promptKnowledge({
        characterLimit: async () => null,
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-1",
        agentId: null,
        deadline: performance.now() + 10_000,
        now: new Date(),
      });
    const first = await prompt();
    expect(first).toContain("Respond in Korean.");
    expect(await prompt()).toBeNull();
    await tool(root, "Grep", { pattern: "x", path: resolve(root, "apps") });
    await sessionStart(root, "compact");
    expect(await prompt()).toBeNull();
  });
});

/** Puts a file that is no database in place of the store's, so the store cannot open; returns its undo. */
async function breakStore(root: string): Promise<() => Promise<void>> {
  const database = join(await knowledgeStoreDirectoryOf(root), "events.sqlite");
  const files = ["", "-wal", "-shm"].map((suffix) => `${database}${suffix}`);
  const present: string[] = [];
  for (const file of files)
    if (
      await access(file).then(
        () => true,
        () => false,
      )
    )
      present.push(file);
  for (const file of present) await rename(file, `${file}.kept`);
  await writeFile(database, "not a database, so the store cannot open\n".repeat(200));
  return async () => {
    for (const file of files) await rm(file, { force: true });
    for (const file of present) await rename(`${file}.kept`, file);
  };
}

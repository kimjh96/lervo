import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { KNOWLEDGE_HOOK_TOOLS } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { runKnowledgeAck, runKnowledgeRules } from "../src/knowledge-store-command.js";
import { promptKnowledge } from "../src/terminal-knowledge-hooks.js";
import {
  deliveries,
  hook,
  io,
  pathRule,
  repository,
  required,
  sessionStart,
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
    expect(await tool(root, "Bash", { command: "git commit -m 'feat: x'" })).toEqual({});

    const recorded = await deliveries(root);
    expect(recorded.map((delivery) => [delivery.trigger, delivery.decision])).toEqual([
      ["session_start", "context"],
      ["tool_call", "context"],
      ["tool_call", "deny"],
    ]);
    expect(recorded[1]).toMatchObject({ agentId: null, loadedRuleIds: [pathRule] });
    expect(JSON.stringify(recorded)).not.toContain("Split CLI modules");
  });

  it("counts the rules for every action as delivered when part handlers carry them (ADR-0719)", async () => {
    const root = await repository();
    const command =
      'node "$(git rev-parse --show-toplevel)/.lervo/generated/terminal-hooks/runtime-v2.mjs" --provider claude --contract 2';
    await mkdir(resolve(root, ".claude"), { recursive: true });
    await writeFile(
      resolve(root, ".claude/settings.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              matcher: "startup|clear|compact",
              hooks: [1, 2, 3, 4].map((part) => ({
                type: "command",
                command: `${command} --rule-part ${part}`,
              })),
            },
          ],
        },
      }),
    );
    const start = await sessionStart(root, "startup");
    // The base leaves the rule to its part handler, which carries it whole.
    expect(start.hookSpecificOutput!.additionalContext!).not.toContain("Respond in Korean.");
    const part = await hook(root, ["--rule-part", "1"], {
      hook_event_name: "SessionStart",
      source: "startup",
    });
    expect(part.hookSpecificOutput?.additionalContext).toContain("Respond in Korean.");
    expect(part.hookSpecificOutput?.additionalContext).toContain("(part 1 of 1)");
    // No later call sends it again, and the start recorded it as loaded.
    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
    expect(read.hookSpecificOutput?.additionalContext).not.toContain("Respond in Korean.");
    const recorded = await deliveries(root);
    expect(recorded[0]).toMatchObject({ trigger: "session_start", loadedRuleIds: [required] });
    // A resume runs no part handler, and keeps what the session holds.
    const resumed = await sessionStart(root, "resume");
    expect(resumed.hookSpecificOutput!.additionalContext!).not.toContain("Respond in Korean.");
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

  it("carries rules with a prompt only while the session's pre-tool hook was never seen", async () => {
    const root = await repository();
    const prompt = () =>
      promptKnowledge({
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

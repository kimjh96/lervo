// ADR-0704, rollout step 2: in a checkout that runs its repository's own hooks, an agent's `git
// push` that skips Git's hooks is refused by the provider pre-tool hook, for Claude and Codex, and
// recorded as `git_push_verify_skipped`.
import { execFile } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { gitPushVerifySkippedAttentionItems } from "../src/git-push-verify-skipped-attention.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import {
  GIT_PUSH_VERIFY_SKIPPED,
  MAXIMUM_ATTEMPTS,
  readGitPushVerifySkipped,
  recordGitPushVerifySkipped,
} from "../src/push-verify-skipped.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { repository, storeEvents } from "./knowledge-delivery-fixture.js";

const execute = promisify(execFile);
const agentId = `agt_${"d".repeat(24)}`;
const now = new Date("2026-12-04T09:00:00.000Z");

async function launched(sessionId: string, provider: "claude" | "codex"): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId,
    provider,
    projectId: "prj_knowledgedeliv1",
    branch: "lervo/push",
    conversationMode: "cli",
    argumentDigest: sha256("arguments"),
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: "2026-12-04T08:00:00.000Z",
    agentId,
  });
}

/** A fixture repository whose checkout opted in to its own hooks, as lervo's owner's does. */
async function optedIn(): Promise<string> {
  const root = await repository();
  await execute("git", ["-C", root, "config", "lervo.repositoryHooks", "true"]);
  return root;
}

async function answer(
  root: string,
  provider: "claude" | "codex",
  command: string,
  sessionId = "session-1",
) {
  const output: string[] = [];
  await answerKnowledgeHook(
    {
      event: "PreToolUse",
      providerSessionId: sessionId,
      toolName: "Bash",
      toolInput: { command },
      toolUseId: "toolu_push",
      workingDirectory: root,
    },
    provider,
    { cwd: root, stdout: (line) => output.push(line) },
    now,
  );
  const text = output.join("");
  return text === ""
    ? null
    : (JSON.parse(text) as {
        hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
      });
}

describe("a push that skips Git's hooks (ADR-0704)", () => {
  it.each(["claude", "codex"] as const)(
    "is refused in a %s session and recorded with its agent",
    async (provider) => {
      const root = await optedIn();
      await launched("session-1", provider);
      const refused = await answer(root, provider, "git push --no-verify origin HEAD:feature");
      expect(refused?.hookSpecificOutput?.permissionDecision).toBe("deny");
      expect(refused?.hookSpecificOutput?.permissionDecisionReason).toContain(
        "Lervo recorded this attempt as `git_push_verify_skipped`.",
      );
      expect(await readGitPushVerifySkipped(root, now)).toEqual([
        {
          at: now.toISOString(),
          provider,
          sessionDigest: sha256("session-1"),
          agentId,
        },
      ]);
      // Refused before the knowledge gate: no push was checked or let run.
      expect(await storeEvents(root, "knowledge.action.checked")).toEqual([]);
      // The record holds no command text, remote, or ref.
      const bytes = await readFile(resolve(root, GIT_PUSH_VERIFY_SKIPPED), "utf8");
      expect(bytes).not.toMatch(/origin|feature|no-verify|session-1/u);
    },
  );

  it("refuses every way the shell asks Git to skip the hook, and nothing else", async () => {
    const root = await optedIn();
    const refused = [
      "git push --no-verify",
      "git push --no-veri origin HEAD:x",
      "git push --verify --no-verify origin HEAD:x",
      "git -c core.hooksPath=/dev/null push origin HEAD:x",
      "git -c CORE.HOOKSPATH=/dev/null push origin HEAD:x",
      "git --config-env=core.hooksPath=HP push origin HEAD:x",
      "git --config-env core.hooksPath=HP push origin HEAD:x",
      "pnpm test && git -C . push --no-verify origin HEAD:x",
    ];
    for (const command of refused)
      expect((await answer(root, "claude", command))?.hookSpecificOutput?.permissionDecision).toBe(
        "deny",
      );
    // Knowledge delivery may still deny one of these for its rules; none is refused as a skip.
    for (const command of [
      "git push origin HEAD:x",
      "git push --no-verify --verify origin HEAD:x",
      "git push origin -- --no-verify",
      "git commit --no-verify -m x",
      "git -c core.editor=vi push origin HEAD:x",
      "git -C core.hooksPath=x push origin HEAD:x",
    ])
      expect(
        (await answer(root, "claude", command))?.hookSpecificOutput?.permissionDecisionReason ?? "",
      ).not.toContain("git_push_verify_skipped");
    // The session no launch record names is recorded without an agent.
    expect((await readGitPushVerifySkipped(root, now)).map((entry) => entry.agentId)).toEqual(
      Array(refused.length).fill(null),
    );
  });

  it("runs as before in a checkout that did not opt in to its repository's hooks", async () => {
    for (const value of [null, "false"]) {
      const root = await repository();
      if (value !== null)
        await execute("git", ["-C", root, "config", "lervo.repositoryHooks", value]);
      await launched("session-1", "claude");
      const answered = await answer(root, "claude", "git push --no-verify origin HEAD:x");
      expect(answered?.hookSpecificOutput?.permissionDecisionReason ?? "").not.toContain(
        "git_push_verify_skipped",
      );
      expect(await readGitPushVerifySkipped(root, now)).toEqual([]);
      // The push goes through the knowledge gate like any other, and is recorded there.
      const checks = await storeEvents(root, "knowledge.action.checked");
      expect(checks.length).toBeGreaterThan(0);
      expect(checks.every((check) => check.action === "push")).toBe(true);
    }
  });

  it("is refused even when the record cannot be written, and says so", async () => {
    const root = await optedIn();
    // A directory where the record goes: the atomic rename onto it fails.
    await mkdir(resolve(root, GIT_PUSH_VERIFY_SKIPPED), { recursive: true });
    const refused = await answer(root, "claude", "git push --no-verify origin HEAD:x");
    expect(refused?.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(refused?.hookSpecificOutput?.permissionDecisionReason).toContain(
      "Lervo could not record this attempt",
    );
  });

  it("keeps the newest attempts of the last day, and shows them as one attention item", async () => {
    const root = await repository();
    const entry = (at: string, agent: string | null) => ({
      at,
      provider: "claude" as const,
      sessionDigest: sha256("s"),
      agentId: agent,
    });
    await recordGitPushVerifySkipped(root, entry("2026-12-03T08:00:00.000Z", agentId));
    for (let minute = 0; minute < MAXIMUM_ATTEMPTS + 2; minute += 1)
      await recordGitPushVerifySkipped(
        root,
        entry(
          `2026-12-04T08:${String(minute).padStart(2, "0")}:00.000Z`,
          minute % 2 === 0 ? agentId : null,
        ),
      );
    const attempts = await readGitPushVerifySkipped(root, now);
    expect(attempts).toHaveLength(MAXIMUM_ATTEMPTS);
    expect(attempts[0]!.at).toBe("2026-12-04T08:02:00.000Z");
    const [item] = gitPushVerifySkippedAttentionItems(attempts);
    expect(item).toMatchObject({
      kind: "git_push_verify_skipped",
      state: "observed",
      count: MAXIMUM_ATTEMPTS,
      firstAt: "2026-12-04T08:02:00.000Z",
      since: "2026-12-04T08:33:00.000Z",
      agentIds: [agentId],
      unattributed: MAXIMUM_ATTEMPTS / 2,
      requiresUserAction: false,
      blocking: false,
    });
    // A day after the last attempt, nothing shows.
    expect(await readGitPushVerifySkipped(root, new Date("2026-12-05T09:00:00.000Z"))).toEqual([]);
    expect(gitPushVerifySkippedAttentionItems([])).toEqual([]);
  });
});

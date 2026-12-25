import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import {
  readWrittenRecord,
  updateWrittenRecord,
  writtenBreakState,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { writtenTextAtStop } from "../src/written-text-stop.js";
import { writtenTextRules } from "../src/written-check-rules.js";
import { startWrittenCheck } from "../src/written-check.js";
import {
  settleWrittenBreaksAtStop,
  writtenSendBackWithinHook,
} from "../src/written-send-back-delivery.js";
import {
  migrateRulesToStore,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";
import { git, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-written-home-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const rule = (letter: string) => `rule_${letter.repeat(24)}`;
const [VALUES, WORDS, EVERYWHERE] = [rule("a"), rule("b"), rule("c")] as const;
const text = (title: string, paths?: string) =>
  `---\nlervo:\n  durableInstruction:\n    ruleId: x\n${paths === undefined ? "" : `    scope:\n      paths: [${paths}]\n`}---\n\n# ${title}\n\nDo not embed literals in logic.\n`;

/** A checkout with a rule for `src` left to a review, one judged in words, and one for every action. */
async function repository(): Promise<string> {
  const root = await storeCommandRepository(roots, text("Unused"));
  git(root, "config", "user.name", "T");
  git(root, "config", "user.email", "t@lervo.invalid");
  await migrateRulesToStore(
    root,
    new Map([
      [VALUES, text("Name values", "src/**")],
      [WORDS, text("Say values", "src/**")],
      [EVERYWHERE, text("Everywhere")],
    ]),
    home,
  );
  const evidence = sha256("the owner's turn");
  for (const [ruleId, ...points] of [
    [VALUES, "--point", "review"],
    [WORDS, "--point", "turn_words=the turn judge at Stop"],
    [EVERYWHERE, "--point", "review"],
  ] as const) {
    const io = storeCommandIo(root);
    const args = ["set", ruleId, ...points, "--evidence", evidence];
    const set = await runKnowledgeRuleEnforcement(args, io.value, async () => true);
    expect(set, io.stderr.join("")).toBe(0);
  }
  return root;
}
const commit = async (root: string, line: string) => {
  await write(root, "src/a.ts", `${line}\n`);
  git(root, "add", "src");
  git(root, "commit", "--quiet", "-m", "feat: step");
};
const session = { provider: "claude" as const, providerSessionId: "session-1" };
const now = new Date("2026-12-25T10:00:00.000Z");
/** Names every `wait(500)` a commit wrote and confirms it. */
const openAsk = async () => ({
  judge: { provider: "claude" as const, model: "sonnet" },
  ask: async ({ stage }: { stage: string }) => ({
    status: "answered" as const,
    value:
      stage === "check"
        ? { schemaVersion: 1, reason: "It is.", verdict: "break" }
        : {
            schemaVersion: 1,
            breaks: [
              {
                rule: 0,
                file: 0,
                quote: "wait(500)",
                ruleWords: "Do not embed literals",
                reason: "500 is a literal.",
              },
            ],
          },
  }),
});
const check = (root: string) =>
  startWrittenCheck(Promise.resolve({ evidenceRoot: root, executionRoot: root }), session, openAsk);
const states = async (root: string) =>
  (await readWrittenRecord(root, root))!.breaks.map(writtenBreakState);

/** A checkout whose commit was judged to break the rule. */
async function broken() {
  const root = await repository();
  expect(await check(root)).toBe("first_look");
  await commit(root, "wait(500);");
  expect(await check(root)).toBe("finished");
  expect(await states(root)).toEqual(["undelivered"]);
  return { root, checkout: { evidenceRoot: root, executionRoot: root } };
}

describe("the rules a commit's text is judged against (ADR-0968)", () => {
  it("are those left to a review whose scope covers a file, each with its files", async () => {
    const root = await repository();
    const paths = ["src/a.ts", "docs/b.md", "src/c.ts"];
    const rules = await writtenTextRules({ evidenceRoot: root, executionRoot: root, paths });
    expect(rules.map(({ ruleId, paths: covered }) => [ruleId, [...covered]])).toEqual([
      [VALUES, ["src/a.ts", "src/c.ts"]],
    ]);
    expect(rules[0]!.text).toContain("Do not embed literals in logic.");
  });

  it("are no part of the rules when the store cannot be read", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-no-store-"));
    roots.push(root);
    await expect(
      writtenTextRules({ evidenceRoot: root, executionRoot: root, paths: ["src/a.ts"] }),
    ).rejects.toThrow();
  });
});

describe("a tool call that delivers a break in a committed file (ADR-0968)", () => {
  it("denies one call with the rule, the place, and the line, and lets the next one run", async () => {
    const { root, checkout } = await broken();
    const head = git(root, "rev-parse", "HEAD").slice(0, 9);
    const reason = await writtenSendBackWithinHook(checkout, now, () => true);
    expect(reason).toContain("denied this one call");
    expect(reason).toContain(`${VALUES}: "`);
    expect(reason).toContain(`In src/a.ts, commit ${head}: "wait(500)". Why: 500 is a literal.`);
    expect(await writtenSendBackWithinHook(checkout, now, () => true)).toBeNull();
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("comes through the hook itself, and never to a subagent's call", async () => {
    const { root } = await broken();
    const call = async (subagentId?: string) => {
      const out: string[] = [];
      await answerKnowledgeHook(
        {
          event: "PreToolUse",
          providerSessionId: session.providerSessionId,
          toolName: "Bash",
          toolInput: { command: "ls" },
          toolUseId: "toolu_1",
          workingDirectory: root,
          ...(subagentId === undefined ? {} : { subagentId }),
        },
        "claude",
        { cwd: root, stdout: (line) => out.push(line) },
        now,
      );
      return out.join("");
    };
    expect(await call("sub-1")).not.toContain("ADR-0968");
    const denied = await call();
    expect(denied).toContain('"permissionDecision":"deny"');
    expect(denied).toContain("ADR-0968");
    expect(await call()).not.toContain("ADR-0968");
  });

  it("denies nothing for a line already corrected, or on a branch without its commit", async () => {
    const { root, checkout } = await broken();
    git(root, "checkout", "--quiet", "-b", "side", "HEAD~1");
    expect(await writtenSendBackWithinHook(checkout, now, () => true)).toBeNull();
    expect(await states(root)).toEqual(["undelivered"]);
    git(root, "checkout", "--quiet", "main");
    await writeFile(resolve(root, "src/a.ts"), "wait(SETTLE_MS);\n");
    expect(await writtenSendBackWithinHook(checkout, now, () => true)).toBeNull();
    expect(await states(root)).toEqual(["gone_before_delivery"]);
  });

  it("keeps a break with the branch its commit was made on, wherever the check ran", async () => {
    const root = await repository();
    const checkout = { evidenceRoot: root, executionRoot: root };
    const told = () => writtenSendBackWithinHook(checkout, now, () => true);
    const base = git(root, "rev-parse", "HEAD").trim();
    await check(root);
    git(root, "checkout", "--quiet", "-b", "feat");
    await commit(root, "wait(500);");
    git(root, "checkout", "--quiet", "-b", "next", base);
    await write(root, "src/z.ts", "other();\n");
    git(root, "add", "src");
    git(root, "commit", "--quiet", "-m", "feat: other");
    expect(await check(root)).toBe("finished");
    expect(await told()).toBeNull();
    expect((await readWrittenRecord(root, root))!.breaks).toMatchObject([{ branch: "feat" }]);
    expect(await states(root)).toEqual(["undelivered"]);
    git(root, "checkout", "--quiet", "feat");
    expect(await told()).toContain("In src/a.ts, commit");
  });

  it("tells a break on any branch that holds its commit, and sees it corrected there", async () => {
    // Moved to a new branch before the check, after it, and once the branch landed on main.
    for (const move of ["before", "after", "landed"]) {
      const root = await repository();
      const checkout = { evidenceRoot: root, executionRoot: root };
      await check(root);
      if (move === "landed") git(root, "checkout", "--quiet", "-b", "feat");
      await commit(root, "wait(500);");
      if (move === "after") await check(root);
      if (move === "landed") {
        git(root, "checkout", "--quiet", "main");
        git(root, "merge", "--quiet", "--ff-only", "feat");
      } else git(root, "checkout", "--quiet", "-b", "next");
      await check(root);
      const told = await writtenSendBackWithinHook(checkout, now, () => true);
      expect(told, move).toContain('"wait(500)"');
      await commit(root, "wait(SETTLE_MS);");
      await settleWrittenBreaksAtStop(checkout, now);
      expect(await states(root), move).toEqual(["corrected_in_turn"]);
    }
  });

  it("keeps the break of a detached commit where another detached HEAD does not hold it", async () => {
    const root = await repository();
    const checkout = { evidenceRoot: root, executionRoot: root };
    const told = () => writtenSendBackWithinHook(checkout, now, () => true);
    const base = git(root, "rev-parse", "HEAD").trim();
    await check(root);
    git(root, "checkout", "--quiet", "--detach");
    await commit(root, "wait(500);");
    const made = git(root, "rev-parse", "HEAD").trim();
    await check(root);
    git(root, "checkout", "--quiet", "--detach", base);
    expect(await told()).toBeNull();
    expect(await states(root)).toEqual(["undelivered"]);
    git(root, "checkout", "--quiet", "--detach", made);
    expect(await told()).toContain('"wait(500)"');
    git(root, "checkout", "--quiet", "--detach", base);
    await settleWrittenBreaksAtStop(checkout, now);
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("keeps Git's answer until HEAD moves, and none where Git did not answer", async () => {
    const { root, checkout } = await broken();
    const told = () => writtenSendBackWithinHook(checkout, now, () => true);
    const kept = async () => (await readWrittenRecord(root, root))!.outside;
    const at = () => git(root, "rev-parse", "HEAD").trim();
    const made = at();
    git(root, "checkout", "--quiet", "-b", "side", "HEAD~1");
    const [base, config] = [at(), resolve(root, ".git/config")];
    const working = await readFile(config, "utf8");
    await writeFile(config, "[");
    expect([await told(), await kept()]).toEqual([null, undefined]);
    await writeFile(config, working);
    expect([await told(), await kept()]).toEqual([null, { head: base, commits: [made] }]);
    await write(root, "src/z.ts", "other();\n");
    git(root, "add", "src");
    git(root, "commit", "--quiet", "-m", "feat: other");
    expect([await told(), await kept()]).toEqual([null, { head: at(), commits: [made] }]);
    git(root, "merge", "--quiet", "--no-edit", "main");
    expect(await told()).toContain('"wait(500)"');
  });

  it("takes back what it marked when the hook stops waiting while it marks", async () => {
    const { root, checkout } = await broken();
    // The hook waits until the breaks are marked, and no longer when the answer is ready.
    const answers = [true, true, false];
    expect(await writtenSendBackWithinHook(checkout, now, () => answers.shift()!)).toBeNull();
    expect(answers).toEqual([]);
    expect(await states(root)).toEqual(["undelivered"]);
  });

  it("keeps the break undelivered when the hook no longer waits, or its record is held", async () => {
    const { root, checkout } = await broken();
    expect(await writtenSendBackWithinHook(checkout, now, () => false)).toBeNull();
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const holding = import("@lervo/sqlite-connection").then(({ withSqliteFileLock }) =>
      withSqliteFileLock(resolve(root, ".lervo/state/knowledge/written-breaks.lock"), () => held, {
        waitMs: 1000,
      }),
    );
    await new Promise((done) => setTimeout(done, 50));
    const started = performance.now();
    const answer = await writtenSendBackWithinHook(checkout, now, () => true);
    expect(performance.now() - started).toBeLessThan(1_000);
    release();
    await holding;
    expect([answer, await states(root)]).toEqual([null, ["undelivered"]]);
  });
});

describe("a turn's end after a delivery (ADR-0968)", () => {
  it("says whether the line was corrected in the turn, or left", async () => {
    const { root, checkout } = await broken();
    await writtenSendBackWithinHook(checkout, now, () => true);
    await settleWrittenBreaksAtStop(checkout, now);
    expect(await states(root)).toEqual(["left"]);
    await writeFile(resolve(root, "src/a.ts"), "wait(SETTLE_MS);\n");
    await settleWrittenBreaksAtStop(checkout, new Date(now.getTime() + 1));
    expect(await states(root)).toEqual(["corrected_later"]);
  });

  it("looks at the delivered breaks in any process, one that ends with its answer included", async () => {
    const { root, checkout } = await broken();
    await writtenSendBackWithinHook(checkout, now, () => true);
    await writtenTextAtStop({ cwd: root }, "claude", session.providerSessionId, openAsk);
    expect(await states(root)).toEqual(["left"]);
  });

  it("starts the check of the turn's last commit only in a process that goes on", async () => {
    const root = await repository();
    await check(root);
    await commit(root, "wait(500);");
    const stop = (io: object) =>
      writtenTextAtStop({ cwd: root, ...io }, "claude", session.providerSessionId, openAsk);
    await stop({});
    expect((await readWrittenRecord(root, root))!.commits).toEqual([]);
    await stop({ answer: () => undefined });
    await expect
      .poll(() => states(root).catch(() => []), { timeout: 5_000 })
      .toEqual(["undelivered"]);
    // The check ends with its commit recorded, so nothing writes after the test.
    await updateWrittenRecord(root, root, () => ({ record: null, result: null }), { waitMs: 2000 });
  });
});

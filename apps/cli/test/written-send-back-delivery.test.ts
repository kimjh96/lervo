import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  readWrittenRecord,
  updateWrittenRecord,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OWNER_RULE_MAY_HAVE_ENDED } from "../src/ended-owner-rules.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { writtenTextAtStop } from "../src/written-text-stop.js";
import { writtenTextRules } from "../src/written-check-rules.js";
import {
  settleWrittenBreaksAtStop,
  unansweredBreaksAtStop,
  writtenSendBackWithinHook,
} from "../src/written-send-back-delivery.js";
import { causeOf, clockOfTheTest, limitedTo, toldBy } from "./hook-delivery-fixture.js";
import { git, write } from "./knowledge-store-fixture.js";
import {
  broken,
  brokenOften,
  check,
  commit,
  now,
  openAsk,
  recordsLockOf,
  removedAfterTest,
  repository,
  ROOM,
  session,
  states,
  useWrittenBreaksHome,
  VALUES,
  whileBreaksHeld,
} from "./written-breaks-fixture.js";

const stderr = () => undefined;
/** What a test puts in the way of the real modules; nothing unless it says so. */
const staged = vi.hoisted(() => ({
  ending: null as string | null,
  afterWrite: null as (() => void) | null,
}));
vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const real = await original<typeof import("@lervo/repository-knowledge-runtime")>();
  const updateWrittenRecord: typeof real.updateWrittenRecord = async (...args) => {
    const result = await real.updateWrittenRecord(...args);
    const written = staged.afterWrite;
    staged.afterWrite = null;
    written?.();
    return result;
  };
  return { ...real, updateWrittenRecord };
});
vi.mock("../src/terminal-every-reply-rules.js", async (original) => {
  const real = await original<typeof import("../src/terminal-every-reply-rules.js")>();
  const everyReplyEndingAt: typeof real.everyReplyEndingAt = async (...args) =>
    staged.ending === null
      ? real.everyReplyEndingAt(...args)
      : { version: 1, text: staged.ending, ruleForms: [], fullRules: [] };
  return { ...real, everyReplyEndingAt };
});
useWrittenBreaksHome();
afterEach(() => Object.assign(staged, { ending: null, afterWrite: null }));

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
    removedAfterTest(root);
    await expect(
      writtenTextRules({ evidenceRoot: root, executionRoot: root, paths: ["src/a.ts"] }),
    ).rejects.toThrow();
  });
});

describe("a tool call that delivers a break in a committed file (ADR-0968)", () => {
  it("denies one call with the rule, the place, and the line, and lets the next one run", async () => {
    const { root, checkout } = await broken();
    const head = git(root, "rev-parse", "HEAD").slice(0, 9);
    const reason = await toldBy(
      writtenSendBackWithinHook(checkout, session, now, ROOM, () => true),
    );
    expect(reason).toContain("denied this one call");
    expect(reason).toContain(`${VALUES}: "`);
    expect(reason).toContain("lervo knowledge rules answer <break-id>");
    expect(reason).toContain(
      `In src/a.ts, commit ${head} on branch main: "wait(500)". Why: 500 is a literal.`,
    );
    expect(
      await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
    ).toBeNull();
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("tells all breaks of a commit at once, names what has room, and counts the rest", async () => {
    const { root, checkout } = await brokenOften(64);
    const told = (await toldBy(
      writtenSendBackWithinHook(checkout, session, now, ROOM, () => true),
    ))!;
    expect(told.length).toBeLessThanOrEqual(ROOM);
    expect(told).toContain("breaks an owner rule in 64 places");
    const named = told.match(/\[break-\d+\]/gu)!;
    expect(named.length).toBeGreaterThan(20);
    expect(told).toContain(`${64 - named.length} more did not fit here.`);
    // The rule's own words are said once, however many places break it.
    expect(told.split("Do not embed literals in logic.")).toHaveLength(2);
    expect(
      await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
    ).toBeNull();
    const { breaks } = (await readWrittenRecord(root, root))!;
    expect(breaks.every(({ deliveredAt }) => deliveredAt !== undefined)).toBe(true);
    const leftOut = breaks.filter((item) => item.leftOut === true).map(({ id }) => `[${id}]`);
    expect([...named, ...leftOut]).toEqual(breaks.map(({ id }) => `[${id}]`));
  });

  it("names one break where not even one has room", async () => {
    const { checkout } = await brokenOften(4);
    const told = await toldBy(writtenSendBackWithinHook(checkout, session, now, 1, () => true));
    expect(told?.match(/\[break-\d+\]/gu)).toEqual(["[break-0]"]);
    expect(told).toContain("3 more did not fit here.");
  });

  it("says why a break is told once more", async () => {
    const { root, checkout } = await broken();
    const again = async (change: Partial<WrittenBreak>) => {
      await updateWrittenRecord(
        root,
        root,
        (current) => ({
          record: current && {
            ...current,
            breaks: current.breaks.map((item) => ({
              ...item,
              deliveredAt: now.toISOString(),
              turnEndedAt: now.toISOString(),
              ...change,
            })),
          },
          result: undefined,
        }),
        { waitMs: 1_000 },
      );
      return toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    };
    const upheld = (kind: "not_a_break" | "changed") => ({
      tellAgain: "upheld" as const,
      upheld: { kind, reason: "It still is.", at: now.toISOString() },
    });
    expect(await again({ tellAgain: "record_closed" })).toContain(
      "no open work record holds it any more",
    );
    expect(await again(upheld("not_a_break"))).toContain("An earlier answer was reviewed");
    const changed = await again(upheld("changed"));
    expect(changed).toContain("The line was changed since");
    expect(changed).toContain("It still is.");
    expect(changed).not.toContain("An earlier answer");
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

  it.each(["claude", "codex"] as const)(
    "leaves the rules for every reply whole beside many breaks, for %s (ADR-1041)",
    async (provider) => {
      const { root } = await brokenOften(64);
      staged.ending = `${"E".repeat(693)}ENDMARK`;
      const out: string[] = [];
      await answerKnowledgeHook(
        {
          event: "PreToolUse",
          providerSessionId: session.providerSessionId,
          toolName: "Bash",
          toolInput: { command: "ls" },
          toolUseId: "toolu_1",
          workingDirectory: root,
        },
        provider,
        { cwd: root, stdout: (line) => out.push(line) },
        now,
      );
      const said = out.join("");
      expect(said).toContain(staged.ending);
      const named = said.match(/\[break-\d+\]/gu)!;
      expect(said).toContain(`${64 - named.length} more did not fit here.`);
      const { breaks } = (await readWrittenRecord(root, root))!;
      const shown = breaks.filter(({ leftOut }) => leftOut !== true).map(({ id }) => `[${id}]`);
      expect(named).toEqual(shown);
    },
  );

  it("denies nothing for a line already corrected, or on a branch without its commit", async () => {
    const { root, checkout } = await broken();
    git(root, "checkout", "--quiet", "-b", "side", "HEAD~1");
    expect(
      await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
    ).toBeNull();
    expect(await states(root)).toEqual(["undelivered"]);
    git(root, "checkout", "--quiet", "main");
    await writeFile(resolve(root, "src/a.ts"), "wait(SETTLE_MS);\n");
    expect(
      await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
    ).toBeNull();
    expect(await states(root)).toEqual(["gone_before_delivery"]);
  });

  it("keeps a break untold while its branch is moved off the commit, and asks Git once", async () => {
    const { root, checkout } = await broken();
    const told = () => toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    const kept = async () => (await readWrittenRecord(root, root))!.outside;
    const made = git(root, "rev-parse", "HEAD").trim();
    git(root, "reset", "--quiet", "--hard", "HEAD~1");
    const base = git(root, "rev-parse", "HEAD").trim();
    expect(await told()).toBeNull();
    expect(await states(root)).toEqual(["undelivered"]);
    expect(await kept()).toEqual({ head: base, commits: [made] });
    // Git cannot answer now, so what follows comes from the record.
    const config = resolve(root, ".git/config");
    const working = await readFile(config, "utf8");
    await writeFile(config, "[");
    expect([await told(), await states(root)]).toEqual([null, ["undelivered"]]);
    await writeFile(config, working);
    git(root, "reset", "--quiet", "--hard", made);
    expect(await told()).toContain('"wait(500)"');
    git(root, "reset", "--quiet", "--hard", base);
    await settleWrittenBreaksAtStop(checkout, session, false, now);
    expect(await states(root)).toEqual(["unseen"]);
  });

  it("reads a break as corrected before it was told once an amend took its line out", async () => {
    const { root, checkout } = await broken();
    await write(root, "src/a.ts", "wait(SETTLE_MS);\n");
    git(root, "commit", "--quiet", "--all", "--amend", "--no-edit");
    expect(
      await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
    ).toBeNull();
    expect(await states(root)).toEqual(["gone_before_delivery"]);
  });

  it("keeps a break with the branch its commit was made on, wherever the check ran", async () => {
    const root = await repository();
    const checkout = { evidenceRoot: root, executionRoot: root };
    const told = () => toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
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
      const told = await toldBy(
        writtenSendBackWithinHook(checkout, session, now, ROOM, () => true),
      );
      expect(told, move).toContain('"wait(500)"');
      await commit(root, "wait(SETTLE_MS);");
      await settleWrittenBreaksAtStop(checkout, session, false, now);
      expect(await states(root), move).toEqual(["corrected_in_turn"]);
    }
  });

  it("keeps the break of a detached commit where another detached HEAD does not hold it", async () => {
    const root = await repository();
    const checkout = { evidenceRoot: root, executionRoot: root };
    const told = () => toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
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
    await settleWrittenBreaksAtStop(checkout, session, false, now);
    expect(await states(root)).toEqual(["unseen"]);
  });

  it("keeps Git's answer until HEAD moves, and none where Git did not answer", async () => {
    const { root, checkout } = await broken();
    const told = () => toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    const kept = async () => (await readWrittenRecord(root, root))!.outside;
    const at = () => git(root, "rev-parse", "HEAD").trim();
    const made = at();
    git(root, "checkout", "--quiet", "-b", "side", "HEAD~1");
    const [base, config] = [at(), resolve(root, ".git/config")];
    const working = await readFile(config, "utf8");
    await writeFile(config, "[");
    expect(await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)).toEqual({
      status: "unfinished",
      unfinished: {
        delivery: "written_send_back",
        cause: "failed",
        kind: "WrittenPlaceUnknownError",
      },
    });
    expect(await kept()).toBeUndefined();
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
    const late = writtenSendBackWithinHook(checkout, session, now, ROOM, () => answers.shift()!);
    expect(await causeOf(late)).toBe("deadline");
    expect(answers).toEqual([]);
    expect(await states(root)).toEqual(["undelivered"]);
  });

  it("takes back every break of a commit then, those it only counted included", async () => {
    const { root, checkout } = await brokenOften(64);
    const before = (await readWrittenRecord(root, root))!.breaks;
    const answers = [true, true, false];
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => answers.shift()!);
    expect((await readWrittenRecord(root, root))!.breaks).toEqual(before);
  });

  it("keeps the break undelivered when the hook no longer waits, or its record is held", async () => {
    const { root, checkout } = await broken();
    const answer = (answering: boolean) =>
      causeOf(writtenSendBackWithinHook(checkout, session, now, ROOM, () => answering));
    expect(await answer(false)).toBe("deadline");
    limitedTo({ recordLock: 200 });
    expect(await whileBreaksHeld(root, () => answer(true))).toBe("lock");
    expect(await states(root)).toEqual(["undelivered"]);
  });
});

describe("a turn's end after a delivery (ADR-0968)", () => {
  it("says whether the line was corrected later, or stands with nothing said of it", async () => {
    const { root, checkout } = await broken();
    await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    await settleWrittenBreaksAtStop(checkout, session, false, now);
    expect(await states(root)).toEqual(["unanswered"]);
    await writeFile(resolve(root, "src/a.ts"), "wait(SETTLE_MS);\n");
    await settleWrittenBreaksAtStop(checkout, session, false, new Date(now.getTime() + 1));
    expect(await states(root)).toEqual(["corrected_later"]);
  });

  it("looks on the break's own branch once the checkout left it", async () => {
    const { root, checkout } = await broken();
    await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    git(root, "checkout", "--quiet", "-b", "next", "HEAD~1");
    const asked = await unansweredBreaksAtStop(checkout, session, now);
    expect(asked).toContain('on branch main: "wait(500)"');
    await settleWrittenBreaksAtStop(checkout, session, false, now);
    expect(await states(root)).toEqual(["unanswered"]);
    git(root, "checkout", "--quiet", "main");
    await commit(root, "wait(SETTLE_MS);");
    git(root, "checkout", "--quiet", "next");
    expect(await unansweredBreaksAtStop(checkout, session, now)).toBeNull();
    await settleWrittenBreaksAtStop(checkout, session, false, new Date(now.getTime() + 1));
    expect(await states(root)).toEqual(["corrected_later"]);
  });

  it("does not hold a turn for a line its files lost on a branch that was rebuilt", async () => {
    const { root, checkout } = await broken();
    await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    git(root, "reset", "--quiet", "--soft", "HEAD~1");
    git(root, "commit", "--quiet", "-m", "chore: one");
    await write(root, "src/a.ts", "wait(SETTLE_MS);\n");
    expect(await unansweredBreaksAtStop(checkout, session, now)).toBeNull();
    await settleWrittenBreaksAtStop(checkout, session, false, now);
    expect(await states(root)).toEqual(["unseen"]);
  });

  it("takes back what it marked asked when its time ran out after the write", async () => {
    const { root, checkout } = await brokenOften(64);
    await toldBy(writtenSendBackWithinHook(checkout, session, now, 1, () => true));
    const kept = async () => (await readWrittenRecord(root, root))!.breaks;
    const before = await kept();
    expect(before.filter(({ leftOut }) => leftOut === true)).toHaveLength(63);
    limitedTo({ writtenAsk: 2_000 });
    clockOfTheTest();
    staged.afterWrite = () => vi.advanceTimersByTime(2_000);
    const said = await unansweredBreaksAtStop(checkout, session, new Date(now.getTime() + 1));
    expect(said).toContain("written_breaks_unchecked");
    expect((await kept()).filter(({ askedAt }) => askedAt !== undefined)).toHaveLength(10);
    await expect.poll(kept, { timeout: 5_000 }).toEqual(before);
  });

  it("asks about a break, and does not end it, where nobody can read whether its rule stands", async () => {
    const { root, checkout } = await broken();
    await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    const empty = await mkdtemp(resolve(tmpdir(), "lervo-no-rules-"));
    removedAfterTest(empty);
    process.env.LERVO_USER_STATE_DIRECTORY = empty;
    const asked = await unansweredBreaksAtStop(checkout, session, new Date(now.getTime() + 1));
    expect(asked).toContain(OWNER_RULE_MAY_HAVE_ENDED);
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("looks at the delivered breaks in any process, one that ends with its answer included", async () => {
    const { root, checkout } = await broken();
    await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true));
    await writtenTextAtStop(
      { cwd: root, stderr },
      "claude",
      session.providerSessionId,
      openAsk,
      false,
    );
    expect(await states(root)).toEqual(["unanswered"]);
  });

  it("starts the check of the turn's last commit only in a process that goes on", async () => {
    const root = await repository();
    await check(root);
    await commit(root, "wait(500);");
    const stop = (io: object) =>
      writtenTextAtStop(
        { cwd: root, stderr, ...io },
        "claude",
        session.providerSessionId,
        openAsk,
        false,
      );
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

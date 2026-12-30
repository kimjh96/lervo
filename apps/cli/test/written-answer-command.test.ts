import { readdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { readWrittenRecord } from "@lervo/repository-knowledge-runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { runCli } from "../src/main.js";
import { stopBlockReason } from "../src/terminal-stop-decision.js";
import { holdingRecords } from "../src/written-work-records.js";
import {
  settleWrittenBreaksAtStop,
  unansweredBreaksAtStop,
  writtenSendBackWithinHook,
} from "../src/written-send-back-delivery.js";
import { toldBy } from "./hook-delivery-fixture.js";
import { storeCommandIo } from "./knowledge-store-command-fixture.js";
import { git } from "./knowledge-store-fixture.js";
import {
  broken,
  brokenOften,
  EVERYWHERE,
  now,
  recordsOf,
  ROOM,
  session,
  states,
  useWrittenBreaksHome,
} from "./written-breaks-fixture.js";

vi.mock("../src/written-work-records.js", () => ({ holdingRecords: vi.fn() }));
useWrittenBreaksHome();
beforeEach(() => vi.mocked(holdingRecords).mockReset());

/** A checkout whose agent was told of its break, and whose turn is at its first end. */
async function told() {
  const { root, checkout } = await broken();
  expect(
    await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
  ).not.toBeNull();
  const [item] = (await readWrittenRecord(root, root))!.breaks;
  const answer = async (...args: string[]) => {
    const io = storeCommandIo(root);
    const code = await runCli(["knowledge", "rules", "answer", ...args], io.value);
    return { code, out: io.stdout.join(""), error: io.stderr.join("") };
  };
  return { root, checkout, id: item!.id, answer };
}

describe("a turn's first end with a told break that still stands (ADR-1020)", () => {
  it("is held with the break's ID, its place, and the ways to answer, at each turn until answered", async () => {
    const { root, checkout, id, answer } = await told();
    for (const turn of ["first", "next"]) {
      const held = await unansweredBreaksAtStop(checkout, session, now);
      expect(held, turn).toContain(`[${id}]`);
      expect(held, turn).toContain('"wait(500)"');
      expect(held, turn).toContain("lervo knowledge rules answer <break-id>");
      await settleWrittenBreaksAtStop(checkout, session, false, now);
      expect(await states(root), turn).toEqual(["unanswered"]);
    }
    expect((await answer(id, "--not-a-break", "It is a test.")).code).toBe(0);
    expect(await unansweredBreaksAtStop(checkout, session, now)).toBeNull();
    expect(await states(root)).toEqual(["disputed"]);
  });

  it("reaches the agent in the block of its turn's end", async () => {
    const { root, id } = await told();
    const stop = { providerSessionId: "session-1", lastAssistantMessage: "Committed." };
    const block = await stopBlockReason(null, root, "claude", stop, null, {
      cwd: root,
      stderr: () => undefined,
    });
    expect(block).toContain(`[${id}]`);
  });

  it("says with a code that it could not check, and never ends as if nothing stood", async () => {
    const { root, checkout } = await told();
    const kept = recordsOf(root);
    for (const name of await readdir(kept)) await writeFile(resolve(kept, name), "{");
    const said = await unansweredBreaksAtStop(checkout, session, now);
    expect(said).toMatch(/^written_breaks_unchecked \(\w+(?::\w+)?\): Lervo could not check /u);
    expect(said).not.toContain(root);
    const stop = { providerSessionId: "session-1", lastAssistantMessage: "Committed." };
    const block = await stopBlockReason(null, root, "claude", stop, null, {
      cwd: root,
      stderr: () => undefined,
    });
    expect(block).toContain("written_breaks_unchecked");
    // A folder in no Lervo project: the checkout itself cannot be found.
    const away = { cwd: dirname(root), stderr: () => undefined };
    expect(await stopBlockReason(null, root, "claude", stop, null, away)).toContain(
      "written_breaks_unchecked",
    );
  });

  it("is not held for a corrected line", async () => {
    const { root, checkout } = await told();
    await writeFile(resolve(root, "src/a.ts"), "wait(SETTLE_MS);\n");
    expect(await unansweredBreaksAtStop(checkout, session, now)).toBeNull();
    await settleWrittenBreaksAtStop(checkout, session, true, now);
    expect(await states(root)).toEqual(["corrected_in_turn"]);
  });
});

describe("lervo knowledge rules breaks (ADR-1041)", () => {
  const listed = async (root: string, ...args: string[]) => {
    const io = storeCommandIo(root);
    const code = await runCli(["knowledge", "rules", "breaks", ...args], io.value);
    return { code, out: io.stdout.join(""), error: io.stderr.join("") };
  };
  interface Listed {
    open: { id: string; leftOut: boolean }[];
    elsewhere: number;
    untold: number;
  }
  const asJson = async (root: string) => JSON.parse((await listed(root, "--json")).out) as Listed;

  it("names every told break, and one that was only counted takes an answer at once", async () => {
    const { root, checkout } = await brokenOften(64);
    expect(await asJson(root)).toEqual({ open: [], elsewhere: 0, untold: 64 });
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true);
    const before = await readWrittenRecord(root, root);
    const { open } = await asJson(root);
    expect(open).toHaveLength(64);
    const { out } = await listed(root);
    expect(out.match(/\[break-\d+\]/gu)).toHaveLength(64);
    const marked = out.split("\n").filter((line) => line.endsWith("Told only as a number so far."));
    expect(marked.map((line) => /\[(break-\d+)\]/u.exec(line)?.[1])).toEqual(
      open.filter(({ leftOut }) => leftOut).map(({ id }) => id),
    );
    expect(marked.length).toBeGreaterThan(0);
    expect(await readWrittenRecord(root, root)).toEqual(before);
    const { id } = open.find(({ leftOut }) => leftOut)!;
    const io = storeCommandIo(root);
    const args = ["knowledge", "rules", "answer", id, "--not-a-break", "It is a test."];
    expect(await runCli(args, io.value), io.stderr.join("")).toBe(0);
    expect((await asJson(root)).open.map((item) => item.id)).not.toContain(id);
  });

  it("leaves out a corrected line and counts one no branch holds", async () => {
    const { root } = await told();
    const head = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "--quiet", "-b", "side", "HEAD~1");
    expect(await asJson(root)).toMatchObject({ open: [{ quote: "wait(500)" }], elsewhere: 0 });
    git(root, "branch", "--quiet", "-D", "main");
    expect(await asJson(root)).toEqual({ open: [], elsewhere: 1, untold: 0 });
    expect((await listed(root)).out).toContain("1 more are on commits");
    git(root, "checkout", "--quiet", "-b", "main", head);
    await writeFile(resolve(root, "src/a.ts"), "wait(SETTLE_MS);\n");
    expect(await asJson(root)).toEqual({ open: [], elsewhere: 0, untold: 0 });
  });

  it("refuses an unknown argument and a record it cannot read, each with a code", async () => {
    const { root } = await told();
    const wrong = await listed(root, "--all");
    expect(wrong.code).toBe(1);
    expect(wrong.error).toMatch(/^ERR_PARSE_ARGS_UNKNOWN_OPTION: /u);
    const kept = recordsOf(root);
    for (const name of await readdir(kept)) await writeFile(resolve(kept, name), "{");
    const unread = await listed(root);
    expect([unread.code, unread.out]).toEqual([1, ""]);
    expect(unread.error).toMatch(/^\w+: /u);
  });
});

describe("lervo knowledge rules answer (ADR-1020)", () => {
  it("records each kind of answer with its words and files", async () => {
    const { root, id, answer } = await told();
    const kept = async () => (await readWrittenRecord(root, root))!.breaks[0]!.answer;
    const given = await answer(
      id,
      "--not-a-break",
      "It is a test.",
      "--see",
      "src/a.ts",
      "--rule",
      EVERYWHERE,
    );
    expect(given.error).toBe("");
    expect(given.out).toContain("a session that did not write the text reviews it");
    expect(await kept()).toMatchObject({
      kind: "not_a_break",
      words: "It is a test.",
      see: ["src/a.ts"],
      rules: [EVERYWHERE],
    });
    expect((await answer(id, "--corrected", "Named elsewhere.")).code).toBe(0);
    expect(await kept()).toMatchObject({ kind: "corrected", words: "Named elsewhere." });
    vi.mocked(holdingRecords).mockResolvedValue(new Map([["pli_1", "open"]]));
    expect((await answer(id, "--later", "pli_1")).code).toBe(0);
    expect(await states(root)).toEqual(["postponed"]);
  });

  it("refuses an answer that says nothing or too much, and records none", async () => {
    const { root, id, answer } = await told();
    for (const args of [
      [],
      [id],
      [id, "extra", "--corrected", "x"],
      [id, "--not-a-break", " "],
      [id, "--not-a-break", "x".repeat(601)],
      [id, "--not-a-break", "x", "--corrected", "y"],
      [id, "--later", "pli_1", "--see", "src/a.ts"],
      [id, "--later", "pli_1", "--rule", EVERYWHERE],
      [id, "--corrected", "x", ...["1", "2", "3"].flatMap((rule) => ["--rule", rule])],
      [id, "--corrected", "x", ...["1", "2", "3", "4"].flatMap((path) => ["--see", path])],
    ]) {
      const { code, error } = await answer(...args);
      expect([code, error.includes("written_answer_invalid")], args.join(" ")).toEqual([1, true]);
    }
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("refuses what it cannot rest on, each with its own code", async () => {
    const { root, id, answer } = await told();
    const refusal = async (...args: string[]) => {
      const { code, error } = await answer(...args);
      expect(code).toBe(1);
      return /written_\w+/u.exec(error)?.[0];
    };
    expect(await refusal("none", "--corrected", "x")).toBe("written_break_unknown");
    expect(await refusal(id, "--corrected", "x", "--see", "none.ts")).toBe(
      "written_answer_file_unread",
    );
    expect(await refusal(id, "--corrected", "x", "--rule", "rule_none")).toBe(
      "written_answer_rule_not_in_force",
    );
    for (const state of ["closed", "absent"] as const) {
      vi.mocked(holdingRecords).mockResolvedValue(new Map([["pli_1", state]]));
      expect(await refusal(id, "--later", "pli_1")).toBe("written_answer_record_not_open");
    }
    vi.mocked(holdingRecords).mockResolvedValue(null);
    expect(await refusal(id, "--later", "pli_1")).toBe("written_answer_records_unknown");
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("refuses a named rule while the owner's rules cannot be read, and records nothing", async () => {
    const { root, id, answer } = await told();
    // A user state directory without this project's knowledge store.
    process.env.LERVO_USER_STATE_DIRECTORY = resolve(root, "elsewhere");
    const { code, error } = await answer(id, "--not-a-break", "x", "--rule", EVERYWHERE);
    expect([code, /written_\w+/u.exec(error)?.[0]]).toEqual([1, "written_answer_rules_unread"]);
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("refuses a break not told yet, and one already corrected", async () => {
    const { root, checkout } = await broken();
    const { id } = (await readWrittenRecord(root, root))!.breaks[0]!;
    const refused = async () => {
      const io = storeCommandIo(root);
      expect(await runCli(["knowledge", "rules", "answer", id, "--corrected", "x"], io.value)).toBe(
        1,
      );
      return io.stderr.join("");
    };
    expect(await refused()).toContain("written_break_not_told");
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true);
    await writeFile(resolve(root, "src/a.ts"), "wait(SETTLE_MS);\n");
    await settleWrittenBreaksAtStop(checkout, session, false, now);
    expect(await refused()).toContain("written_break_closed");
  });
});

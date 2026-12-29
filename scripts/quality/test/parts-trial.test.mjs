import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { changedParts } from "../lib/changed-parts.mjs";
import { MOST_TEST_FILES, testsOf } from "../lib/part-tests.mjs";
import { partsReport } from "../lib/parts-report.mjs";
import { openTrialChild, spread, tryParts } from "../lib/parts-trial.mjs";
import { REASON, reasonWords } from "../lib/trial-answers.mjs";

const text = "first();\nsecond();\nthird();";
const parts = changedParts("a.ts", text, new Set([1, 2, 3]));
const file = { file: "a.ts", text, parts, tests: ["a.test.ts"], leftOut: 0 };
const passing = { runs: true, passed: true, loaded: true, ms: 1 };

/** A child that answers from a list, so no test process runs. */
function answering(answers) {
  const asked = [];
  const opened = [];
  const open = () => {
    const child = { closed: false };
    opened.push(child);
    return {
      ready: async () => undefined,
      ask: async (request, limitMs) => {
        asked.push({ request, limitMs });
        const answer = answers.shift() ?? passing;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      close: () => {
        child.closed = true;
      },
    };
  };
  return { open, asked, opened };
}
const trial = (child, more = {}) =>
  tryParts({
    ...{ files: [file], limitMs: 60_000, open: child.open, ...more },
  });
/** The trial by a clock on which every run takes ten seconds. */
async function timed(child, more) {
  vi.useFakeTimers({ toFake: ["performance"] });
  const open = () => {
    const opened = child.open();
    return {
      ...opened,
      ask: (...asked) => {
        vi.advanceTimersByTime(10_000);
        return opened.ask(...asked);
      },
    };
  };
  try {
    return await trial({ open }, more);
  } finally {
    vi.useRealTimers();
  }
}
const outcomes = (results) =>
  results.flatMap(({ tried }) => tried.map(({ part, outcome }) => [part.line, outcome]));

describe("the trial of a file's parts", () => {
  it("says of each part whether a test noticed it was gone", async () => {
    const child = answering([passing, { ...passing, passed: false }, passing, passing]);
    expect(outcomes(await trial(child))).toEqual([
      [1, "noticed"],
      [3, "left"],
      [2, "left"],
    ]);
    expect(child.asked.map(({ request }) => request.to)).toEqual([
      text,
      ";\nsecond();\nthird();",
      "first();\nsecond();\n;",
      "first();\n;\nthird();",
      text,
    ]);
    expect(child.opened).toEqual([{ closed: true }]);
  });

  it("asks no test about a part without which the file is no program", async () => {
    const broken = { ...parts[0], to: "(" };
    const child = answering([]);
    const [result] = await trial(child, { files: [{ ...file, parts: [broken] }] });
    expect(result.tried).toEqual([
      { part: broken, outcome: "unknown", reason: { code: "not_a_program" } },
    ]);
    expect(child.asked).toHaveLength(1);
  });

  it("does not know what a test noticed that fails afterwards with nothing taken out", async () => {
    const noticed = { ...passing, passed: false };
    const child = answering([
      ...[passing, passing],
      ...[noticed, passing, noticed, passing, passing],
      ...[passing, noticed],
    ]);
    const files = [{ ...file, tests: ["a.test.ts", "b.test.ts"] }];
    const [result] = await trial(child, { files });
    expect(result.tried.map(({ outcome, reason }) => [outcome, reason])).toEqual([
      ["noticed", undefined],
      [
        "unknown",
        { code: "fails_afterwards", detail: "b.test.ts, it fails with nothing taken out" },
      ],
      ["left", undefined],
    ]);
    expect(child.asked.slice(-2).map(({ request }) => [request.test, request.to])).toEqual([
      ["a.test.ts", text],
      ["b.test.ts", text],
    ]);
  });

  it("ends a run that does not come back, and goes on with a new process", async () => {
    const late = Object.assign(new Error("no answer in time"), { late: true });
    const child = answering([passing, late, new Error("gone"), { failure: "broken" }]);
    const [result] = await trial(child);
    expect(result.tried.map(({ outcome, reason }) => [outcome, reason])).toEqual([
      ["endless", undefined],
      ["unknown", { code: "run_failed", detail: "gone" }],
      ["unknown", { code: "run_failed", detail: "broken" }],
    ]);
    expect(child.opened).toEqual([{ closed: true }, { closed: true }, { closed: true }]);
  });

  it("gives a part five times the unchanged run, and never less than a minute", async () => {
    const slow = answering([{ ...passing, ms: 20_000 }]);
    await trial(slow);
    expect(slow.asked[1].limitMs).toBe(100_000);
    const fast = answering([]);
    await trial(fast);
    expect(fast.asked[1].limitMs).toBe(60_000);
  });

  it("sets aside each test file that cannot tell, and says why", async () => {
    for (const [answer, reason] of [
      [{ ...passing, passed: false }, { code: "fails_unchanged" }],
      [{ ...passing, loaded: false }, { code: "never_loads" }],
      [{ runs: false }, { code: "not_run" }],
      [{ failure: "broken" }, { code: "run_failed", detail: "broken" }],
      [new Error("gone"), { code: "run_failed", detail: "gone" }],
    ]) {
      const [alone] = await trial(answering([answer]));
      expect(alone).toMatchObject({
        ...{ tried: [], reason: { code: "none_tells" } },
        setAside: [{ test: "a.test.ts", reason }],
      });
      const child = answering([answer]);
      const [beside] = await trial(child, {
        files: [{ ...file, tests: ["b.test.ts", "a.test.ts"] }],
      });
      expect(beside).toMatchObject({ setAside: [{ test: "b.test.ts", reason }], reason: null });
      // A process that gave no answer is ended, and another runs the next test.
      expect(child.opened).toHaveLength(answer instanceof Error ? 2 : 1);
      expect(child.asked.slice(2).map(({ request }) => request.test)).toEqual(
        Array.from({ length: 3 }, () => "a.test.ts"),
      );
    }
  });

  it("asks the fastest test first, and no other once one noticed", async () => {
    const child = answering([
      ...[
        { ...passing, ms: 30_000 },
        { ...passing, ms: 20_000 },
      ],
      ...[{ ...passing, passed: false }, passing, passing],
      ...[passing, { ...passing, passed: false }],
    ]);
    const files = [{ ...file, tests: ["slow.test.ts", "fast.test.ts"] }];
    expect(outcomes(await trial(child, { files }))).toEqual([
      [1, "noticed"],
      [3, "left"],
      [2, "noticed"],
    ]);
    const [fast, slow] = [
      ["fast.test.ts", 100_000],
      ["slow.test.ts", 150_000],
    ];
    expect(child.asked.slice(2).map(({ request, limitMs }) => [request.test, limitMs])).toEqual([
      ...[fast, fast, slow],
      ...[fast, slow],
      // Both noticed a part, so both run once more with nothing taken out.
      ...[
        ["fast.test.ts", 300_000],
        ["slow.test.ts", 300_000],
      ],
    ]);
  });

  it("says why it tried nothing without a test or without time", async () => {
    const [untested] = await trial(answering([]), { files: [{ ...file, tests: [] }] });
    expect(untested).toMatchObject({
      ...{ file: "a.ts", tried: [], setAside: [], reason: { code: "no_test" } },
    });
    const child = answering([]);
    const [late] = await trial(child, { limitMs: 0 });
    expect(late).toMatchObject({ tried: [], reason: { code: "time_over" } });
    expect(child.asked).toEqual([]);
  });

  it("says the time was over when it ends within a file, and keeps what it tried", async () => {
    const [result] = await timed(answering([]), { limitMs: 15_000 });
    expect(result).toMatchObject({ reason: { code: "time_over" } });
    expect(result.tried).toHaveLength(1);
  });

  it("says of a file whose tests took all its time that nothing of it was tried", async () => {
    const child = answering([]);
    const files = [{ ...file, tests: ["a.test.ts", "b.test.ts"] }];
    const [result] = await timed(child, { files, limitMs: 10_000 });
    expect(result).toMatchObject({ tried: [], setAside: [], reason: { code: "time_over" } });
    expect(child.asked).toHaveLength(1);
  });

  it("shares the time left among the files left, and tells of each file it ended", async () => {
    const told = [];
    const results = await timed(answering([]), {
      files: [file, { ...file, file: "b.ts" }],
      limitMs: 80_000,
      onFile: (result) => told.push(result),
    });
    expect(results.map(({ tried, reason }) => [tried.length, reason])).toEqual([
      [3, null],
      [3, null],
    ]);
    expect(told).toEqual(results);
  });

  it("ends its process before its caller's own end, and only while it runs", async () => {
    const callers = () => undefined;
    process.on("exit", callers);
    const before = process.listeners("exit");
    const child = answering([]);
    let closed;
    const open = () => {
      const opened = child.open();
      return {
        ...opened,
        ask: (...asked) => {
          const [end, ...others] = process.listeners("exit");
          expect(others).toEqual(before);
          end();
          closed ??= child.opened[0].closed;
          return opened.ask(...asked);
        },
      };
    };
    try {
      await trial({ open });
      expect(closed).toBe(true);
      expect(process.listeners("exit")).toEqual(before);
    } finally {
      process.off("exit", callers);
    }
  });

  it("begins with parts from all over the file", () => {
    expect(spread([0, 1, 2, 3, 4, 5, 6, 7])).toEqual([0, 4, 2, 6, 1, 5, 3, 7]);
  });
});

describe("the tests a file is tried against", () => {
  const choose = (tests, changedPaths = [], names = ["fold"]) =>
    testsOf({ file: "packages/x/src/fold.ts", names, tests: new Map(tests), changedPaths });

  it("puts tests that import it first, then changed ones, then ones that name it", () => {
    const chosen = choose(
      [
        ["packages/x/test/a.test.ts", "fold()"],
        ["packages/x/test/b.test.ts", "nothing"],
        ["packages/x/test/c.test.ts", 'from "../src/fold.js"'],
        ["packages/x/test/d.test.ts", "unfolded, blindfold"],
        ["packages/y/test/e.test.ts", "nothing"],
      ],
      ["packages/x/test/b.test.ts", "packages/y/test/e.test.ts"],
    );
    expect(chosen).toEqual({
      tests: ["c", "b", "a"].map((name) => `packages/x/test/${name}.test.ts`),
      leftOut: 0,
    });
  });

  it("reads the names of a file as they are written, each of them", () => {
    const tests = new Map([
      ["a.test.ts", 'from "../src/a.b.js"'],
      ["b.test.ts", 'from "../src/aXb.js"'],
      ["c.test.ts", "first()"],
      ["d.test.ts", "second()"],
      ["e.test.ts", 'from "../other/a.b.js"'],
    ]);
    const input = { file: "packages/x/src/a.b.ts", names: ["first", "second"], tests };
    expect(testsOf({ ...input, changedPaths: [] }).tests).toEqual([
      ...["a.test.ts", "c.test.ts", "d.test.ts"],
    ]);
  });

  it("finds a name that begins or ends with a dollar sign, and only as a whole", () => {
    const tests = [
      ["a.test.ts", "$fold()"],
      ["b.test.ts", "x$fold()"],
      ["c.test.ts", "fold$ + 1"],
      ["d.test.ts", "fold$x"],
    ];
    expect(choose(tests, [], ["$fold", "fold$"]).tests).toEqual(["a.test.ts", "c.test.ts"]);
  });

  it("says how many tests past the bound it left out", () => {
    const many = Array.from({ length: MOST_TEST_FILES + 2 }, (_, index) => [`t${index}`, "fold"]);
    expect(choose(many)).toMatchObject({ leftOut: 2 });
    expect(choose(many).tests).toHaveLength(MOST_TEST_FILES);
    expect(choose([["t", "anything"]], [], [])).toEqual({ tests: [], leftOut: 0 });
  });
});

describe("the report", () => {
  it("is one line when every part was noticed", () => {
    const tried = parts.map((part) => ({ part, outcome: "noticed" }));
    const results = [{ ...file, tried, setAside: [], reason: null }];
    expect(partsReport({ results, files: [file], notInGit: [], ms: 6_000 })).toBe(
      "3 removable parts in 1 changed files; tried 3 in 0.1 min: 3 noticed by a test, 0 left, 0 did not end, 0 unknown; 0 not tried.\n",
    );
  });

  it("has words for each reason", () => {
    expect(Object.values(REASON).map((code) => reasonWords({ code }))).toEqual([
      "no test names it",
      "the time was over",
      "none of its tests can tell",
      "not reached",
      "the root test configuration does not run it",
      "it fails with nothing taken out",
      "it never loads the file",
      "the run failed:",
      "the file without it is no program",
      "afterwards this test failed with nothing taken out:",
    ]);
  });

  it("counts what was left, what gave no answer, and what was not tried", () => {
    const [first, second, third] = parts;
    const tried = [
      { part: first, outcome: "left" },
      { part: second, outcome: "unknown", reason: { code: "run_failed", detail: "gone" } },
    ];
    const whole = { ...file, file: "c.ts", setAside: [], reason: null };
    whole.tried = parts.map((part) => ({ part, outcome: "endless" }));
    const other = { ...file, file: "b.ts", leftOut: 3 };
    const report = partsReport({
      results: [
        {
          ...file,
          tried,
          setAside: [{ test: "d.test.ts", reason: { code: "run_failed", detail: "broken" } }],
          reason: { code: "time_over" },
        },
        whole,
      ],
      files: [file, other, whole],
      notInGit: ["d.ts"],
      ms: 100_000,
    });
    expect(third.line).toBe(3);
    expect(report.split("\n")).toEqual([
      "9 removable parts in 3 changed files; tried 5 in 1.7 min: 0 noticed by a test, 1 left, 3 did not end, 1 unknown; 4 not tried.",
      "Left: no test that ran noticed the part was gone.",
      "  a.ts:1 left out: first();",
      "Did not end: the tests ran on without the part.",
      ...["1 left out: first();", "2 left out: second();", "3 left out: third();"].map(
        (place) => `  c.ts:${place}`,
      ),
      "Unknown: the run gave no answer.",
      "  a.ts:2 left out: second(); (the run failed: gone)",
      "Not looked at whole:",
      "  a.ts: 1 of 3 not tried, the time was over",
      "  b.ts: 3 of 3 not tried, not reached",
      "  b.ts: 3 more test files name it and did not run",
      "Test files set aside, because they cannot tell a missing part:",
      "  d.test.ts, for a.ts: the run failed: broken",
      "Not in Git yet, so not looked at:",
      "  d.ts",
      "",
    ]);
  });
});

/** Starts a program as it is: the programs these tests wrote are missing nothing. */
const asItIs = (file, args) => ({ file, args, env: process.env });

describe("the kept test process", () => {
  let root;
  afterEach(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  it("starts under a trial that already yields more than it would", async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-parts-"));
    const child = openTrialChild(root, (program, args) =>
      asItIs("/usr/bin/nice", ["-n", "19", program, ...args]),
    );
    try {
      expect(await child.ready()).toEqual({ ready: true });
    } finally {
      child.close();
    }
  });

  it("says why its process gave no answer", async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-parts-"));
    const reasonOf = async (at) => {
      const files = [{ ...file, tests: ["a.test.ts"] }];
      const [result] = await tryParts({
        ...{ files, limitMs: 60_000 },
        open: () => openTrialChild(at, asItIs),
      });
      expect(result).toMatchObject({ tried: [], reason: { code: "none_tells" } });
      return result.setAside[0].reason;
    };
    expect(await reasonOf(join(root, "gone"))).toMatchObject({
      code: "run_failed",
      detail: expect.stringContaining("ENOENT"),
    });
    for (const [ends, how] of [
      ["process.exit(3)", "3"],
      ['process.kill(process.pid, "SIGKILL")', "SIGKILL"],
    ]) {
      await writeFile(join(root, "vitest.config.mjs"), `${ends};\nexport default {};\n`);
      const detail = `the test process ended (${how})`;
      expect(await reasonOf(root)).toEqual({ code: "run_failed", detail });
    }
  });

  it("takes a group that ended for closed, and hides no other failure to end it", async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-parts-"));
    const child = openTrialChild(root, asItIs);
    const end = vi.spyOn(process, "kill");
    try {
      const failing = (code) => () => {
        throw Object.assign(new Error(code), { code });
      };
      for (const code of ["ESRCH", "EPERM"]) {
        end.mockImplementationOnce(failing(code));
        expect(child.close).not.toThrow();
      }
      end.mockImplementationOnce(failing("EINVAL"));
      expect(child.close).toThrow("EINVAL");
    } finally {
      end.mockRestore();
      child.close();
    }
  });

  it("holds nothing back once it is closed, however often it was asked", async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-parts-"));
    const modules = resolve(fileURLToPath(import.meta.url), "../../../../node_modules");
    await symlink(modules, join(root, "node_modules"));
    await writeFile(join(root, "vitest.config.mjs"), "export default {};\n");
    const trialModule = new URL("../lib/parts-trial.mjs", import.meta.url).href;
    const asks = [
      `import { openTrialChild } from ${JSON.stringify(trialModule)};`,
      "const asItIs = (file, args) => ({ file, args, env: process.env });",
      "const child = openTrialChild(process.cwd(), asItIs);",
      "await child.ready();",
      "for (let index = 0; index < 12; index += 1)",
      '  await child.ask({ file: "a.mjs", test: "none.test.mjs", from: "", to: "" }, 60_000);',
      "child.close();",
    ].join("\n");
    // Node warns of listeners that pile up, and waits for a timer that was left running.
    const ran = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "--eval", asks],
      { cwd: root, timeout: 25_000 },
    );
    expect(ran).toEqual({ stdout: "", stderr: "" });
  });

  it("ends a test that loops when the process that asked is killed", async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-parts-"));
    const modules = resolve(fileURLToPath(import.meta.url), "../../../../node_modules");
    await symlink(modules, join(root, "node_modules"));
    await writeFile(
      join(root, "vitest.config.mjs"),
      [
        'import { writeFileSync } from "node:fs";',
        'writeFileSync("leader", String(process.pid));',
        'export default { test: { include: ["*.test.mjs"] } };',
      ].join("\n"),
    );
    await writeFile(
      join(root, "loop.test.mjs"),
      [
        'import { writeFileSync } from "node:fs";',
        'import { it } from "vitest";',
        'it("loops", () => {',
        '  writeFileSync("looping", "");',
        "  for (;;);",
        "});",
      ].join("\n"),
    );
    const trialModule = new URL("../lib/parts-trial.mjs", import.meta.url).href;
    const asks = [
      `import { openTrialChild } from ${JSON.stringify(trialModule)};`,
      "const asItIs = (file, args) => ({ file, args, env: process.env });",
      "const child = openTrialChild(process.cwd(), asItIs);",
      "await child.ready();",
      'await child.ask({ file: "a.mjs", test: "loop.test.mjs", from: "", to: "" }, 60_000);',
    ].join("\n");
    const asking = spawn(process.execPath, ["--input-type=module", "--eval", asks], {
      cwd: root,
      stdio: "ignore",
    });
    let leader;
    try {
      await vi.waitFor(() => readFile(join(root, "looping")), { timeout: 20_000 });
      leader = Number(await readFile(join(root, "leader"), "utf8"));
      asking.kill("SIGKILL");
      await vi.waitFor(() => expect(() => process.kill(-leader, 0)).toThrow("ESRCH"), {
        timeout: 5_000,
      });
      leader = undefined;
    } finally {
      asking.kill("SIGKILL");
      if (leader !== undefined) process.kill(-leader, "SIGKILL");
    }
  });

  it("loads the file without the part, writes nothing, and ends a loop without end", async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-parts-"));
    const modules = resolve(fileURLToPath(import.meta.url), "../../../../node_modules");
    await symlink(modules, join(root, "node_modules"));
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "vitest.config.mjs"),
      [
        'import { appendFileSync } from "node:fs";',
        'appendFileSync("processes", `${process.pid}\\n`);',
        'export default { test: { include: ["*.test.mjs"] } };',
      ].join("\n"),
    );
    const source =
      "export function sum(n) {\n  let s = 0;\n  n = n || 0;\n  while (n > 0) {\n    s += n;\n    n -= 1;\n  }\n  return s;\n}\n";
    await writeFile(join(root, "src/sum.mjs"), source);
    await writeFile(
      join(root, "sum.test.mjs"),
      'import { expect, it } from "vitest";\nimport { sum } from "./src/sum.mjs";\nit("adds", () => expect(sum(3)).toBe(6));\n',
    );
    const twice =
      'import { sum } from "./sum.mjs";\nexport const twice = (n) => sum(n) + sum(n);\n';
    await writeFile(join(root, "src/twice.mjs"), twice);
    await writeFile(
      join(root, "twice.test.mjs"),
      'import { expect, it } from "vitest";\nimport { twice } from "./src/twice.mjs";\nit("doubles", () => expect(twice(3)).toBe(12));\n',
    );
    await writeFile(
      join(root, "other.test.mjs"),
      'import { expect, it } from "vitest";\nit("does not load it", () => expect(1).toBe(1));\n',
    );
    const made = changedParts("src/sum.mjs", source, new Set([3, 5, 6]));
    const results = await tryParts({
      open: () => openTrialChild(root, asItIs),
      files: [
        // Its last part is noticed, and the next file loads this one.
        {
          file: "src/sum.mjs",
          text: source,
          parts: made.filter(({ line }) => line === 5),
          tests: ["sum.test.mjs"],
        },
        {
          file: "src/twice.mjs",
          text: twice,
          parts: changedParts("src/twice.mjs", twice, new Set([2])),
          tests: ["twice.test.mjs", "other.test.mjs"],
        },
        { file: "src/sum.mjs", text: source, parts: made, tests: ["sum.test.mjs"] },
      ],
      limitMs: 60_000,
      shortestRunLimitMs: 5_000,
    });
    expect(results.map(({ reason }) => reason)).toEqual([null, null, null]);
    expect(results[1].setAside).toEqual([
      { test: "other.test.mjs", reason: { code: "never_loads" } },
    ]);
    expect(results[1].tried.every(({ outcome }) => outcome === "noticed")).toBe(true);
    const found = results[2].tried.map(({ part, outcome }) => [part.line, part.how, outcome]);
    expect(found.toSorted()).toEqual([
      [3, "left out", "left"],
      [3, "without the left side", "noticed"],
      [3, "without the right side", "left"],
      [5, "left out", "noticed"],
      [6, "left out", "endless"],
    ]);
    // Ended with every process below them, the one that looped among them.
    const started = (await readFile(join(root, "processes"), "utf8")).trim().split("\n");
    await vi.waitFor(() => {
      for (const id of started)
        for (const one of [Number(id), -Number(id)])
          expect(() => process.kill(one, 0)).toThrow("ESRCH");
    });
  });
});

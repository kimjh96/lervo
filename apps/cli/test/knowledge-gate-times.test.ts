import { closeSync, openSync } from "node:fs";
import {
  appendFile,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { gateLaunchedAt, knowledgeGateTimes, timedClaim } from "../src/knowledge-gate-times.js";
import { checkClaimAt } from "../src/knowledge-late-check.js";

const STARTED_AT = Date.parse("2026-12-26T23:59:59.900Z");
const DAY_FILE = "2026-12-26.jsonl";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporary(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-gate-times-"));
  roots.push(root);
  return root;
}

/** A gate on a clock the test moves: `pass` adds wall time and the CPU time used in it. */
function gate(directory: string, ports: { launchedAt?: number | null } = {}) {
  const now = { ms: 100.4, cpuMs: 90.6 };
  const times = knowledgeGateTimes({
    directory,
    startedAt: STARTED_AT,
    launchedAt: ports.launchedAt === undefined ? STARTED_AT - 20.2 : ports.launchedAt,
    loaded: { ...now },
    processTimes: () => ({ ...now }),
    loadPerCore: () => 1.234,
  });
  return {
    times,
    pass(ms: number, cpuMs: number) {
      now.ms += ms;
      now.cpuMs += cpuMs;
    },
  };
}

const lines = async (directory: string, file = DAY_FILE): Promise<unknown[]> =>
  (await readFile(join(directory, file), "utf8"))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as unknown);

describe("a gate's line", () => {
  it("carries each stage's time and CPU time, and nothing for a stage it never reached", async () => {
    const directory = join(await temporary(), "gate-times");
    const { times, pass } = gate(directory);
    times.check("lervo-gate.a", "commit");
    pass(10, 5);
    times.reached("entered");
    pass(1_500, 1);
    times.reached("store_opened");
    pass(50, 50);
    times.reached("store_opened");
    times.reached("finished");
    await times.write();
    expect(await lines(directory)).toEqual([
      {
        schemaVersion: 1,
        checkId: "lervo-gate.a",
        action: "commit",
        startedAt: "2026-12-26T23:59:59.900Z",
        launchToStartMs: 20,
        loadPerCore: 1.23,
        stages: {
          loaded: { ms: 100, cpuMs: 91 },
          entered: { ms: 110, cpuMs: 96 },
          store_opened: { ms: 1_610, cpuMs: 97 },
          finished: { ms: 1_660, cpuMs: 147 },
        },
      },
    ]);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(join(directory, DAY_FILE))).mode & 0o777).toBe(0o600);
  });

  it("says a launch it could not read and one after the start are unknown", async () => {
    const directory = await temporary();
    for (const ports of [{ launchedAt: null }, { launchedAt: STARTED_AT + 1 }]) {
      const { times } = gate(directory, ports);
      times.check("lervo-gate.a", "push");
      await times.write();
    }
    expect(await lines(directory)).toMatchObject([
      { launchToStartMs: null },
      { launchToStartMs: null },
    ]);
  });

  it("is not written for a gate no hook asked", async () => {
    const directory = join(await temporary(), "gate-times");
    const { times } = gate(directory);
    times.reached("finished");
    await times.write();
    await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stays whole when many gates end together", async () => {
    const directory = await temporary();
    const ids = Array.from({ length: 20 }, (_, index) => `lervo-gate.${index}`);
    await Promise.all(
      ids.map((id) => {
        const { times } = gate(directory);
        times.check(id, "commit");
        return times.write();
      }),
    );
    const written = (await lines(directory)) as { checkId: string }[];
    expect(written.map(({ checkId }) => checkId).sort()).toEqual([...ids].sort());
  });

  it("stays apart from a line that a full disk cut", async () => {
    const directory = await temporary();
    const cut = '{"schemaVersion":1,"checkId":"lervo-gate.cut","act';
    await appendFile(join(directory, DAY_FILE), cut);
    const { times } = gate(directory);
    times.check("lervo-gate.next", "commit");
    await times.write();
    const [first, second, ...rest] = (await readFile(join(directory, DAY_FILE), "utf8")).split(
      "\n",
    );
    expect(first).toBe(cut);
    expect(JSON.parse(second!)).toMatchObject({ checkId: "lervo-gate.next" });
    expect(rest).toEqual([]);
  });

  it("rejects when it cannot be kept", async () => {
    const root = await temporary();
    await writeFile(join(root, "file"), "");
    const { times } = gate(join(root, "file"));
    times.check("lervo-gate.a", "commit");
    await expect(times.write()).rejects.toMatchObject({ code: "EEXIST" });
  });
});

describe("the kept days", () => {
  const OLD = "2026-12-12.jsonl";
  const OLDEST_KEPT = "2026-12-13.jsonl";

  it("are fourteen, and nothing else in the directory is removed", async () => {
    const directory = await temporary();
    for (const name of [OLD, OLDEST_KEPT, "2026-12-01.txt", "notes.jsonl"])
      await writeFile(join(directory, name), "x\n");
    const { times } = gate(directory);
    times.check("lervo-gate.a", "commit");
    await times.write();
    expect((await readdir(directory)).sort()).toEqual(
      ["2026-12-01.txt", OLDEST_KEPT, DAY_FILE, "notes.jsonl"].sort(),
    );
  });

  it("are looked at only by a day's first line, so a later gate does not list them", async () => {
    const directory = await temporary();
    await appendFile(join(directory, DAY_FILE), "{}\n");
    await writeFile(join(directory, OLD), "x\n");
    const { times } = gate(directory);
    times.check("lervo-gate.a", "commit");
    await times.write();
    expect(await readdir(directory)).toContain(OLD);
  });
});

describe("gateLaunchedAt", () => {
  it("is when the output file was opened for the gate, and unknown for what is not a file", async () => {
    const root = await temporary();
    const path = join(root, "output");
    await writeFile(path, "");
    await utimes(path, new Date(STARTED_AT), new Date(STARTED_AT));
    const file = openSync(path, "r");
    const device = openSync("/dev/null", "r");
    try {
      expect(gateLaunchedAt(file)).toBe(STARTED_AT);
      expect(gateLaunchedAt(device)).toBeNull();
    } finally {
      closeSync(file);
      closeSync(device);
    }
    expect(gateLaunchedAt(file)).toBeNull();
  });
});

describe("timedClaim", () => {
  it("marks the decision before the claim is settled, and changes nothing about the claim", async () => {
    const root = await temporary();
    const { times, pass } = gate(join(root, "gate-times"));
    const shown: string[] = [];
    const asked = checkClaimAt(join(root, "lervo-gate.a"), (reason) => {
      shown.push(reason);
      pass(500, 0);
    })!;
    const claim = timedClaim(asked, times);
    times.check(claim.id, "commit");
    await expect(claim.settle({ outcome: "held", reason: "Held: x" })).resolves.toBe("gate");
    pass(500, 0);
    await expect(claim.settle({ outcome: "allowed" })).resolves.toBe("gate");
    await times.write();
    expect(claim.published()).toBe("held");
    expect(shown).toEqual(["Held: x"]);
    expect(await lines(join(root, "gate-times"))).toMatchObject([
      { stages: { decided: { ms: 100 } } },
    ]);
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { exitPath, handedWaitDirectory, requestPath, writeJson } from "../src/work-wait-files.js";
import { HandedRunners } from "../src/work-wait-runners.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

const byItem = <T extends { itemId: string }>(runs: readonly T[]): T[] =>
  [...runs].sort((one, other) => one.itemId.localeCompare(other.itemId));

describe("the run waits a work room still looks at (pli_48ffcee4)", () => {
  it("reads a wait's exit once while its files stay, and forgets a wait whose files went", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-work-runners-"));
    directories.push(root);
    const ended = { itemId: `pli_${"a".repeat(24)}`, sinceMs: 1_000 };
    const open = { itemId: `pli_${"b".repeat(24)}`, sinceMs: 2_000 };
    const at = (files: typeof ended) =>
      handedWaitDirectory(root, files.itemId, new Date(files.sinceMs).toISOString());
    await writeJson(exitPath(at(ended)), {
      exitCode: 0,
      signal: null,
      endedAt: "x",
      timedOut: false,
    });
    // A wait whose runner never wrote itself is not known alive.
    await writeJson(requestPath(at(open)), {});
    const runners = new HandedRunners();
    expect(byItem(await runners.live(root))).toEqual([ended, open]);
    expect(await runners.stop(root, ended)).toBe("ended");
    expect(await runners.stop(root, open)).toBe("not_signalled");
    expect(await runners.live(root)).toEqual([open]);
    expect(await runners.live(root)).toEqual([open]);
    await rm(at(ended), { recursive: true });
    expect(await runners.live(root)).toEqual([open]);
    // The same name written again, without an exit, is looked at again.
    await writeJson(requestPath(at(ended)), {});
    expect(byItem(await runners.live(root))).toEqual([ended, open]);
  });
});

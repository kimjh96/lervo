import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { hostProcessesStartedAt, hostProcessStartedAt } from "../src/check-slot-host.js";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

/** Answers every `ps` of this test with `script`. */
async function stubPs(script: string): Promise<void> {
  const bin = await mkdtemp(join(tmpdir(), "lervo-ps-"));
  directories.push(bin);
  await writeFile(join(bin, "ps"), `#!/bin/sh\n${script}\n`);
  await chmod(join(bin, "ps"), 0o700);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
}

describe("when a process of this host started (ADR-0717)", () => {
  it("stays the same after the host's zone changes", () => {
    vi.stubEnv("TZ", "Asia/Seoul");
    const before = hostProcessStartedAt(process.pid);
    vi.stubEnv("TZ", "Pacific/Pago_Pago");
    expect(before).not.toBeNull();
    expect(hostProcessStartedAt(process.pid)).toBe(before);
  });

  it("is read in the zone `ps` was asked in, whatever zone this process has", async () => {
    await stubPs(`echo "Sat Dec  5 09:30:00 2026"`);
    vi.stubEnv("TZ", "Asia/Seoul");
    expect(hostProcessStartedAt(process.pid)).toBe("2026-12-05T09:30:00.000Z");
  });

  it.each(["exit 1", "true", "echo soon"])("is unknown when `ps` answers `%s`", async (script) => {
    await stubPs(script);
    expect(hostProcessStartedAt(process.pid)).toBeNull();
  });
});

describe("when several processes of this host started (pli_51f7663a)", () => {
  it("gives each process the start one ask of it gives, and leaves out one that is gone", async () => {
    // The largest number either platform's `ps` takes and that no process of a test host has.
    const gone = 99_998;
    const starts = await hostProcessesStartedAt([process.pid, process.ppid, gone]);
    expect([...starts.keys()].sort()).toEqual([process.pid, process.ppid].sort());
    for (const [pid, started] of starts) expect(started).toBe(hostProcessStartedAt(pid));
  });

  it("asks nothing for no process", async () => {
    await stubPs(`echo "1 Sat Dec  5 09:30:00 2026"`);
    expect((await hostProcessesStartedAt([])).size).toBe(0);
  });

  it.each(["exit 1", "true", "echo soon"])("knows none when `ps` answers `%s`", async (script) => {
    await stubPs(script);
    expect((await hostProcessesStartedAt([process.pid])).size).toBe(0);
  });

  it("lets this process go on while `ps` answers", async () => {
    await stubPs(`sleep 0.3; echo "${process.pid} Sat Dec  5 09:30:00 2026"`);
    let answered = false;
    const asked = hostProcessesStartedAt([process.pid]).then((starts) => {
      answered = true;
      return starts;
    });
    // A blocking ask would have its answer before this process does anything else.
    await new Promise((settle) => setImmediate(settle));
    expect(answered).toBe(false);
    expect((await asked).get(process.pid)).toBe("2026-12-05T09:30:00.000Z");
  });
});

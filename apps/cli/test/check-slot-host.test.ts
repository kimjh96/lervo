import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { hostProcessStartedAt } from "../src/check-slot-host.js";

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

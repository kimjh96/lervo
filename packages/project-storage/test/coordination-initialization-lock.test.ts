import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { acquireInitializationLock } from "../src/coordination-initialization-lock.js";

/** Runs once, just before the lock file that was judged is moved aside. */
const beforeRemoval = vi.hoisted(() => ({ run: null as (() => void) | null }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (...paths: Parameters<typeof actual.rename>) => {
      const run = beforeRemoval.run;
      beforeRemoval.run = null;
      run?.();
      return actual.rename(...paths);
    },
  };
});

const HOUR_MS = 3_600_000;
/** The wait is 15 s: a file this old is waited for only a moment before it is reported. */
const NEARLY_WAITED_OUT_MS = 14_700;
let home = "";
let path = "";

beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-initialization-lock-"));
  path = resolve(home, ".initializing.lock");
});
afterEach(async () => {
  beforeRemoval.run = null;
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

const ago = (ms: number) => new Date(Date.now() - ms);
/** What an earlier version writes: these three fields and no other, or it refuses the file. */
const earlier = (processId: number, createdAt: Date) =>
  `${JSON.stringify({ schemaVersion: 1, processId, createdAt: createdAt.toISOString() })}\n`;
const leave = (content: string, at: Date, name = path) => {
  writeFileSync(name, content, { mode: 0o600 });
  utimesSync(name, at, at);
};
const endedPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const takes = async () => {
  const release = await acquireInitializationLock(home);
  await release();
  // One kernel lock file for the home stays, and nothing else.
  expect(readdirSync(home)).toEqual([".initializing.lock.sqlite"]);
};
const refused = async (code: string) => {
  const failure = await acquireInitializationLock(home).then(
    () => null,
    (error: unknown) => error as Error,
  );
  // A hook that refuses a write shows the remedy in place of the advice to try again.
  expect(failure).toMatchObject({ code, remedy: failure!.message });
  return failure!.message;
};

describe("an initialization lock a crash left", () => {
  it("goes at once when the process of an earlier version's file has ended", async () => {
    leave(earlier(endedPid(), new Date()), new Date());
    await takes();
  });

  it("goes at once when it is this version's, whoever has its process number now", async () => {
    leave(earlier(process.pid, ago(HOUR_MS)), ago(HOUR_MS));
    linkSync(path, `${path}.next`);
    await takes();
  });

  it("goes with the second name when only that is left", async () => {
    leave(earlier(process.pid, ago(HOUR_MS)), ago(HOUR_MS), `${path}.next`);
    await takes();
  });

  it.each([
    ["empty", ""],
    ["damaged", "not-json\n"],
  ])("is reported with its next step when it is %s, and stays", async (_, content) => {
    leave(content, ago(NEARLY_WAITED_OUT_MS));
    const message = await refused("coordination_lock_left");
    expect(message).toContain("a process it does not name");
    expect(message).toContain(`remove ${path} and try again`);
    expect(readFileSync(path, "utf8")).toBe(content);
  });
});

describe("an initialization lock that may be held", () => {
  it("is reported with its holder when it is old and that process runs, and stays", async () => {
    const content = earlier(process.pid, ago(HOUR_MS));
    leave(content, ago(HOUR_MS));
    expect(await refused("coordination_lock_left")).toContain(`held by process ${process.pid}`);
    expect(readFileSync(path, "utf8")).toBe(content);
  });

  it("is reported, not waited for, when it is from later than now", async () => {
    leave(earlier(process.pid, ago(-HOUR_MS)), new Date());
    await refused("coordination_lock_left");
  });

  it("is waited for while it is young", async () => {
    leave(earlier(process.pid, new Date()), new Date());
    const release = setTimeout(() => rmSync(path), 100);
    await takes();
    clearTimeout(release);
  });

  it("is waited for while an earlier version has only just created it", async () => {
    // A file's time has a fraction of a millisecond that the clock does not give.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    leave("", new Date(now));
    utimesSync(path, (now + 0.5) / 1000, (now + 0.5) / 1000);
    setTimeout(() => rmSync(path), 100);
    await takes();
  });

  it("goes back when an earlier version took it between the look and the removal", async () => {
    leave(earlier(endedPid(), ago(HOUR_MS)), ago(HOUR_MS));
    // Written after the one it replaced: Linux gives a new file the inode of the one just removed, so
    // one time for both would make them the same file.
    const later = ago(HOUR_MS / 2);
    const other = earlier(process.pid, later);
    beforeRemoval.run = () => {
      rmSync(path);
      leave(other, later);
    };
    await refused("coordination_lock_left");
    expect(readFileSync(path, "utf8")).toBe(other);
    expect(existsSync(`${path}.aside`)).toBe(false);
  });

  it("goes back when a crash left it aside", async () => {
    const other = earlier(process.pid, ago(HOUR_MS));
    leave(other, ago(HOUR_MS));
    renameSync(path, `${path}.aside`);
    await refused("coordination_lock_left");
    expect(readFileSync(path, "utf8")).toBe(other);
  });

  it("lets one caller in at a time", async () => {
    let inside = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        const release = await acquireInitializationLock(home);
        most = Math.max(most, (inside += 1));
        await new Promise((done) => setTimeout(done, 5));
        inside -= 1;
        await release();
      }),
    );
    expect(most).toBe(1);
  });
});

it("writes the private file earlier versions read, with no field they refuse", async () => {
  const release = await acquireInitializationLock(home);
  const written = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  expect(Object.keys(written)).toEqual(["schemaVersion", "processId", "createdAt"]);
  expect(written).toMatchObject({ schemaVersion: 1, processId: process.pid });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  await release();
});

describe.skipIf(process.platform === "win32")("an unsafe initialization lock", () => {
  it("is refused when others may write it", async () => {
    leave(earlier(endedPid(), ago(HOUR_MS)), ago(HOUR_MS));
    chmodSync(path, 0o666);
    expect(await refused("coordination_home_invalid")).toContain(path);
    expect(existsSync(path)).toBe(true);
  });

  it("is refused when it is a link, and what it points to stays", async () => {
    const target = resolve(home, "elsewhere");
    leave("kept", ago(HOUR_MS), target);
    symlinkSync(target, path);
    await refused("coordination_home_invalid");
    expect(readFileSync(target, "utf8")).toBe("kept");
  });

  it("is refused when it is over the size of any lock file, and stays", async () => {
    // Its process has ended, so only its size keeps it.
    const content = earlier(endedPid(), ago(HOUR_MS)).padEnd(4_097);
    leave(content, ago(HOUR_MS));
    expect(await refused("coordination_home_invalid")).toContain(path);
    expect(readFileSync(path, "utf8")).toBe(content);
  });

  it("is refused when it is a folder, and stays", async () => {
    mkdirSync(path, { mode: 0o700 });
    expect(await refused("coordination_home_invalid")).toContain(path);
    expect(lstatSync(path).isDirectory()).toBe(true);
  });

  it("is refused at once when it is a pipe nobody writes, and stays", async () => {
    expect(spawnSync("mkfifo", ["-m", "600", path]).status).toBe(0);
    expect(await refused("coordination_home_invalid")).toContain(path);
    expect(lstatSync(path).isFIFO()).toBe(true);
  });

  it("is refused when it is a socket, and stays", async () => {
    // A socket's path has a short limit, so it is made under a short name and moved.
    const made = resolve(home, "s");
    const server = await new Promise<Server>((listening) => {
      const created = createServer().listen(made, () => listening(created));
    });
    try {
      renameSync(made, path);
      expect(await refused("coordination_home_invalid")).toContain(path);
      expect(lstatSync(path).isSocket()).toBe(true);
    } finally {
      await new Promise((closed) => server.close(closed));
    }
  });

  // The superuser can read a file whatever its mode says.
  it.skipIf(process.getuid?.() === 0)("is refused when it may not be read, and stays", async () => {
    leave(earlier(endedPid(), ago(HOUR_MS)), ago(HOUR_MS));
    chmodSync(path, 0o000);
    expect(await refused("coordination_home_invalid")).toContain(path);
    expect(existsSync(path)).toBe(true);
  });
});

import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  appendFile,
  cp,
  mkdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { listConversationWorkspaceGenerations } from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome } from "@lervo/project-storage";

import { hostedLaunchRecordsPath, type HostedLaunchRecord } from "../src/hosted-launch-records.js";
import { boundHostRestingOutput } from "../src/resting-output-host.js";
import { isGone, lookAgain, lookAtLinks, lookAtOutput } from "../src/worktree-use.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

const TAG = "Signature: 8a477f597d28d172789f06886806bc55\n";
/** Everything at rest goes, and nothing needs to have rested. */
const ALL = { boundBytes: 0, restMs: 0 };

const stands = (...path: string[]) =>
  access(resolve(...path)).then(
    () => true,
    () => false,
  );

async function output(directory: string, tag: boolean): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, "built"), "x".repeat(10_000));
  if (tag) await writeFile(resolve(directory, "CACHEDIR.TAG"), TAG);
}

const HOUR_MS = 60 * 60 * 1000;
const touch = (path: string) => utimes(path, new Date(), new Date());
const gitFile = async (worktree: string, name: string) =>
  resolve(await git(worktree, "rev-parse", "--absolute-git-dir"), name);

/** What an installer makes: whoever works with it only reads it. */
async function installed(directory: string): Promise<void> {
  await output(directory, true);
  await writeFile(resolve(directory, "pyvenv.cfg"), "home = /usr/bin\n");
}

/** A process of someone else's, until `work` ends. */
async function during(
  { script = "setInterval(() => {}, 1000)", cwd = "/", args = [] as string[], env = {} },
  work: () => Promise<void>,
): Promise<void> {
  const other = spawn(process.execPath, ["-e", `${script}; console.log("ready")`, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(other.stdout, "data");
  try {
    await work();
  } finally {
    other.kill();
    await once(other, "exit");
  }
}

let fixture: ClaimFixture;
beforeEach(async () => {
  fixture = await claimFixture();
  // Shared by every worktree of the repository.
  await appendFile(resolve(fixture.repository, ".git/info/exclude"), "/out*/\n/copies/\n");
});
afterEach(async () => {
  vi.useRealTimers();
  await fixture.cleanup();
});

it("clears only marked output, in Lervo's worktrees and those made inside them", async () => {
  const { repository, first } = fixture;
  const copy = resolve(first.worktree, "copies/task");
  const gone = resolve(first.worktree, "copies/gone");
  await git(first.worktree, "worktree", "add", "--detach", copy);
  await git(first.worktree, "worktree", "add", "--detach", gone);
  await git(first.worktree, "worktree", "lock", gone);
  await rm(gone, { recursive: true });
  await output(resolve(first.worktree, "out-marked"), true);
  await output(resolve(first.worktree, "out-plain"), false);
  await output(resolve(first.worktree, "untracked"), true);
  await output(resolve(copy, "out-marked"), true);
  await writeFile(resolve(copy, "note.txt"), "only here");
  // The owner's own checkout is not a place of an agent.
  await output(resolve(repository, "out-marked"), true);
  await output(resolve(first.worktree, "out-holds"), true);
  await git(first.worktree, "init", "-q", resolve(first.worktree, "out-holds/repo"));

  const outcome = await boundHostRestingOutput(ALL);

  expect(outcome).toMatchObject({ after: 0, cleared: 2, inUse: 0, unread: 0, failed: 0 });
  expect(outcome.before).toBeGreaterThan(0);
  expect(await stands(first.worktree, "out-marked")).toBe(false);
  expect(await stands(copy, "out-marked")).toBe(false);
  for (const kept of [
    [first.worktree, "out-plain/built"],
    [first.worktree, "untracked/built"],
    [first.worktree, "out-holds/built"],
    [copy, "note.txt"],
    [repository, "out-marked/built"],
  ])
    expect(await stands(...kept), kept.join("/")).toBe(true);
  const own = await git(first.worktree, "rev-parse", "--absolute-git-dir");
  expect(await stands(own, "lervo-cleared-output")).toBe(false);
}, 60_000);

it("touches nothing outside registered worktrees, also in a copy that names one as its own", async () => {
  const { repository, first } = fixture;
  await output(resolve(first.worktree, "out-marked"), true);
  const elsewhere = resolve(repository, "../elsewhere");
  const clone = resolve(elsewhere, "clone");
  const copy = resolve(elsewhere, "copy");
  await mkdir(elsewhere);
  await git(repository, "clone", "-q", repository, clone);
  await appendFile(resolve(clone, ".git/info/exclude"), "/out*/\n");
  await output(resolve(clone, "out-marked"), true);
  await writeFile(resolve(clone, "note.txt"), "only here");
  // Its `.git` file leads to the Git directory of the worktree it was copied from.
  await cp(first.worktree, copy, { recursive: true });
  await writeFile(resolve(copy, "note.txt"), "only here");
  await output(resolve(elsewhere, "target"), true);

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 1, unread: 0, failed: 0 });

  expect(await stands(first.worktree, "out-marked")).toBe(false);
  for (const kept of [
    "clone/note.txt",
    "clone/out-marked/built",
    "copy/note.txt",
    "copy/out-marked/built",
    "target/built",
  ])
    expect(await stands(elsewhere, kept), kept).toBe(true);
}, 60_000);

it("clears built output of a place a process works in, and leaves what was installed there", async () => {
  const { first, second } = fixture;
  for (const { worktree } of [first, second]) {
    await output(resolve(worktree, "out-built"), true);
    await installed(resolve(worktree, "out-installed"));
  }
  await mkdir(resolve(first.worktree, "packages"), { recursive: true });
  // Nobody works in this one, only in the place around it.
  const inner = resolve(first.worktree, "copies/task");
  await git(first.worktree, "worktree", "add", "--detach", inner);
  await installed(resolve(inner, "out-installed"));
  await during({ cwd: resolve(first.worktree, "packages") }, async () => {
    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 4, inUse: 1, unread: 0 });
  });
  expect(await stands(inner, "out-installed")).toBe(false);
  expect(await stands(first.worktree, "out-built")).toBe(false);
  expect(await stands(first.worktree, "out-installed/built")).toBe(true);
  expect(await stands(second.worktree, "out-built")).toBe(false);
  expect(await stands(second.worktree, "out-installed")).toBe(false);
}, 60_000);

it("leaves built output a process works in, or holds a file of open", async () => {
  const { first, second } = fixture;
  for (const { worktree } of [first, second]) await output(resolve(worktree, "out/deep"), true);
  for (const { worktree } of [first, second])
    await writeFile(resolve(worktree, "out/CACHEDIR.TAG"), TAG);
  const open = {
    // Its arguments alone do not name the file.
    script: 'require("fs").openSync(atob(process.argv[1])); setInterval(() => {}, 1000)',
    args: [btoa(resolve(second.worktree, "out/deep/built"))],
  };
  await during({ cwd: resolve(first.worktree, "out/deep") }, () =>
    during(open, async () => {
      expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, inUse: 2 });
    }),
  );
  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 2, inUse: 0 });
}, 60_000);

/** Two worktrees inside a place; the second reaches what was installed in the first by a link. */
async function sharing(): Promise<{ owner: string; user: string }> {
  const { first } = fixture;
  const [owner, user] = ["copies/owner", "copies/user"].map((path) =>
    resolve(first.worktree, path),
  ) as [string, string];
  for (const path of [owner, user]) await git(first.worktree, "worktree", "add", "--detach", path);
  await installed(resolve(owner, "out-installed"));
  await symlink(resolve(owner, "out-installed"), resolve(user, "out-link"));
  return { owner, user };
}

it.each([
  ["ignores", "/out*\n"],
  ["does not ignore", ""],
])(
  "leaves what a worktree in use reaches through a link that Git %s",
  async (_, ignore) => {
    await appendFile(resolve(fixture.repository, ".git/info/exclude"), ignore);
    const { owner, user } = await sharing();
    await during({ cwd: user }, async () => {
      expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, inUse: 1, unread: 0 });
    });
    expect(await stands(owner, "out-installed/built")).toBe(true);
    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 1, inUse: 0 });
  },
  60_000,
);

it("leaves what a recently used worktree reaches through a link, also the owner's checkout", async () => {
  const { repository } = fixture;
  const { owner, user } = await sharing();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * HOUR_MS });
  const LATER = { boundBytes: 0, restMs: HOUR_MS };
  await touch(await gitFile(user, "index"));
  expect(await boundHostRestingOutput(LATER)).toMatchObject({ cleared: 0, recent: 1 });

  await rm(resolve(user, "out-link"));
  await symlink(resolve(owner, "out-installed"), resolve(repository, "out-link"));
  await touch(resolve(repository, ".git/index"));
  expect(await boundHostRestingOutput(LATER)).toMatchObject({ cleared: 0, recent: 1 });
  expect(await stands(owner, "out-installed/built")).toBe(true);
}, 60_000);

it("keeps what is installed beside a worktree that stands and does not read, and says which", async () => {
  const { owner, user } = await sharing();
  await writeFile(resolve(user, ".git"), "gitdir: /nowhere\n");
  const outcome = await boundHostRestingOutput(ALL);
  expect(outcome.unreadWorktrees).toEqual([{ worktree: user, reason: expect.any(String) }]);
  expect(await stands(owner, "out-installed/built")).toBe(true);

  expect(await isGone(user)).toBe(false);
  await rm(user, { recursive: true });
  expect(await isGone(user)).toBe(true);
}, 60_000);

it("sees at the second look what a linking worktree did since the first, and a mark that went", async () => {
  const { owner, user } = await sharing();
  const { outputs, use } = await lookAtOutput(owner, 0);
  const linked = await lookAtLinks(user);
  expect(linked.leadsTo).toEqual([resolve(owner, "out-installed")]);
  const found = { ...outputs[0]!, uses: [use, linked.use] };
  expect(await lookAgain(found)).toEqual(found.uses);

  // A whole second: Linux cuts a written time to microseconds, so another one can read back earlier.
  const later = new Date(Math.ceil((linked.use.at + HOUR_MS) / 1000) * 1000);
  await utimes(await gitFile(user, "index"), later, later);
  expect(await lookAgain(found)).toEqual([use, { directory: user, at: later.getTime() }]);

  await rm(resolve(owner, "out-installed/CACHEDIR.TAG"));
  expect(await lookAgain(found)).toBeNull();
}, 60_000);

/** How a process outside a worktree shows that it runs from an environment inside. */
const STARTED: readonly [string, string, (environment: string, place: string) => object][] = [
  ["a path in its arguments", "plain", (path) => ({ args: [`${path}/bin/python`] })],
  // In pieces among the words, and with letters outside ASCII.
  ["a path of several words", "두 낱말", (path) => ({ args: [`${path}/bin/python`] })],
  [
    "a path from where it works",
    "plain",
    (path, cwd) => ({ cwd, args: ["--", `--python=${path.slice(cwd.length + 1)}/bin/python`] }),
  ],
  ["an environment its shell activated", "plain", (path) => ({ env: { VIRTUAL_ENV: path } })],
];

it.each(STARTED)(
  "leaves what was installed where a process was started with %s",
  async (_, name, how) => {
    const { worktree } = fixture.first;
    const inner = resolve(worktree, "copies", name);
    await git(worktree, "worktree", "add", "--detach", inner);
    await installed(resolve(inner, "out-installed"));
    await during(how(resolve(inner, "out-installed"), worktree), async () => {
      expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, inUse: 1 });
    });
    expect(await stands(inner, "out-installed/built")).toBe(true);
    expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 1, inUse: 0 });
  },
  60_000,
);

it("leaves a place used within the rest time", async () => {
  const { worktree } = fixture.first;
  await output(resolve(worktree, "out-built"), true);
  await installed(resolve(worktree, "out-installed"));
  expect(await boundHostRestingOutput({ boundBytes: 0, restMs: 60_000 })).toMatchObject({
    cleared: 0,
    recent: 2,
  });
}, 60_000);

it("leaves a directory reached through a link, and only copies beside tracked files", async () => {
  const { repository, first } = fixture;
  await appendFile(resolve(repository, ".git/info/exclude"), "/cache\n");
  const live = resolve(repository, "../live");
  await output(live, true);
  await symlink(live, resolve(first.worktree, "cache"));
  await output(resolve(first.worktree, "out-part"), true);
  await git(first.worktree, "add", "-f", "out-part/built");
  await writeFile(resolve(first.worktree, "out-part/only-copy.txt"), "only here");

  expect(await boundHostRestingOutput(ALL)).toMatchObject({ before: 0, cleared: 0, failed: 0 });
  expect(await stands(live, "built")).toBe(true);
  expect(await stands(first.worktree, "out-part/only-copy.txt")).toBe(true);
}, 60_000);

async function editLaunchRecords(
  edit: (records: HostedLaunchRecord[]) => readonly unknown[],
): Promise<void> {
  const path = hostedLaunchRecordsPath();
  const file = JSON.parse(await readFile(path, "utf8")) as { records: HostedLaunchRecord[] };
  await writeFile(path, JSON.stringify({ ...file, records: edit(file.records) }), { mode: 0o600 });
}

/** A line of the `HEAD` log that a move at `at` leaves. */
const move = async ({ first }: ClaimFixture, at: number) =>
  appendFile(
    await gitFile(first.worktree, "logs/HEAD"),
    `${"0".repeat(40)} ${"1".repeat(40)} A <a@b> ${Math.floor(at / 1000)} +0900\tcommit: x\n`,
  );

/** Each sign that something used the first conversation's worktree, made to say "now". */
const SIGNS: readonly [string, (fixture: ClaimFixture) => Promise<void>][] = [
  [
    "a session prepared in it",
    ({ first }) =>
      editLaunchRecords((records) =>
        records.map((record) =>
          record.workspaceId === first.workspaceId
            ? { ...record, preparedAt: new Date().toISOString() }
            : record,
        ),
      ),
  ],
  [
    "a change of its coordination record",
    async ({ repository, first }) => {
      const { workspaces } = await resolveRepositoryCoordinationHome(repository);
      const own = await listConversationWorkspaceGenerations(repository, first.workspaceId);
      for (const record of own)
        await writeFile(
          resolve(workspaces, `${record.workspaceId}.json`),
          JSON.stringify({ ...record, updatedAt: new Date().toISOString() }),
          { mode: 0o600 },
        );
    },
  ],
  ["a write of its Git index", async ({ first }) => touch(await gitFile(first.worktree, "index"))],
  ["a move of its HEAD", (fixture) => move(fixture, Date.now())],
  [
    "a write at the top of another marked directory",
    ({ first }) => touch(resolve(first.worktree, "out-built/built")),
  ],
];

it.each(SIGNS)(
  "takes %s alone as use of what was installed in the place",
  async (_sign, use) => {
    const { first, second } = fixture;
    await output(resolve(first.worktree, "out-built"), true);
    for (const { worktree } of [first, second]) await installed(resolve(worktree, "out-installed"));
    // Every sign of both places is two hours old from here on, except the one `use` makes.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * HOUR_MS });
    await use(fixture);

    const outcome = await boundHostRestingOutput({ boundBytes: 0, restMs: HOUR_MS });
    expect(outcome).toMatchObject({ inUse: 0, unread: 0, failed: 0 });
    expect(outcome.recent).toBeGreaterThan(0);
    expect(await stands(first.worktree, "out-installed/built")).toBe(true);
    expect(await stands(second.worktree, "out-installed")).toBe(false);
  },
  60_000,
);

/** What says nothing of use, though it looks new. */
const NO_SIGNS: readonly [string, (fixture: ClaimFixture) => Promise<void>][] = [
  [
    "Git rewriting the log of HEAD",
    async ({ first }) => touch(await gitFile(first.worktree, "logs/HEAD")),
  ],
  ["an old line in the log of HEAD", (fixture) => move(fixture, Date.now() - 2 * HOUR_MS)],
];

it.each(NO_SIGNS)(
  "does not take %s for use",
  async (_sign, look) => {
    const { first } = fixture;
    await installed(resolve(first.worktree, "out-installed"));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * HOUR_MS });
    await look(fixture);
    expect(await boundHostRestingOutput({ boundBytes: 0, restMs: HOUR_MS })).toMatchObject({
      cleared: 1,
      recent: 0,
    });
  },
  60_000,
);

it("judges built output by its own changes, however deep and whatever time they carry", async () => {
  const { first, second } = fixture;
  for (const { worktree } of [first, second]) {
    await output(resolve(worktree, "out"), true);
    await mkdir(resolve(worktree, "out/deep/deeper"), { recursive: true });
  }
  // The clock goes back instead, because no test can set the time of a change.
  const now = Date.now();
  await new Promise((done) => setTimeout(done, 1_500));
  const copied = resolve(first.worktree, "out/deep/deeper/copied");
  await writeFile(copied, "x");
  for (const path of [copied, resolve(copied, "..")]) await utimes(path, new Date(0), new Date(0));
  for (const { worktree } of [first, second]) await touch(await gitFile(worktree, "index"));

  vi.useFakeTimers({ toFake: ["Date"], now: now + HOUR_MS + 1_000 });
  expect(await boundHostRestingOutput({ boundBytes: 0, restMs: HOUR_MS })).toMatchObject({
    cleared: 1,
    recent: 1,
  });
  expect(await stands(copied)).toBe(true);
  expect(await stands(second.worktree, "out")).toBe(false);
}, 60_000);

it("clears nothing of a worktree whose log of HEAD does not read", async () => {
  const { worktree } = fixture.first;
  await installed(resolve(worktree, "out-installed"));
  const log = await gitFile(worktree, "logs/HEAD");
  await rm(log);
  // A link to itself does not open, whoever asks.
  await symlink(log, log);
  expect(await boundHostRestingOutput(ALL)).toMatchObject({ cleared: 0, unread: 1 });
}, 60_000);

it("clears nothing on this host while one launch record is damaged", async () => {
  const { first, second } = fixture;
  await output(resolve(first.worktree, "out-marked"), true);
  await output(resolve(second.worktree, "out-marked"), true);
  await editLaunchRecords((records) => [...records, { workspaceId: first.workspaceId }]);

  await expect(boundHostRestingOutput(ALL)).rejects.toThrow(
    "The launch records could not be read.",
  );
  expect(await stands(first.worktree, "out-marked/built")).toBe(true);
  expect(await stands(second.worktree, "out-marked/built")).toBe(true);
}, 60_000);

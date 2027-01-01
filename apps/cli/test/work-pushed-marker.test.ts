import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  ownerWrote,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  NOTHING_LANDED,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  claimPushedHeads,
  gitPushReached,
  type PushReached,
  sessionPushes,
  turnPushesUnknownLine,
  type TurnPushesUnread,
} from "../src/work-pushed-marker.js";
import { saveTurnEnd, type TurnAt } from "../src/work-room-turn-end.js";

// ADR-0789, ADR-0795: the heads Lervo's pre-push hook names are claimed by the turn's end in that
// checkout, kept when Git says the push reached its remote, kept with the record the turn was for,
// and removed only once that is written. These checkouts are not Git's, so Git's answer is given.
const at = "2026-12-08T12:00:00.000Z";
/** The time the hook writes, in whole UTC seconds. */
const pushedAt = "2026-12-08T12:00:00Z";
const party = (agentId: string): WorkAgent => ({ kind: "agent", agentId, workspaceId: "wsp_room" });
const yuna = party("agt_yuna");
const juno = party("agt_juno");
const root = `pli_${"f".repeat(24)}`;
const itemId = `pli_${"1".padStart(24, "0")}`;
const [a, b, c, d] = ["a", "b", "c", "d"].map((hex) => hex.repeat(40)) as [
  string,
  string,
  string,
  string,
];
const ref = "refs/heads/juno/work";
/** Git says every push reached its remote. */
const reached: PushReached = async () => true;
const commits = async (top: string, answer: PushReached = reached) =>
  (await claimPushedHeads(top, answer))?.heads.map(({ commit }) => commit);

const execute = promisify(execFile);
const checkouts: string[] = [];
afterEach(async () => {
  await Promise.all(checkouts.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** A checkout whose Git directory holds a pushed-heads marker with `lines`. */
async function checkout(lines: readonly string[]) {
  const top = await mkdtemp(join(tmpdir(), "lervo-pushed-"));
  checkouts.push(top);
  const lervo = join(top, ".git", "lervo");
  await mkdir(lervo, { recursive: true });
  if (lines.length > 0) await writeFile(join(lervo, "pushed"), `${lines.join("\n")}\n`);
  return { top, lervo };
}

describe("the pushed-heads marker (ADR-0789)", () => {
  it("reads each branch head once and leaves a line appended after the claim", async () => {
    const { top, lervo } = await checkout([
      `${a} ${ref} ${pushedAt} origin`,
      `${a} ${ref} ${pushedAt} origin`,
      `${b} refs/tags/v1.0.0 ${pushedAt} origin`,
      `${"0".repeat(39)} refs/heads/short ${pushedAt} origin`,
      "not a head",
      `${b} refs/heads/juno/other ${pushedAt}`,
    ]);
    const claimed = await claimPushedHeads(top, reached);
    expect(claimed?.heads).toEqual([
      { commit: a, ref },
      { commit: b, ref: "refs/heads/juno/other" },
    ]);
    // The hook appends while the turn's end writes: that line starts a new marker.
    await appendFile(join(lervo, "pushed"), `${b} refs/heads/juno/later ${pushedAt} origin\n`);
    await claimed?.release();
    expect(await readdir(lervo)).toEqual(["pushed"]);
    expect((await claimPushedHeads(top, reached))?.heads).toEqual([
      { commit: b, ref: "refs/heads/juno/later" },
    ]);
  });

  it("asks Git about each line with its remote, a v3 line's being origin", async () => {
    const { top } = await checkout([
      `${a} ${ref} ${pushedAt} fork`,
      `${b} ${ref} ${pushedAt}`,
      `${a} ${ref} ${pushedAt} fork`,
    ]);
    const asked: string[] = [];
    const answer: PushReached = async (_directory, line) => {
      asked.push(`${line.commit.slice(0, 1)} ${line.remote}`);
      return true;
    };
    await claimPushedHeads(top, answer);
    expect(asked).toEqual(["a fork", "b origin"]);
  });

  it("keeps only the heads whose push reached the remote, and removes the rest with them", async () => {
    // `a` was sent with `--dry-run`, or the remote refused it; `b` reached it.
    const { top, lervo } = await checkout([
      `${a} ${ref} ${pushedAt} origin`,
      `${b} ${ref} ${pushedAt} origin`,
    ]);
    const claimed = await claimPushedHeads(top, async (_directory, line) => line.commit === b);
    expect(claimed?.heads).toEqual([{ commit: b, ref }]);
    await claimed?.release();
    expect(await readdir(lervo)).toEqual([]);
  });

  it("keeps and releases nothing while Git cannot say, so the next end checks again", async () => {
    const { top, lervo } = await checkout([
      `${a} ${ref} ${pushedAt} origin`,
      `${b} ${ref} ${pushedAt} origin`,
    ]);
    const unsure = await claimPushedHeads(top, async (_directory, line) =>
      line.commit === a ? null : true,
    );
    expect(unsure?.heads).toEqual([]);
    await unsure?.release();
    expect(await readdir(lervo)).toHaveLength(1);
    expect(await commits(top)).toEqual([a, b]);
  });

  it("reads claims in the order they were claimed, whatever time a line names", async () => {
    // Two ends claimed and stopped, the earlier one under the larger process ID; the marker came
    // last. The times the hook wrote run backwards and play no part.
    const { top, lervo } = await checkout([
      `${d} ${ref} 2026-12-08T09:00:00Z origin`,
      `${a} ${ref} ${pushedAt} origin`,
    ]);
    await writeFile(
      join(lervo, `pushed.1765188000000.9.${"f".repeat(16)}`),
      `${a} ${ref} 2026-12-08T11:00:00Z origin\n${b} ${ref} 2026-12-08T11:00:00Z origin\n`,
    );
    await writeFile(
      join(lervo, `pushed.1765188000001.1.${"0".repeat(16)}`),
      `${c} ${ref} 2026-12-08T10:00:00Z origin\n`,
    );
    await writeFile(join(lervo, "pushed.lock"), `${c} ${ref} ${pushedAt} origin\n`);
    const claimed = await claimPushedHeads(top, reached);
    // `a`, pushed again with `d`, counts at that latest push; a file not of the marker is not read.
    expect(claimed?.heads.map(({ commit }) => commit)).toEqual([b, c, d, a]);
    await claimed?.release();
    expect(await readdir(lervo)).toEqual(["pushed.lock"]);
  });

  it("reads the later of two claims left within one second as the newer (ADR-0795)", async () => {
    // End 1 (pid 9) claimed `a` and was refused; `b` was pushed after, and end 2 (pid 10) claimed it
    // and was refused too, all in one second. Before ADR-0795 claims carried no place.
    const old = await checkout([]);
    await writeFile(join(old.lervo, `pushed.9.${"f".repeat(16)}`), `${a} ${ref} ${pushedAt}\n`);
    await writeFile(join(old.lervo, `pushed.10.${"0".repeat(16)}`), `${b} ${ref} ${pushedAt}\n`);
    const second = new Date(pushedAt);
    await utimes(join(old.lervo, `pushed.9.${"f".repeat(16)}`), second, second);
    await utimes(
      join(old.lervo, `pushed.10.${"0".repeat(16)}`),
      second,
      new Date(second.getTime() + 1),
    );
    expect(await commits(old.top)).toEqual([a, b]);
    // A claim with a place reads after every claim without one, and by its place.
    const placed = await checkout([`${d} ${ref} ${pushedAt} origin`]);
    await writeFile(
      join(placed.lervo, `pushed.1765195200001.1.${"0".repeat(16)}`),
      `${c} ${ref} ${pushedAt} origin\n`,
    );
    await writeFile(
      join(placed.lervo, `pushed.1765195200000.9.${"f".repeat(16)}`),
      `${b} ${ref} ${pushedAt} origin\n`,
    );
    await writeFile(join(placed.lervo, `pushed.7.${"f".repeat(16)}`), `${a} ${ref} ${pushedAt}\n`);
    expect(await commits(placed.top)).toEqual([a, b, c, d]);
  });

  it("claims the marker after a claim left with a place still to come", async () => {
    // A stopped end's clock ran ahead: this claim still reads after it.
    const { top, lervo } = await checkout([`${b} ${ref} ${pushedAt} origin`]);
    await writeFile(
      join(lervo, `pushed.9999999999999.9.${"f".repeat(16)}`),
      `${a} ${ref} ${pushedAt} origin\n`,
    );
    const claimed = await claimPushedHeads(top, reached);
    expect(claimed?.heads.map(({ commit }) => commit)).toEqual([a, b]);
    expect(await readdir(lervo)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^pushed\.10000000000000\.\d+\.[a-f0-9]{16}$/u),
      ]),
    );
    expect(await commits(top)).toEqual([a, b]);
  });

  it("skips a line whose time is not the hook's, or that has no time", async () => {
    const { top } = await checkout([`${a} ${ref} ${at} origin`]);
    expect((await claimPushedHeads(top, reached))?.heads).toEqual([]);
    const timed = await checkout([
      `${a} refs/heads/juno/one`,
      `${b} refs/heads/juno/two ${pushedAt}`,
    ]);
    expect((await claimPushedHeads(timed.top, reached))?.heads).toEqual([
      { commit: b, ref: "refs/heads/juno/two" },
    ]);
  });

  it("is nothing outside Git and keeps nothing from an oversized marker", async () => {
    const outside = await mkdtemp(join(tmpdir(), "lervo-pushed-none-"));
    checkouts.push(outside);
    expect(await claimPushedHeads(outside, reached)).toBeNull();
    const { top } = await checkout([`${a} refs/heads/big ${pushedAt}`.padEnd(70 * 1024, " ")]);
    expect((await claimPushedHeads(top, reached))?.heads).toEqual([]);
  });

  it("reads a marker of exactly 64 KiB, and not one byte more", async () => {
    const line = `${a} ${ref} ${pushedAt} origin`;
    // The trailing newline the checkout adds makes the file 64 KiB exactly.
    const exact = await checkout([line.padEnd(64 * 1024 - 1, " ")]);
    expect(await commits(exact.top)).toEqual([a]);
    const over = await checkout([line.padEnd(64 * 1024, " ")]);
    expect(await commits(over.top)).toEqual([]);
  });

  it("reads nothing through a marker that is a link to a file", async () => {
    const { top, lervo } = await checkout([]);
    const elsewhere = join(top, "elsewhere");
    await writeFile(elsewhere, `${a} ${ref} ${pushedAt} origin\n`);
    await symlink(elsewhere, join(lervo, "pushed"));
    expect(await commits(top)).toEqual([]);
  });
});

describe("Git's answer to whether a push reached its remote (ADR-0795)", () => {
  const git = (top: string, ...arguments_: string[]) =>
    execute("git", [
      "-C",
      top,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      ...arguments_,
    ]);

  /** A checkout with one commit that no remote-tracking ref holds yet. */
  async function repository() {
    const top = await mkdtemp(join(tmpdir(), "lervo-pushed-git-"));
    checkouts.push(top);
    await git(top, "init", "-q", "-b", "main");
    await git(top, "commit", "-q", "--allow-empty", "-m", "one");
    const head = (await git(top, "rev-parse", "HEAD")).stdout.trim();
    return { top, line: { commit: head, ref, remote: "origin" } };
  }

  it("counts a branch deleted after its merge by the default branch holding its head", async () => {
    const { top, line } = await repository();
    expect(await gitPushReached(top, line)).toBe(false);
    // The branch's tracking ref is gone; origin/main, as last fetched, holds the merged head.
    await git(top, "update-ref", "refs/remotes/origin/main", line.commit);
    expect(await gitPushReached(top, line)).toBe(true);
  }, 30_000);

  it("says no for a commit the checkout does not have, which it never pushed", async () => {
    const { top, line } = await repository();
    expect(await gitPushReached(top, { ...line, commit: "e".repeat(40) })).toBe(false);
  }, 30_000);

  it("cannot say when Git cannot run, so the next end asks again", async () => {
    const { top, line } = await repository();
    vi.stubEnv("PATH", "");
    try {
      expect(await gitPushReached(top, line)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30_000);
});

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Juno holds `itemId`, which Yuna gave it, and its turn for it ends in `top`. */
function room(top: string, refuse = false) {
  let ledger = apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: yuna,
      itemId: root,
      title: "O",
      startsTurn: true,
      now: at,
    }),
  );
  const input = { itemId, by: yuna, to: juno, parentId: root, title: "Work", doneWhen: "done" };
  ledger = apply(ledger, assignWork(ledger, { ...input, after: [], now: at }));
  const claims: string[] = [];
  const ports = {
    ledger: async () => ledger,
    move: async (_root: string, decide: (current: WorkLedger) => WorkMove): Promise<WorkMove> => {
      const move = decide(ledger);
      if (refuse) return { ok: false, code: "work_unknown", itemId, involves: [] };
      if (move.ok) ledger = foldWorkLedger(move.events, ledger);
      return move;
    },
    changedFiles: async () => false,
    landed: async () => ({ landed: NOTHING_LANDED, misses: new Map() }),
    pushed: async (sessionId: string) => {
      claims.push(sessionId);
      return claimPushedHeads(top, reached);
    },
    mentioned: () => undefined,
    sessionDigest: async () => null,
  };
  const turnAt: TurnAt = {
    root: top,
    sessionId: "ses_juno",
    agent: juno,
    team: [],
    turn: { itemId, shown: [], startedMs: 0 },
  };
  return { ports, turnAt, claims, ledger: () => ledger };
}

const ended = { end: { kind: "normal" as const }, text: null, said: [] };

describe("a turn's end that keeps its pushed heads (ADR-0789)", () => {
  it("keeps them with the record the turn was for and removes the marker", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt, ledger } = room(top);
    await saveTurnEnd(ports, turnAt, ended, "whole");
    expect(ledger().pushed.get(itemId)?.heads).toEqual([
      { commit: a, ref: "refs/heads/juno/work" },
    ]);
    expect(await readdir(lervo)).toEqual([]);
  });

  it("keeps the pushed heads for their checks, and the marker when it could not (ADR-0896)", async () => {
    const { top, lervo } = await checkout([`${a} ${ref} ${pushedAt}`]);
    const { ports, turnAt } = room(top);
    const failure = new Error("disk full");
    const unread: TurnPushesUnread[] = [];
    const keepPushed = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    const keeping = {
      ...ports,
      keepPushed,
      pushesUnknown: (each: TurnPushesUnread) => unread.push(each),
    };
    await saveTurnEnd(keeping, turnAt, ended, "whole");
    expect(unread.map(({ error }) => error)).toEqual([failure]);
    expect(await readdir(lervo)).toHaveLength(1);
    await saveTurnEnd(keeping, turnAt, ended, "whole");
    expect(keepPushed).toHaveBeenLastCalledWith(top, { agent: juno, heads: [{ commit: a, ref }] });
    expect(await readdir(lervo)).toEqual([]);
  });

  it("leaves the marker to the held part when only the names are saved", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt, claims, ledger } = room(top);
    await saveTurnEnd(ports, turnAt, ended, "names");
    expect(claims).toEqual([]);
    expect(ledger().pushed.get(itemId)).toBeUndefined();
    expect(await readdir(lervo)).toEqual(["pushed"]);
    await saveTurnEnd(ports, turnAt, ended, "held", { earlier: [], since: at });
    expect(ledger().pushed.get(itemId)?.heads).toHaveLength(1);
  });

  it("keeps the marker for the next end when the end is not written", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt } = room(top, true);
    await saveTurnEnd(ports, turnAt, ended, "whole");
    const left = await readdir(lervo);
    expect(left).toHaveLength(1);
    expect((await claimPushedHeads(top, reached))?.heads).toEqual([
      { commit: a, ref: "refs/heads/juno/work" },
    ]);
  });
});

/** Lets every file in `lervo` be read again after a test made it unreadable. */
async function readable(lervo: string) {
  for (const name of await readdir(lervo)) await chmod(join(lervo, name), 0o644);
}

describe("a pushed-heads read that fails (pli_9fdc9c26)", () => {
  it("rejects with the session's failed checkout lookup, and is nothing without a checkout", async () => {
    const { top, lervo } = await checkout([`${a} ${ref} ${pushedAt} origin`]);
    const failure = Object.assign(new Error("registry"), { code: "EACCES" });
    const lookups: string[] = [];
    const failing = async (sessionId: string) => {
      lookups.push(sessionId);
      throw failure;
    };
    await expect(sessionPushes(failing, "ses_juno", reached)).rejects.toBe(failure);
    expect(lookups).toEqual(["ses_juno"]);
    expect(await sessionPushes(async () => null, "ses_juno", reached)).toBeNull();
    expect(await readdir(lervo)).toEqual(["pushed"]);
    const claimed = await sessionPushes(async () => top, "ses_juno", reached);
    expect(claimed?.heads).toEqual([{ commit: a, ref }]);
  });

  it("rejects on a marker it could not read, and releases nothing then", async () => {
    const { top, lervo } = await checkout([`${a} ${ref} ${pushedAt} origin`]);
    await chmod(join(lervo, "pushed"), 0o000);
    await expect(claimPushedHeads(top, reached)).rejects.toMatchObject({ code: "EACCES" });
    expect(await readdir(lervo)).toHaveLength(1);
    await readable(lervo);
    expect(await commits(top)).toEqual([a]);
    expect(await readdir(lervo)).toHaveLength(1);
  });
});

describe("a turn's end whose pushed heads could not be read (pli_9fdc9c26)", () => {
  it("logs the failure with its error and keeps the marker for the next end", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt, ledger } = room(top);
    const failure = Object.assign(new Error("registry"), { code: "ENOENT" });
    const unread: TurnPushesUnread[] = [];
    const written: boolean[] = [];
    const failing = {
      ...ports,
      move: async (top: string, decide: (current: WorkLedger) => WorkMove) => {
        const move = await ports.move(top, decide);
        written.push(move.ok);
        return move;
      },
      pushed: async () => Promise.reject(failure),
      pushesUnknown: (each: TurnPushesUnread) => unread.push(each),
    };
    await saveTurnEnd(failing, turnAt, ended, "whole");
    expect(unread).toEqual([{ itemId, agentId: "agt_juno", session: null, error: failure }]);
    expect(ledger().pushed.get(itemId)).toBeUndefined();
    expect(written).toEqual([true]);
    expect(await readdir(lervo)).toEqual(["pushed"]);
    await saveTurnEnd(ports, turnAt, ended, "whole");
    expect(ledger().pushed.get(itemId)?.heads).toEqual([{ commit: a, ref }]);
  });

  it("logs a marker it could not read and keeps it for the next end", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt, ledger } = room(top);
    const unread: TurnPushesUnread[] = [];
    const logging = { ...ports, pushesUnknown: (each: TurnPushesUnread) => unread.push(each) };
    await chmod(join(lervo, "pushed"), 0o000);
    await saveTurnEnd(logging, turnAt, ended, "whole");
    expect(unread).toEqual([
      {
        itemId,
        agentId: "agt_juno",
        session: null,
        error: expect.objectContaining({ code: "EACCES" }),
      },
    ]);
    expect(ledger().pushed.get(itemId)).toBeUndefined();
    expect(await readdir(lervo)).toHaveLength(1);
    await readable(lervo);
    await saveTurnEnd(logging, turnAt, ended, "whole");
    expect(unread).toHaveLength(1);
    expect(ledger().pushed.get(itemId)?.heads).toEqual([{ commit: a, ref }]);
    expect(await readdir(lervo)).toEqual([]);
  });

  it.each([
    ["000", 0o000, false],
    ["500", 0o500, false],
    ["600", 0o600, false],
    ["600 with a claimed file left", 0o600, true],
  ])(
    "logs a marker its lervo directory at mode %s did not let it claim, and keeps it (pli_9d2785db)",
    async (_named, mode, claimedBefore) => {
      const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
      if (claimedBefore)
        await rename(
          join(lervo, "pushed"),
          join(lervo, `pushed.${"1".repeat(13)}.4242.${"a".repeat(16)}`),
        );
      const { ports, turnAt, ledger } = room(top);
      const unread: TurnPushesUnread[] = [];
      const logging = { ...ports, pushesUnknown: (each: TurnPushesUnread) => unread.push(each) };
      const before = await readdir(lervo);
      await chmod(lervo, mode);
      try {
        await saveTurnEnd(logging, turnAt, ended, "whole");
      } finally {
        await chmod(lervo, 0o700);
      }
      expect(unread).toEqual([
        {
          itemId,
          agentId: "agt_juno",
          session: null,
          error: expect.objectContaining({ code: "EACCES" }),
        },
      ]);
      expect(ledger().pushed.get(itemId)).toBeUndefined();
      expect(await readdir(lervo)).toEqual(before);
      await saveTurnEnd(logging, turnAt, ended, "whole");
      expect(unread).toHaveLength(1);
      expect(ledger().pushed.get(itemId)?.heads).toEqual([{ commit: a, ref }]);
      expect(await readdir(lervo)).toEqual([]);
    },
  );

  it("logs the record, the agent, the session digest, and the error, never its message", () => {
    const failure = Object.assign(new Error("/Users/someone/repo"), { code: "ENOENT" });
    expect(
      turnPushesUnknownLine({
        itemId: "pli_a",
        agentId: "agt_juno",
        session: "digest-a",
        error: failure,
      }),
    ).toBe(
      "work_turn_pushes_unknown item=pli_a agent=agt_juno session=digest-a error=Error:ENOENT",
    );
    expect(
      turnPushesUnknownLine({ itemId: null, agentId: "agt_juno", session: null, error: "odd" }),
    ).toBe("work_turn_pushes_unknown item=none agent=agt_juno session=none error=thrown=string");
  });
});

// The order a team works in, from the owner's message until every record has ended, with the real
// commands, store, and Git. A turn begins only for a call the records ask for, and ends by the
// rules, as the resident core does it.
import { execFile } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";

import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  endWorkTurn,
  ownerStopped,
  ownerWrote,
  pendingWorkCalls,
  sha256,
  shownResults,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runWorkCommand } from "../src/work-command.js";
import { withLearned } from "./work-learned-fixture.js";
import { withOrigin } from "./work-origin-fixture.js";
import {
  caller,
  CONVERSATION,
  io,
  launchSession,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

const execute = promisify(execFile);
const party = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: CONVERSATION,
});
const digest = (agentId: string) => sha256(`claude\0${sessionOf(agentId)}`);

async function team() {
  const { root, juno, orin } = await repository(22);
  const hired = io(root);
  await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value);
  const haru = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  await launchSession(haru);
  const store = async <T>(use: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return use(storage);
    } finally {
      await storage.close();
    }
  };
  const move = (decide: (ledger: WorkLedger) => WorkMove, by?: string) =>
    store((storage) =>
      moveWork(storage, decide, {
        now: new Date().toISOString(),
        ...(by === undefined ? {} : { providerSessionDigest: digest(by) }),
      }),
    );
  const ledger = () => store((storage) => readWorkLedger(storage));
  const worktree = resolve(root, "..", `${basename(root)}-team`);
  const git = async (...args: string[]) => {
    const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    return (await execute("git", ["-C", worktree, ...who, ...args])).stdout.trim();
  };
  await execute("git", [
    "-C",
    root,
    "worktree",
    "add",
    "-q",
    "-b",
    "lervo/session-fixture",
    worktree,
  ]);
  let messages = 0;
  return {
    juno,
    orin,
    haru,
    ledger,
    move,
    cleanUp: () => rm(worktree, { recursive: true, force: true }),
    /** The owner writes, which starts that agent's turn. */
    owner: async (agentId: string) => {
      messages += 1;
      const itemId = `pli_${messages.toString(16).padStart(24, "0")}`;
      const made = await move(
        (current) =>
          ownerWrote(current, {
            agent: party(agentId),
            itemId,
            title: `Owner message ${messages}`,
            startsTurn: true,
            now: new Date().toISOString(),
          }),
        agentId,
      );
      return made.itemId!;
    },
    /** Who the records call now. */
    called: async () =>
      pendingWorkCalls(await ledger(), new Date().toISOString()).map(({ agent }) => agent.agentId),
    /** The agent's next turn begins for the record that calls it. */
    begin: async (agentId: string) => {
      const call = pendingWorkCalls(await ledger(), new Date().toISOString()).find(
        ({ agent }) => agent.agentId === agentId,
      );
      if (call === undefined) throw new Error(`nothing calls ${agentId}`);
      const { itemId, revision } = call;
      await move(
        () => ({
          ok: true,
          itemId,
          events: [{ type: "plan.work.called", payload: { itemId, revision } }],
        }),
        agentId,
      );
      return itemId;
    },
    run: async (agentId: string, ...args: string[]) => {
      const session = io(root);
      const code = await runWorkCommand(
        [...(await withOrigin(withLearned(args), root, caller(agentId))), "--json"],
        session.value,
        caller(agentId),
      );
      // With --json every answer, a refusal's included, is one JSON object on stdout alone.
      expect(session.stderr).toEqual([]);
      const answer = JSON.parse(session.stdout.join(""));
      if (code !== 0) return { code: answer.error.code as string };
      const { record } = answer as { record: { itemId: string } };
      return { code: "ok", itemId: record.itemId };
    },
    /** The agent's turn ends, shown what it was shown when it began. */
    end: async (agentId: string, itemId: string, changedFiles = false) =>
      move((current) => {
        const record = current.records.get(itemId)!;
        return endWorkTurn(current, {
          agent: party(agentId),
          itemId,
          shown: shownResults(current, record).map((item) => ({
            itemId: item.itemId,
            revision: item.revision,
          })),
          ending: { kind: "normal" },
          changedFiles,
        });
      }),
    commit: async (text: string) => {
      await writeFile(resolve(worktree, "parser.txt"), text);
      await git("add", ".");
      await git("commit", "-q", "-m", text);
      return git("rev-parse", "HEAD");
    },
    open: async () =>
      [...(await ledger()).records.values()]
        .filter(({ state }) => state === "open")
        .map(({ title }) => title),
  };
}

type Team = Awaited<ReturnType<typeof team>>;

const words = (title: string) => ["--title", title, "--done-when", `${title} is finished`];

/** The owner asks Juno, who gives the parser to Haru and its review to Orin. */
async function begun(at: Team) {
  const root = await at.owner(at.juno);
  const parser = (
    await at.run(at.juno, "assign", "--to", at.haru, ...words("Parser"), "--parent", root)
  ).itemId!;
  await at.end(at.juno, root);
  expect(await at.called()).toEqual([at.haru]);
  expect(await at.begin(at.haru)).toBe(parser);
  return { root, parser };
}

describe("a team's work from the owner's message to its end (ADR-0700)", () => {
  it("is done, reviewed, sent back, done again, approved, and closed, with nobody called for nothing", async () => {
    const at = await team();
    try {
      const { root, parser } = await begun(at);
      const first = await at.commit("first");
      expect((await at.run(at.haru, "done", "--commit", first)).code).toBe("ok");
      await at.end(at.haru, parser, true);
      // Juno looks at the result and asks for a review of it.
      expect(await at.called()).toEqual([at.juno]);
      expect(await at.begin(at.juno)).toBe(root);
      const reviewing = ["--reviews", parser];
      const review = await at.run(
        at.juno,
        "assign",
        "--to",
        at.orin,
        ...words("Review"),
        ...reviewing,
      );
      expect(review.code).toBe("ok");
      await at.end(at.juno, root);
      expect(await at.called()).toEqual([at.orin]);
      await at.begin(at.orin);
      expect((await at.run(at.orin, "done", "--commit", first)).code).toBe("work_verdict_needed");
      expect((await at.run(at.orin, "done", "--problem", "R1 fails", "--commit", first)).code).toBe(
        "ok",
      );
      await at.end(at.orin, review.itemId!);
      // The problem calls Juno at once, who sends the work and the review back.
      expect(await at.called()).toEqual([at.juno]);
      await at.begin(at.juno);
      expect((await at.run(at.juno, "return", parser, "--reason", "R1 fails")).code).toBe("ok");
      await at.end(at.juno, root);
      expect(await at.called()).toEqual([at.haru]);
      await at.begin(at.haru);
      const second = await at.commit("second");
      expect((await at.run(at.haru, "done", "--commit", second)).code).toBe("ok");
      await at.end(at.haru, parser, true);
      expect(await at.called()).toEqual([at.juno]);
      await at.begin(at.juno);
      // Nothing closes on a commit the reviewer has not approved; the parser waits for its review.
      expect((await at.run(at.juno, "done", "--commit", second)).code).toBe(
        "work_result_unapproved",
      );
      const again = await at.run(
        at.juno,
        "assign",
        "--to",
        at.orin,
        ...words("Review again"),
        ...reviewing,
      );
      await at.end(at.juno, root);
      expect(await at.called()).toEqual([at.orin]);
      await at.begin(at.orin);
      expect((await at.run(at.orin, "done", "--approve")).code).toBe("work_usage");
      expect((await at.run(at.orin, "done", "--approve", "--commit", second)).code).toBe("ok");
      await at.end(at.orin, again.itemId!);
      expect(await at.called()).toEqual([at.juno]);
      await at.begin(at.juno);
      expect((await at.run(at.juno, "done", "--commit", second)).code).toBe("ok");
      await at.end(at.juno, root);
      expect(await at.called()).toEqual([]);
      expect(await at.open()).toEqual([]);
    } finally {
      await at.cleanUp();
    }
  });

  it("asks a teammate, then the owner, and goes on when the owner answers", async () => {
    const at = await team();
    try {
      const { root, parser } = await begun(at);
      expect((await at.run(at.haru, "ask", "--question", "Keep the old parser?")).code).toBe("ok");
      await at.end(at.haru, parser);
      expect(await at.called()).toEqual([at.juno]);
      expect(await at.begin(at.juno)).toBe(parser);
      expect(
        (await at.run(at.juno, "ask", "--to", "owner", "--title", "Keep the old parser?")).code,
      ).toBe("ok");
      await at.end(at.juno, parser);
      expect(await at.called()).toEqual([]);
      // The owner answers Juno, who gives the answer to Haru.
      await at.owner(at.juno);
      expect(
        (await at.run(at.juno, "return", parser, "--answer", "Keep the old parser.")).code,
      ).toBe("ok");
      await at.end(at.juno, root);
      expect(await at.called()).toEqual([at.haru]);
      await at.begin(at.haru);
      expect((await at.run(at.haru, "done", "--learned", "none")).code).toBe("ok");
      await at.end(at.haru, parser);
      await at.begin(at.juno);
      expect((await at.run(at.juno, "done", "--learned", "none")).code).toBe("ok");
      await at.end(at.juno, root);
      expect(await at.open()).toEqual([]);
    } finally {
      await at.cleanUp();
    }
  });

  it("starts nothing stopped until the owner says so, also not for another agent", async () => {
    const at = await team();
    try {
      const { root, parser } = await begun(at);
      await at.move((ledger) => ownerStopped(ledger, party(at.haru)));
      expect((await at.run(at.haru, "done", "--learned", "none")).code).toBe(
        "work_you_are_stopped",
      );
      expect(await at.called()).toEqual([]);
      // Juno cannot take it over, or have another do it.
      await at.owner(at.juno);
      expect((await at.run(at.juno, "assign", parser, "--to", at.orin)).code).toBe("work_stopped");
      await at.end(at.juno, root);
      expect(await at.called()).toEqual([]);
      // Another word to Haru starts one turn, and only Haru's own word the stopped work.
      const other = await at.owner(at.haru);
      expect(await at.called()).toEqual([]);
      expect((await at.run(at.haru, "return", parser)).code).toBe("ok");
      expect((await at.run(at.haru, "done", "--learned", "none")).code).toBe("ok");
      await at.end(at.haru, other);
      expect(await at.called()).toEqual([at.haru]);
      await at.begin(at.haru);
      expect((await at.run(at.haru, "done", "--learned", "none")).code).toBe("ok");
      await at.end(at.haru, parser);
      await at.begin(at.juno);
      expect((await at.run(at.juno, "done", "--learned", "none")).code).toBe("ok");
      expect(await at.open()).toEqual([]);
    } finally {
      await at.cleanUp();
    }
  });

  it("goes up when a turn ends without a result twice, and is handed to another, who ends it", async () => {
    const at = await team();
    try {
      const { root, parser } = await begun(at);
      await at.end(at.haru, parser);
      expect(await at.begin(at.haru)).toBe(parser);
      await at.end(at.haru, parser);
      expect(await at.called()).toEqual([at.juno]);
      expect(await at.begin(at.juno)).toBe(parser);
      expect((await at.run(at.juno, "assign", parser, "--to", at.orin)).code).toBe("ok");
      await at.end(at.juno, parser);
      expect(await at.called()).toEqual([at.orin]);
      await at.begin(at.orin);
      expect((await at.run(at.orin, "done", "--learned", "none")).code).toBe("ok");
      await at.end(at.orin, parser);
      expect(await at.begin(at.juno)).toBe(root);
      expect((await at.run(at.juno, "done", "--learned", "none")).code).toBe("ok");
      expect(await at.open()).toEqual([]);
    } finally {
      await at.cleanUp();
    }
  });

  it("does two pieces, one after the other, when the second names the first", async () => {
    const at = await team();
    try {
      const root = await at.owner(at.juno);
      const one = (
        await at.run(at.juno, "assign", "--to", at.haru, ...words("One"), "--parent", root)
      ).itemId!;
      const after = ["--after", one];
      const two = await at.run(at.juno, "assign", "--to", at.orin, ...words("Two"), ...after);
      await at.end(at.juno, root);
      expect(await at.called()).toEqual([at.haru]);
      await at.begin(at.haru);
      expect((await at.run(at.haru, "done", "--learned", "none")).code).toBe("ok");
      await at.end(at.haru, one);
      expect(await at.called()).toEqual([at.orin]);
      await at.begin(at.orin);
      expect((await at.run(at.orin, "done", "--learned", "none")).code).toBe("ok");
      await at.end(at.orin, two.itemId!);
      await at.begin(at.juno);
      expect((await at.run(at.juno, "done", "--learned", "none")).code).toBe("ok");
      expect(await at.open()).toEqual([]);
    } finally {
      await at.cleanUp();
    }
  });
});

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  OWNER,
  ownerWrote,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  textHandoffAtStop,
  type TextHandoffPorts,
  uncheckedTextHandoffMessage,
} from "../src/text-handoff-stop.js";

const ROOM = "wsp_91cfa555ef81b6fc173e190f";
const team = ["Yuna", "Mira", "Sena", "Haru", "Juno"].map((displayName) => ({
  agentId: `agt_${displayName.toLowerCase()}`,
  displayName,
}));
const party = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: ROOM,
});
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** The ledger after the owner gave `name` a turn at `at`. */
function turnOf(name: string, at: string): WorkLedger {
  return apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: party(name),
      itemId: id(1),
      title: "The owner's message",
      startsTurn: true,
      now: at,
      retired: false,
    }),
  );
}

function assign(ledger: WorkLedger, by: string, to: string, at: string, itemId = id(2)) {
  return apply(
    ledger,
    assignWork(ledger, {
      itemId,
      by: party(by),
      to: party(to),
      parentId: id(1),
      title: "work",
      doneWhen: "it is done",
      after: [],
      now: at,
    }),
  );
}

function ports(
  ledger: WorkLedger | Error,
  agent = "mira",
  texts: readonly string[] | null = null,
): TextHandoffPorts & { reads: number } {
  const value = {
    reads: 0,
    sessionAgent: async () => {
      value.reads += 1;
      return {
        status: "agent" as const,
        agent: { agentId: `agt_${agent}`, conversationId: ROOM },
      };
    },
    team: async () => team,
    ledger: async () => {
      if (ledger instanceof Error) throw ledger;
      return ledger;
    },
    turnTexts: async () => texts,
  };
  return value;
}

const stop = (text: string | null | undefined, since: string | null) => ({
  root: "/repo",
  provider: "claude" as const,
  providerSessionId: "session",
  text,
  since,
  deadline: performance.now() + 2_000,
});

// pli_e3e1ed02: Mira told Yuna at 23:47Z how the README work stood, and Sena wrote at 17:52Z; each
// name called nobody, and the words reached nobody.
describe("a hand-over in text alone, at the turn's Stop (pli_e3e1ed02)", () => {
  it("keeps Mira's 23:47Z turn open once: it names Yuna and gave her nothing", async () => {
    const ledger = turnOf("mira", "2026-12-03T23:43:12.000Z");
    const reason = await textHandoffAtStop(
      stop("@Yuna README progress: the install steps are written.", "2026-12-03T23:43:12.000Z"),
      ports(ledger),
    );
    expect(reason).toContain("this turn's messages name `@Yuna` (agt_yuna)");
    expect(reason).toContain("a name calls nobody");
    expect(reason).toContain("lervo work assign --to <agent-id>");
    // A shown message cannot be taken back, and the turn end judges every message (pli_6e2c6336).
    expect(reason).not.toContain("remove the `@`");
    expect(reason).toContain("does not take it back");
    // pli_f04ac257: the message is shown already; a repeat showed it twice.
    expect(reason).not.toMatch(/same message|end again/u);
    expect(uncheckedTextHandoffMessage("text_handoff_deadline")).not.toMatch(/end again/u);
  });

  it("keeps Sena's 17:52Z turn open for the name her work did not reach, not the one it did", async () => {
    const since = "2026-12-03T17:50:00.000Z";
    const ledger = assign(turnOf("sena", since), "sena", "juno", "2026-12-03T17:52:34.000Z");
    const reason = await textHandoffAtStop(
      stop("RAM: idle processes stay alive. @Juno has the fix; @Haru, FYI.", since),
      ports(ledger, "sena"),
    );
    expect(reason).toContain("name `@Haru` (agt_haru), but");
    expect(reason).not.toContain("@Juno");
  });

  it("lets the turn end once its work reached every agent it names", async () => {
    const since = "2026-12-03T23:43:12.000Z";
    const ledger = assign(turnOf("mira", since), "mira", "yuna", "2026-12-03T23:47:16.000Z");
    expect(await textHandoffAtStop(stop("@Yuna, the README is yours.", since), ports(ledger))).toBe(
      null,
    );
  });

  it("judges as the turn's end does: work given before the turn started backs no name (#1023)", async () => {
    const ledger = assign(
      turnOf("mira", "2026-12-03T22:00:00.000Z"),
      "mira",
      "yuna",
      "2026-12-03T22:00:00.000Z",
    );
    const reason = await textHandoffAtStop(
      stop("@Yuna, how is it going?", "2026-12-03T23:43:12.000Z"),
      ports(ledger),
    );
    expect(reason).toContain("`@Yuna`");
  });

  it("names every agent no work reached", async () => {
    const reason = await textHandoffAtStop(
      stop("@Yuna @Sena @Haru see above.", null),
      ports(turnOf("mira", "2026-12-03T23:43:12.000Z")),
    );
    expect(reason).toContain(
      "name `@Yuna` (agt_yuna), `@Sena` (agt_sena), and `@Haru` (agt_haru), but none of this turn's work changes reached those agents",
    );
  });

  it("reads nothing for words without @, and stops nothing for a name in code or the agent's own", async () => {
    const ledger = turnOf("mira", "2026-12-03T23:43:12.000Z");
    const quiet = ports(ledger);
    expect(await textHandoffAtStop(stop("Done for now.", null), quiet)).toBeNull();
    expect(await textHandoffAtStop(stop(undefined, null), quiet)).toBeNull();
    expect(await textHandoffAtStop(stop(null, null), quiet)).toBeNull();
    expect(quiet.reads).toBe(0);
    expect(await textHandoffAtStop(stop("`@Yuna` is a pill. I am @Mira.", null), quiet)).toBeNull();
  });

  it("stops nothing for a session that is no conversation's agent", async () => {
    const none: TextHandoffPorts = {
      ...ports(EMPTY_WORK_LEDGER),
      sessionAgent: async () => ({ status: "none" }),
    };
    expect(await textHandoffAtStop(stop("@Yuna look", null), none)).toBeNull();
    const outside: TextHandoffPorts = {
      ...ports(EMPTY_WORK_LEDGER),
      sessionAgent: async () => ({
        status: "agent",
        agent: { agentId: "agt_mira", conversationId: null },
      }),
    };
    expect(await textHandoffAtStop(stop("@Yuna look", null), outside)).toBeNull();
  });

  it("says it could not check, never passing an unchecked name (rule_71ba2fb3)", async () => {
    const broken = await textHandoffAtStop(stop("@Yuna look", null), ports(new Error("locked")));
    expect(broken).toContain("Lervo could not check the names in this turn's messages");
    expect(broken).toContain("(text_handoff_unreadable)");
    const unreadable: TextHandoffPorts = {
      ...ports(EMPTY_WORK_LEDGER),
      sessionAgent: async () => ({ status: "unreadable" }),
    };
    expect(await textHandoffAtStop(stop("@Yuna look", null), unreadable)).toContain(
      "(session_agent_unreadable)",
    );
    const slow: TextHandoffPorts = {
      ...ports(EMPTY_WORK_LEDGER),
      ledger: () => new Promise<never>(() => undefined),
    };
    const late = await textHandoffAtStop(
      { ...stop("@Yuna look", null), deadline: performance.now() + 20 },
      slow,
    );
    expect(late).toContain("(text_handoff_deadline)");
  });

  it("stops a name only a record links, such as the requester above (names spec)", async () => {
    // Yuna asked Mira for the work; the record links them, and Mira's turn gave Yuna nothing.
    const since = "2026-12-03T23:43:12.000Z";
    const base = apply(
      EMPTY_WORK_LEDGER,
      ownerWrote(EMPTY_WORK_LEDGER, {
        agent: party("yuna"),
        itemId: id(1),
        title: "The owner's message",
        startsTurn: true,
        now: "2026-12-03T23:40:00.000Z",
        retired: false,
      }),
    );
    const ledger = assign(base, "yuna", "mira", "2026-12-03T23:42:00.000Z");
    expect(ledger.records.get(id(2))!.requester).not.toEqual(OWNER);
    const reason = await textHandoffAtStop(stop("@Yuna, still on it.", since), ports(ledger));
    expect(reason).toContain("`@Yuna`");
  });
});

// pli_b1b8f789: a turn held by a Stop hook kept talking, and only its last message was checked
// there, so a name in an earlier message passed the Stop and was found only at the turn end.
describe("the turn's earlier messages, at its Stop (pli_b1b8f789)", () => {
  const since = "2026-12-07T06:10:00.000Z";

  it("keeps the turn open for a name only an earlier message wrote", async () => {
    const reason = await textHandoffAtStop(
      stop("Waiting for the review.", since),
      ports(turnOf("mira", since), "mira", ["@Yuna, the shot is ready for you.", "Checking CI."]),
    );
    expect(reason).toContain("this turn's messages name `@Yuna` (agt_yuna)");
  });

  it("lets the turn end when its work reached the agent an earlier message named", async () => {
    const ledger = assign(turnOf("mira", since), "mira", "yuna", "2026-12-07T06:11:00.000Z");
    expect(
      await textHandoffAtStop(
        stop("Done.", since),
        ports(ledger, "mira", ["@Yuna, the shot is yours."]),
      ),
    ).toBeNull();
  });

  it("names agents in the order the turn first named them, each message read alone", async () => {
    // The first message leaves a code block open; joined, it would hide the next message's name.
    const reason = await textHandoffAtStop(
      stop("@Yuna @Sena see above.", since),
      ports(turnOf("mira", since), "mira", ["```\n@Haru in code", "@Sena, next is yours."]),
    );
    expect(reason).toContain("name `@Sena` (agt_sena) and `@Yuna` (agt_yuna), but");
    expect(reason).not.toContain("@Haru");
  });

  it("checks the last message alone where the earlier ones cannot be read", async () => {
    const failing: TextHandoffPorts = {
      ...ports(turnOf("mira", since)),
      turnTexts: () => Promise.reject(new Error("unreadable")),
    };
    expect(await textHandoffAtStop(stop("@Yuna look", since), failing)).toContain("`@Yuna`");
    expect(await textHandoffAtStop(stop("Done.", since), failing)).toBeNull();
  });

  // Orin, #1363: the read ran inside the check's deadline, so a turn with no `@` at all blocked.
  it("never blocks a turn without @ on a read that does not finish, and keeps time for the check", async () => {
    // The check itself takes time, so a read that took the whole deadline would leave it none.
    const base = ports(turnOf("mira", since));
    const hanging: TextHandoffPorts = {
      ...base,
      team: () => new Promise((done) => setTimeout(() => done(team), 20)),
      turnTexts: () => new Promise<never>(() => undefined),
    };
    const short = (text: string) => ({ ...stop(text, since), deadline: performance.now() + 200 });
    expect(await textHandoffAtStop(short("Done."), hanging)).toBeNull();
    expect(await textHandoffAtStop(short("@Yuna look"), hanging)).toContain(
      "this turn's messages name `@Yuna` (agt_yuna)",
    );
  });

  it("checks the earlier messages of a Stop that gave no last message", async () => {
    const reason = await textHandoffAtStop(
      stop(undefined, since),
      ports(turnOf("mira", since), "mira", ["@Yuna, the shot is ready for you."]),
    );
    expect(reason).toContain("`@Yuna`");
  });
});

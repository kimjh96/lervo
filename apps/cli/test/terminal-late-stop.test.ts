// pli_80dccf2d: a first `Stop` that is still at work when the session's next prompt is recorded ends
// its own turn only, and that turn is recorded once.
import { expect, it, onTestFinished, vi } from "vitest";

import { openProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";

import { runCli } from "../src/main.js";
import { sessionOpenTerminalTurn } from "../src/terminal-open-turns.js";
import { settledTerminalTurnEventId } from "../src/terminal-turn-settlement.js";
import { settleTerminalTurns } from "../src/terminal-turn-settlement-worker.js";
import {
  io,
  launchSession,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

/** What runs once, in the middle of the next checkpoint or lifecycle inspection. */
const during = vi.hoisted(() => ({
  checkpoint: null as (() => Promise<void>) | null,
  inspection: null as (() => Promise<void>) | null,
  run: async (step: "checkpoint" | "inspection") => {
    const once = during[step];
    during[step] = null;
    await once?.();
  },
}));
vi.mock("../src/terminal-checkpoint-hook.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-checkpoint-hook.js")>();
  const takeSessionCheckpoint: typeof actual.takeSessionCheckpoint = async (...input) => {
    const taken = await actual.takeSessionCheckpoint(...input);
    await during.run("checkpoint");
    return taken;
  };
  return { ...actual, takeSessionCheckpoint };
});
vi.mock("../src/terminal-lifecycle-inspection.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-lifecycle-inspection.js")>();
  const inspectTerminalLifecycle: typeof actual.inspectTerminalLifecycle = async (...input) => {
    const lifecycle = await actual.inspectTerminalLifecycle(...input);
    await during.run("inspection");
    return lifecycle;
  };
  return { ...actual, inspectTerminalLifecycle };
});

useSessionFixture();

async function openSession() {
  const { root, juno } = await repository(22);
  await launchSession(juno);
  onTestFinished(() => {
    during.checkpoint = null;
    during.inspection = null;
  });
  const session = sha256(`claude\0${sessionOf(juno)}`);
  const hook = async (input: object) => {
    const run = io(root, JSON.stringify({ session_id: sessionOf(juno), ...input }));
    const args = ["terminal", "hook", "--provider", "claude", "--contract", "2"];
    expect(await runCli(args, run.value), run.stderr.join("")).toBe(0);
  };
  const open = async () => (await sessionOpenTerminalTurn(root, session))?.contextEventId;
  return {
    root,
    open,
    prompt: async (words: string) => {
      await hook({ hook_event_name: "UserPromptSubmit", prompt: words });
      return (await open())!;
    },
    stop: () =>
      hook({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "Done." }),
    /** The turn each record names, and whether the next prompt's settlement wrote it. */
    recorded: async () => {
      const storage = await openProjectStorage(root);
      try {
        return storage.events
          .list({ types: ["terminal.turn.observed"], limit: 10 })
          .map(({ eventId, payload }) => {
            const turn = String(payload.contextEventId);
            return { turn, settled: eventId === settledTerminalTurnEventId(turn) };
          });
      } finally {
        await storage.close();
      }
    },
  };
}

it("records its own turn and leaves the marker of the prompt that overtook it", async () => {
  const { open, prompt, recorded, stop } = await openSession();
  const own = await prompt("The first question.");
  let next: string | undefined;
  during.checkpoint = async () => void (next = await prompt("The next question."));
  await stop();
  expect(next).not.toBe(own);
  expect(await open()).toBe(next);
  expect(await recorded()).toEqual([{ turn: own, settled: false }]);
}, 60_000);

it("records nothing more when the next prompt's settlement recorded its turn meanwhile", async () => {
  const { open, prompt, recorded, root, stop } = await openSession();
  const own = await prompt("The first question.");
  let next: string | undefined;
  during.inspection = async () => {
    next = await prompt("The next question.");
    expect(await settleTerminalTurns(root)).toBe(1);
  };
  await stop();
  expect(await open()).toBe(next);
  expect(await recorded()).toEqual([{ turn: own, settled: true }]);
}, 60_000);

it("keeps the settlement from recording a turn its Stop recorded meanwhile", async () => {
  const { prompt, recorded, root, stop } = await openSession();
  const own = await prompt("The first question.");
  during.checkpoint = async () => {
    await prompt("The next question.");
    // The settlement is at work when the Stop goes on and records the turn.
    await new Promise<void>((reached) => {
      during.inspection = async () => {
        reached();
        await stopped;
      };
      settling = settleTerminalTurns(root);
    });
  };
  let settling: Promise<number> | undefined;
  const stopped = stop();
  await stopped;
  expect(await settling).toBe(0);
  expect(await recorded()).toEqual([{ turn: own, settled: false }]);
}, 60_000);

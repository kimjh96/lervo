import { AGENT_MEMORY_START_SHARE } from "@lervo/repository-knowledge";
import { AGENT_MEMORY_UNUSED_SESSIONS, readAgentMemory } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import {
  FULL,
  measured,
  percentile,
  RATE,
  simulate,
  simulateTheClock,
  writeReport,
} from "./memory-six-month-simulation.js";

simulateTheClock();

// ADR-0726, "Simulated long use": six months of 9 agents through the real `--learned` capture,
// `lervo agent memory record`, hook delivery, acknowledgement, and the resident's daily step.
it(
  "keeps each agent's memory level over six months, within its share, and retires only what does not help",
  async () => {
    const { run, world, store } = await simulate(true);
    await writeReport(run, store);
    const entries = (await readAgentMemory(store, null)).entries;

    expect(run.refusals).toEqual([]);
    // Lessons on another file of an area reached its lesson only by naming it.
    expect(run.namedArea).toBeGreaterThan(0);
    // Live entries level off: the last two months add a small fraction of what the first two did.
    const total = (week: number) =>
      run.weeks.reduce((sum, weeks) => sum + weeks[week - 1]!.entries, 0);
    expect(total(8)).toBeGreaterThan(0);
    expect(total(26) - total(18)).toBeLessThanOrEqual(total(8) / 4);
    // Every delivery stays within its room, and a session start within memory's share.
    expect(measured.deliveries.length).toBeGreaterThan(0);
    for (const delivery of measured.deliveries) {
      expect(delivery.characters).toBeLessThanOrEqual(delivery.limit);
      if (delivery.start) expect(delivery.characters).toBeLessThanOrEqual(AGENT_MEMORY_START_SHARE);
    }
    // Memory selection's CPU time stays within its 20 ms p95 target in the last month, at the
    // largest store. Its wall time is reported, not asserted: it moves with the host's load.
    const lastMonth = measured.selections.filter(({ day }) => day >= RATE.days - 30);
    expect(lastMonth.length).toBeGreaterThan(0);
    expect(
      percentile(
        lastMonth.map(({ cpu }) => cpu),
        0.95,
      ),
    ).toBeLessThanOrEqual(20);
    // No entry is delivered once a later decision reversed it.
    expect(run.superseded.size).toBeGreaterThan(0);
    for (const delivery of measured.deliveries)
      for (const itemId of delivery.itemIds) {
        const reversed = run.superseded.get(itemId);
        expect(reversed === undefined || delivery.at < reversed, itemId).toBe(true);
      }
    // Every useful lesson in a live area is live. A useless one rests, saying why, once its text
    // reached the sessions an unused entry is given; one said too late to reach them all is live.
    const reached = (itemId: string, since: string) =>
      new Set(
        measured.deliveries
          .filter((delivery) => delivery.at >= Date.parse(since) && delivery.texts.includes(itemId))
          .map((delivery) => delivery.session),
      ).size;
    let rested = 0;
    for (const agent of world.agents)
      for (const area of agent.areas.filter((candidate) => candidate.lessons > 0)) {
        const stored = entries.find(
          ({ entry }) => entry.agentId === agent.agentId && entry.subject === area.directory,
        );
        expect(stored, area.directory).toBeDefined();
        const dormant = stored!.entry.dormant ?? null;
        if (area.useful && area.alive) expect(dormant, area.directory).toBeNull();
        else if (area.alive && dormant === null)
          expect(reached(stored!.itemId, stored!.entry.recordedAt), area.directory).toBeLessThan(
            AGENT_MEMORY_UNUSED_SESSIONS,
          );
        else if (area.alive) expect(dormant?.reason, area.directory).toBe("unused");
        else expect(["unused", "paths_gone"], area.directory).toContain(dormant?.reason);
        if (dormant?.reason === "unused") rested += 1;
      }
    expect(rested).toBeGreaterThan(0);
    // The normal run names no agent as growing.
    expect(run.growthNotices).toEqual(new Set());
  },
  FULL ? 4 * 3_600_000 : 900_000,
);

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { afterEach, describe, expect, it } from "vitest";

import { recordCommitmentNotice, takeCommitmentNotices } from "../src/commitment-notices.js";
import { RoomLink } from "../src/room-link.js";

const team = [{ agentId: "agt_juno", displayName: "Juno", roleName: "Core Engineer" }];
const ended: HostedDecodedEvent = { kind: "status", event: "turn_finished" };
const item = `memory_${"a".repeat(24)}`;

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("the Stop gate's lines for a conversation's lead (ADR-0696)", () => {
  it("shows each notice once, as a room line, when the agent's turn in that conversation ends", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lervo-commitment-lines-"));
    directories.push(directory);
    const path = join(directory, "commitment-notices.json");
    const notice = { agentId: "agt_juno", itemIds: [item] };
    await recordCommitmentNotice(path, {
      ...notice,
      workspaceId: "wsp_main",
      code: "commitment_unfinished",
      reason: null,
    });
    // A notice from the agent's session in another conversation waits for that one.
    await recordCommitmentNotice(path, {
      ...notice,
      workspaceId: "wsp_other",
      code: "commitment_gate_unchecked",
      reason: "store_unreadable",
    });
    const tasks: Promise<void>[] = [];
    const link = new RoomLink(
      () =>
        Promise.resolve({
          workspaceId: "wsp_main",
          projectId: "prj_1",
          agentId: "agt_juno",
          team,
          sessions: new Map([["agt_juno", "s-juno"]]),
        }),
      (task) => void tasks.push(task),
      () => Promise.resolve([]),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (agentId, workspaceId) => takeCommitmentNotices(path, agentId, workspaceId),
    );
    link.opened("d1", "s-juno", true);
    await Promise.all(tasks.splice(0));
    const output = link.output("d1", "s-juno", [ended]);
    const settled = await output.settled;
    expect(settled?.events).toContainEqual(
      expect.objectContaining({
        content: {
          kind: "lervo_notice",
          code: "commitment_unfinished",
          parameters: { agent: "Juno", count: 1, items: item, reason: "" },
        },
      }),
    );
    const again = await link.output("d1", "s-juno", [ended]).settled;
    expect(
      again?.events.filter(
        (event) => event.kind === "item" && event.content.kind === "lervo_notice",
      ),
    ).toEqual([]);
    expect(await takeCommitmentNotices(path, "agt_juno", "wsp_other")).toMatchObject([
      { code: "commitment_gate_unchecked", reason: "store_unreadable" },
    ]);
  });
});

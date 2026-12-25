import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { expect, it } from "vitest";

import { hostedConversationProfilesPath } from "../src/hosted-conversation-profiles.js";
import {
  HOSTED_LAUNCH_FILE_BYTES,
  hostedLaunchRecordsPath,
  markHostedWorkspaceRetired,
  type HostedLaunchRecord,
} from "../src/hosted-launch-records.js";
import { NAMED_LOST_CONVERSATIONS } from "../src/hosted-launch-restores.js";
import { SET_ASIDE_FILE_LIMIT, setAsideFiles } from "../src/hosted-launch-set-aside.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { runWorkspaceSweepCommand } from "../src/workspace-sweep-command.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const id = (index: number) => `wsp_${String(index).padStart(24, "0")}`;

function record(index: number, more: Partial<HostedLaunchRecord> = {}): HostedLaunchRecord {
  return {
    schemaVersion: 1,
    workspaceId: id(index),
    sessionId: `session-${index}`,
    provider: "claude",
    projectId: "prj_0123456789abcdef",
    branch: `lervo/work-${index}`,
    conversationMode: "native",
    argumentDigest: `sha256:${"a".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date(index * 1000).toISOString(),
    ...more,
    listedAt: `listed-${index}`,
  };
}

/** The text without what stands from `from` in the record of `index` up to `to` in the next. */
function joined(whole: string, index: number, from: string, to: string) {
  const own = whole.indexOf(`"${id(index)}"`);
  const next = whole.indexOf(`"${id(index + 1)}"`) - '"workspaceId": '.length;
  return whole.slice(0, whole.indexOf(from, own)) + whole.slice(whole.indexOf(to, next));
}

const textOf = (records: readonly unknown[]) =>
  `${JSON.stringify({ schemaVersion: 1, records }, null, 2)}\n`;
/** The record of `index` no longer parses, and everything before its last field still does. */
const breakRecord = (text: string, index: number) =>
  text.replace(`"listed-${index}"`, `"listed-${index}`);

/** The host whose records hold `text`, after the next write set that file aside. */
async function hostWith(text: string) {
  const { root } = await repository();
  const path = hostedLaunchRecordsPath();
  await mkdir(dirname(path), { recursive: true });
  const damage = async (damaged: string) => {
    await writeFile(path, damaged, { mode: 0o600 });
    await markHostedWorkspaceRetired(path, "wsp_none", new Date().toISOString());
  };
  await damage(text);
  const told = async () =>
    (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
      (item) => item.kind === "launch_records_set_aside",
    );
  return { path, damage, told };
}

async function acknowledge() {
  const lines: string[] = [];
  const code = await runWorkspaceSweepCommand(["acknowledge", "--json"], {
    stdout: (text: string) => lines.push(text),
    stderr: () => undefined,
  } as never);
  return { code, ...(JSON.parse(lines.join("")) as { launchRecords: string }) };
}

it("reports what came back and names what did not, and asks nothing of the owner (ADR-0869)", async () => {
  const { path, told } = await hostWith(
    breakRecord(textOf([record(1), record(2), record(3), record(4, { room: id(1) })]), 2),
  );
  const [kept] = await setAsideFiles(path);
  const [item, ...others] = await told();
  expect(others).toEqual([]);
  expect(item).toMatchObject({
    state: "informational",
    blocking: false,
    files: [
      {
        path: kept!.path,
        restored: 2,
        maybeLost: 1,
        named: [{ workspaceId: id(2), title: "lervo/work-2" }],
        mayMissMore: true,
      },
    ],
    attribution: { actor: "hosted launch", consequence: null, requiresUserAction: false },
  });
  expect(item!.instruction).toContain(
    `2 conversations kept in the list, 1 may be lost: "lervo/work-2" (${id(2)}) (one may instead be an agent's part in a conversation, or a removed one); whether others were lost is unknown`,
  );
});

it("names a lost conversation by the owner's title, also once its profile is gone", async () => {
  await repository();
  const profiles = hostedConversationProfilesPath();
  await mkdir(dirname(profiles), { recursive: true });
  const conversations = [{ workspaceId: id(2), title: "Release notes" }];
  await writeFile(profiles, JSON.stringify({ schemaVersion: 1, conversations }), { mode: 0o600 });
  const { told } = await hostWith(breakRecord(textOf([record(1), record(2)]), 2));
  await rm(profiles);
  expect(await told()).toMatchObject([
    { files: [{ named: [{ workspaceId: id(2), title: "Release notes" }] }] },
  ]);
});

it("counts no member, reader, or removed conversation among the lost", async () => {
  const lost = [
    record(2, { room: id(1) }),
    record(3, { access: "read" }),
    record(4, { retiredAt: "2026-12-22T00:00:00.000Z" }),
  ];
  const text = [2, 3, 4].reduce(breakRecord, textOf([record(1), ...lost]));
  const { told } = await hostWith(text);
  expect(await told()).toMatchObject([{ files: [{ restored: 1, maybeLost: 0, named: [] }] }]);
});

it("says a member's record cut before the field that tells it may be a conversation's", async () => {
  const text = textOf([record(1), record(2, { room: id(1) })]);
  const { told } = await hostWith(text.replace('"session-2"', '"session-2'));
  const [item] = await told();
  expect(item).toMatchObject({
    files: [{ restored: 1, maybeLost: 1, named: [{ workspaceId: id(2), title: null }] }],
  });
  expect(item!.instruction).toContain("1 may be lost");
});

it("never gives a lost conversation the fields of the record after it", async () => {
  const text = textOf([
    record(1),
    record(2),
    record(3, { retiredAt: "2026-12-22T00:00:00.000Z" }),
    record(4),
    record(5),
  ]);
  // The open 2 runs on into the removed 3, and 4 into the branch of 5.
  const { told } = await hostWith(
    joined(joined(text, 4, '"branch"', '"projectId"'), 2, '"listedAt"', '"provider"').slice(0, -6),
  );
  expect(await told()).toMatchObject([
    {
      files: [
        {
          restored: 1,
          maybeLost: 2,
          named: [
            { workspaceId: id(2), title: "lervo/work-2" },
            { workspaceId: id(4), title: null },
          ],
        },
      ],
    },
  ]);
});

it("names no branch for a record that another one's fields complete or follow", async () => {
  const text = textOf([record(1), record(2), record(3), record(4), record(5)]);
  // 2 takes the branch of 3 and repeats no key; the whole 4 runs on into the workspace of 5.
  const { told } = await hostWith(
    joined(joined(text, 4, '"listedAt"', '"workspaceId"'), 2, '"sessionId"', '"branch"').slice(
      0,
      -6,
    ),
  );
  expect(await told()).toMatchObject([
    {
      files: [
        {
          maybeLost: 3,
          named: [
            { workspaceId: id(2), title: null },
            { workspaceId: id(4), title: "lervo/work-4" },
            { workspaceId: id(5), title: null },
          ],
        },
      ],
    },
  ]);
});

it("says nothing more was lost only when every record came back", async () => {
  const whole = textOf([record(1), record(2)]);
  const { damage, told } = await hostWith(whole + " ".repeat(HOSTED_LAUNCH_FILE_BYTES));
  await damage(whole.slice(0, whole.indexOf('"workspaceId"', whole.indexOf("session-1"))));
  expect(await told()).toMatchObject([
    {
      files: [
        { restored: 2, maybeLost: 0, mayMissMore: false },
        { restored: 1, maybeLost: 0, mayMissMore: true },
      ],
    },
  ]);
});

it("says more may be lost when a file past the size holds an entry it does not know", async () => {
  const text = textOf([record(1), { schemaVersion: 2 }]) + " ".repeat(HOSTED_LAUNCH_FILE_BYTES);
  const { told } = await hostWith(text);
  expect(await told()).toMatchObject([
    { files: [{ restored: 1, maybeLost: 0, mayMissMore: true }] },
  ]);
});

it("counts no removed conversation among those kept in the list", async () => {
  const removed = record(2, { retiredAt: "2026-12-22T00:00:00.000Z" });
  const { told } = await hostWith(breakRecord(textOf([record(1), removed, record(3)]), 3));
  expect(await told()).toMatchObject([{ files: [{ restored: 1, maybeLost: 1 }] }]);
});

it("counts every conversation that may be lost and names the first of them to the bound", async () => {
  const lost = Array.from({ length: NAMED_LOST_CONVERSATIONS + 2 }, (_value, at) => at + 2);
  const text = textOf([record(1), ...lost.map((index) => record(index))]);
  const { told } = await hostWith(lost.reduce(breakRecord, text));
  const [item] = await told();
  expect(item).toMatchObject({ files: [{ restored: 1, maybeLost: lost.length }] });
  expect(item!.files![0]!.named.map(({ workspaceId }) => workspaceId)).toEqual(
    lost.slice(0, NAMED_LOST_CONVERSATIONS).map(id),
  );
});

it("keeps the branch one record of a lost conversation names when a later one names none", async () => {
  const text = textOf([record(1), record(2), record(2, { sessionId: "session-later" })]);
  const { told } = await hostWith(
    breakRecord(text, 2).replace('"session-later"', '"session-later'),
  );
  expect(await told()).toMatchObject([
    { files: [{ maybeLost: 1, named: [{ workspaceId: id(2), title: "lervo/work-2" }] }] },
  ]);
});

it("says unknown for a kept file whose note is missing", async () => {
  const { path, told } = await hostWith(breakRecord(textOf([record(1), record(2)]), 2));
  await rm(resolve(dirname(path), "hosted-launch-restores.json"));
  const [item] = await told();
  expect(item).toMatchObject({
    files: [{ restored: null, maybeLost: null, named: [], mayMissMore: true }],
  });
  expect(item!.instruction).toContain("came back or were lost is unknown");
});

it("leaves once the owner has seen it, keeps the file, and tells of the next one", async () => {
  const { path, damage, told } = await hostWith('{"records":[');
  expect(await acknowledge()).toMatchObject({ code: 0, launchRecords: "acknowledged" });
  expect(await told()).toEqual([]);
  expect(await setAsideFiles(path)).toHaveLength(1);
  expect(await acknowledge()).toMatchObject({ launchRecords: "absent" });

  await new Promise((done) => setTimeout(done, 5));
  await damage('{"records":[{');
  expect(await told()).toMatchObject([{ files: [{ restored: 0 }] }]);
});

it("keeps at most the bound of files and notes with nobody removing any", async () => {
  const { path, damage, told } = await hostWith('{"torn":0');
  for (let index = 1; index <= SET_ASIDE_FILE_LIMIT + 1; index += 1)
    await damage(`{"torn":${index}`);
  const names = await readdir(dirname(path));
  expect(names.filter((name) => name.includes(".unread-"))).toHaveLength(SET_ASIDE_FILE_LIMIT);
  const notes = resolve(dirname(path), "hosted-launch-restores.json");
  const kept = JSON.parse(await readFile(notes, "utf8")) as { notes: unknown[] };
  expect(kept.notes).toHaveLength(SET_ASIDE_FILE_LIMIT);
  const [item] = await told();
  expect(item!.files!.every((file) => file.restored === 0)).toBe(true);
});

it("asks the owner only for a folder that cannot be listed", async () => {
  const { root } = await repository();
  const folder = dirname(hostedLaunchRecordsPath());
  await mkdir(folder, { recursive: true });
  // Its files still open by name; only the list of them is refused.
  await chmod(folder, 0o300);
  try {
    const { items } = await inspectOperatingAttention({ repositoryRoot: root });
    expect(items.filter((item) => item.kind === "launch_records_set_aside")).toMatchObject([
      {
        state: "action_required",
        files: null,
        since: null,
        attribution: { actor: "owner", consequence: "owner_host_file", requiresUserAction: true },
      },
    ]);
  } finally {
    await chmod(folder, 0o700);
  }
});

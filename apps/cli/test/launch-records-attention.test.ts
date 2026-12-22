import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { expect, it } from "vitest";

import {
  hostedLaunchRecordsPath,
  markHostedWorkspaceRetired,
} from "../src/hosted-launch-records.js";
import { setAsideFiles } from "../src/hosted-launch-set-aside.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

it("shows a launch-record file that was set aside in the operating attention report (ADR-0869)", async () => {
  const { root } = await repository();
  const path = hostedLaunchRecordsPath();
  const told = async () =>
    (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
      (item) => item.kind === "launch_records_set_aside",
    );
  expect(await told()).toEqual([]);

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '{"records":[', { mode: 0o600 });
  await markHostedWorkspaceRetired(path, "wsp_none", new Date().toISOString());
  const [kept] = await setAsideFiles(path);
  expect(await told()).toMatchObject([
    {
      paths: [kept!.path],
      blocking: false,
      attribution: { actor: "owner", consequence: "owner_host_file", requiresUserAction: true },
    },
  ]);

  await rm(kept!.path);
  expect(await told()).toEqual([]);
});

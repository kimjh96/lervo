import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error The repository service script intentionally remains plain ESM.
import { runtimeServiceTargetPath } from "../../../scripts/distribution/render-runtime-service.mjs";

import { hostUpgradeLayout } from "../src/host-upgrade-layout.js";
import { stoppedServiceNotice } from "../src/stopped-service-notice.js";
import {
  stoppedServices,
  type KeptService,
  type KeptServiceHost,
} from "../src/stopped-services.js";

const SEEN = Date.parse("2027-01-01T08:12:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A process number no process of this computer has. */
const GONE = 2_147_483_000;
const KNOWLEDGE: KeptService = "knowledge-host";
const FOLLOWER: KeptService = "host-follow";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-stopped-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe("the services Lervo keeps running", () => {
  const host = (): KeptServiceHost => ({
    homeDirectory: home,
    platform: "darwin",
    environment: { LERVO_USER_STATE_DIRECTORY: resolve(home, "state") },
    layout: hostUpgradeLayout({ homeDirectory: home, platform: "darwin" }),
  });
  const write = async (path: string, text: string) => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, text, { mode: 0o600 });
  };
  const install = (runtime: KeptService) =>
    write(
      runtimeServiceTargetPath({ manager: "launchd", runtime, instance: null }, home) as string,
      "definition",
    );
  const resident = (pid: number) =>
    write(
      resolve(home, "state", "knowledge-host-resident.json"),
      JSON.stringify({
        schemaVersion: 1,
        pid,
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
        launch: "service",
        role: "active",
        repositories: [],
        scan: { startedAt: null, completedAt: null, repositoryRoot: null },
      }),
    );

  it("are off when they are installed and no process of theirs lives", async () => {
    expect(await stoppedServices(host())).toEqual([]);
    await Promise.all([install(KNOWLEDGE), install(FOLLOWER)]);
    expect(await stoppedServices(host())).toEqual([KNOWLEDGE, FOLLOWER]);
    await resident(GONE);
    await write(host().layout.follow.lockPath, `${GONE}\n`);
    expect(await stoppedServices(host())).toEqual([KNOWLEDGE, FOLLOWER]);
    await resident(process.pid);
    expect(await stoppedServices(host())).toEqual([FOLLOWER]);
    await write(host().layout.follow.lockPath, `${process.pid}\n`);
    expect(await stoppedServices(host())).toEqual([]);
  });

  it("are not called off when what one wrote of itself does not read, or an upgrade runs", async () => {
    await Promise.all([install(KNOWLEDGE), install(FOLLOWER)]);
    await write(resolve(home, "state", "knowledge-host-resident.json"), "{");
    expect(await stoppedServices(host())).toEqual([FOLLOWER]);
    await write(host().layout.lockPath, `${process.pid}\n`);
    expect(await stoppedServices(host())).toBeNull();
  });
});

describe("the notice of a service that is off", () => {
  const at = (milliseconds: number, stopped: readonly KeptService[] = [KNOWLEDGE]) =>
    stoppedServiceNotice({
      stopped,
      path: resolve(home, "stopped-services.json"),
      platform: "darwin",
      now: new Date(SEEN + milliseconds),
    });

  it("waits five minutes, then names the service, since when, and the command", async () => {
    expect(await at(0)).toBeNull();
    expect(await at(5 * MINUTE - 1)).toBeNull();
    const notice = await at(5 * MINUTE);
    expect(notice?.text).toContain("service_not_running: the Lervo knowledge host");
    expect(notice?.text).toContain("2027-01-01T08:12:00.000Z");
    expect(notice?.text).toContain("launchctl kickstart gui/$(id -u)/com.lervo.knowledge.host");
  });

  it("goes to one agent at a time, each with twice the time of the one before", async () => {
    await at(0);
    const asked = await Promise.all([at(5 * MINUTE), at(5 * MINUTE), at(5 * MINUTE)]);
    const [first, ...others] = asked.filter((each) => each !== null);
    expect(others).toEqual([]);
    await first!.shown();
    expect(await at(5 * MINUTE + HOUR - 1)).toBeNull();
    const second = await at(5 * MINUTE + HOUR);
    expect(second?.text).toContain("the next 2 hours");
    await second!.shown();
    expect(await at(5 * MINUTE + 3 * HOUR - 1)).toBeNull();
    expect(await at(5 * MINUTE + 3 * HOUR)).not.toBeNull();
  });

  it("goes to the next agent when its text was never shown", async () => {
    await at(0);
    expect(await at(5 * MINUTE)).not.toBeNull();
    expect(await at(6 * MINUTE)).toBeNull();
    expect((await at(7 * MINUTE))?.text).toContain("the next hour");
  });

  it("is told at least once a day, however many agents left it", async () => {
    await at(0);
    let now = 5 * MINUTE;
    for (let day = 0; day < 9; day += 1) {
      const notice = await at(now);
      expect(notice).not.toBeNull();
      await notice!.shown();
      now += 24 * HOUR;
    }
  });

  it("forgets a service that runs again, and begins anew when it stops again", async () => {
    await at(0);
    await (await at(5 * MINUTE))!.shown();
    expect(await at(6 * MINUTE, [])).toBeNull();
    expect(await at(7 * MINUTE)).toBeNull();
    expect(await at(11 * MINUTE)).toBeNull();
    expect((await at(12 * MINUTE))?.text).toContain("the next hour");
  });

  it("tells of two services together, and of a second one on its own", async () => {
    await at(0);
    await (await at(5 * MINUTE))!.shown();
    expect(await at(6 * MINUTE, [KNOWLEDGE, FOLLOWER])).toBeNull();
    const later = await at(11 * MINUTE, [KNOWLEDGE, FOLLOWER]);
    expect(later?.text).toContain("com.lervo.host.follow");
    expect(later?.text).not.toContain("com.lervo.knowledge.host");
  });

  it("starts over from a state that does not read", async () => {
    await writeFile(resolve(home, "stopped-services.json"), "{");
    expect(await at(0)).toBeNull();
    expect(await at(5 * MINUTE)).not.toBeNull();
  });
});

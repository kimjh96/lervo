import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { BaseSequencer } from "vitest/node";

import { readCiTestDurationProfile } from "./ci-test-duration-profile.mjs";
import { assignCiTestShards } from "./ci-test-shards.mjs";

const profileUrl = new URL("../ci-test-durations.json", import.meta.url);

/**
 * Places files by profile weights, which are test plus collection time once the profile comes from
 * test ledgers (ADR-0565); selection and isolation stay Vitest's own. The plan hands every shard of
 * a run the same profile measured on recent main runs in `LERVO_CI_TEST_PROFILE` (ADR-0779); a run
 * without one, and a local run, places by the committed profile.
 */
export default class CiTestSequencer extends BaseSequencer {
  #profile;

  profile() {
    const measured = process.env.LERVO_CI_TEST_PROFILE;
    this.#profile ??= readCiTestDurationProfile(
      JSON.parse(measured ? measured : readFileSync(profileUrl, "utf8")),
    );
    return this.#profile;
  }

  path(file) {
    return relative(this.ctx.config.root, file.moduleId).replaceAll("\\", "/");
  }

  async shard(files) {
    const { index, count } = this.ctx.config.shard;
    const specifications = files.map((file) => ({
      id: `${file.project.name}:${file.moduleId}`,
      path: this.path(file),
    }));
    const selected = new Set(assignCiTestShards(specifications, this.profile(), count)[index - 1]);
    return files.filter((file) => selected.has(`${file.project.name}:${file.moduleId}`));
  }

  /** Starts the slowest known files first so both workers of a shard finish close together. */
  async sort(files) {
    const { weights, defaultWeight } = this.profile();
    const weight = (file) => weights[this.path(file)] ?? defaultWeight;
    return (await super.sort(files)).sort((left, right) => weight(right) - weight(left));
  }
}

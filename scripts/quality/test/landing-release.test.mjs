import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { takeOwnSteps } from "../lib/landing-own-steps.mjs";
import { requestDescription } from "../lib/landing-queue.mjs";
import { isRelease, isReleaseTagged, RELEASE_WAITS } from "../lib/landing-release.mjs";
import { requestAndDrive } from "./fixtures/drive-landing.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n\n## Risk and recovery\n";
const RELEASE = 9;
const RELEASE_HEAD = `h${RELEASE}`;
const preparation = (part) => ({
  author: "lervo-release[bot]",
  subject: `chore(${part}): prepare release`,
});

/** A queue with pull requests `numbers` and a tagged release candidate that all ask to land. */
async function queueWithRelease(numbers, { options, release } = {}) {
  let clock = 0;
  const logs = [];
  const double = landingGitHubDouble({ now: () => (clock += 1), ...options });
  const ask = (number) =>
    double.github.writeStatus(`h${number}`, "pending", requestDescription({ review }));
  for (const number of numbers) {
    double.add(number);
    await ask(number);
  }
  double.add(RELEASE, { branch: "lervo/release-cli", ...release });
  double.state.tagged.add(RELEASE_HEAD);
  const run = (overrides = {}) =>
    takeOwnSteps({
      github: double.github,
      afterMerge: async () => {},
      template,
      readMainRed: () => ({ status: "none" }),
      readProofStop: () => null,
      log: (line) => logs.push(line),
      sleep: async () => {},
      now: () => (clock += 1),
      ...overrides,
    });
  return { ...double, ask, run, logs, askRelease: () => ask(RELEASE) };
}

describe("a release in the landing queue", () => {
  it("leaves an open landing its check and merges before the next one opens", async () => {
    const queue = await queueWithRelease([1, 2]);
    await queue.run();
    const [landing] = queue.landings();
    await queue.askRelease();
    await queue.ask(3);
    queue.add(3);
    assert.deepEqual(await queue.run(), ["verifying"]);
    queue.finishRuns();
    assert.deepEqual(await queue.run(), ["merged", "merged", "opened"]);
    assert.deepEqual(queue.state.main, ["h1", "h2", RELEASE_HEAD]);
    assert.equal(queue.state.pullRequests.get(landing.number).merged, true);
    assert.deepEqual(queue.joined(), [[3]]);
    assert.equal(queue.state.runs.length, 2);
  });

  it("throws the check of an open landing away when it merges beside the queue", async () => {
    const queue = await queueWithRelease([1, 2]);
    await queue.run();
    await queue.github.merge(RELEASE, RELEASE_HEAD);
    queue.finishRuns();
    assert.deepEqual(await queue.run(), ["main_moved", "opened"]);
  });

  it("merges alone without a check, once GitHub computed its merge state", async () => {
    const queue = await queueWithRelease([], { release: { mergeState: "UNKNOWN" } });
    await queue.askRelease();
    const sleep = async () => {
      queue.state.pullRequests.get(RELEASE).mergeState = "CLEAN";
    };
    assert.deepEqual(await queue.run({ sleep }), ["merged", "empty"]);
    assert.deepEqual(queue.state.main, [RELEASE_HEAD]);
    assert.equal(queue.state.runs.length, 0);
  });

  it("waits while it is held or GitHub takes in another merge, and holds back no other head", async () => {
    const held = await queueWithRelease([1, 2]);
    held.state.heldHeads.add(RELEASE_HEAD);
    await held.askRelease();
    assert.deepEqual(await held.run(), ["opened"]);
    assert.deepEqual(held.joined(), [[1, 2]]);

    const alone = await queueWithRelease([], { options: { held: 2 } });
    await alone.askRelease();
    assert.deepEqual(await alone.run(), [RELEASE_WAITS]);
    assert.match(alone.logs[0], /^landing_merge_refused: GitHub did not merge #9\. HTTP 405/u);
    assert.deepEqual(await alone.run(), ["merged", "empty"]);
  });

  it("is tried once more in the same step when GitHub refuses it right after another merge", async () => {
    const queue = await queueWithRelease([1, 2]);
    await queue.run();
    await queue.askRelease();
    queue.add(3);
    await queue.ask(3);
    queue.finishRuns();
    const { merge } = queue.github;
    let refusals = 1;
    const github = {
      ...queue.github,
      merge: async (number, head) =>
        head === RELEASE_HEAD && refusals-- > 0
          ? { refused: { status: 405, cause: "HTTP 405" } }
          : merge(number, head),
    };
    const pauses = [];
    const steps = await queue.run({ github, sleep: async (ms) => pauses.push(ms) });
    assert.deepEqual(steps, ["merged", "merged", "opened"]);
    assert.equal(pauses.length, 1);
  });

  it("is known by its tip, whatever its branch is called", async () => {
    for (const part of ["cli", "ade"]) {
      const release = { branch: "sena/release-inside-small-pr", tip: preparation(part) };
      const queue = await queueWithRelease([1, 2], { release });
      await queue.askRelease();
      assert.deepEqual(await queue.run(), ["merged", "opened"]);
      assert.deepEqual(queue.state.main, [RELEASE_HEAD]);
      assert.deepEqual(queue.joined(), [[1, 2]]);
    }
  });

  it("leaves the queue with the reason when it can never merge this way", async () => {
    const reasonOf = async (values, change = () => {}) => {
      const queue = await queueWithRelease([1], values);
      change(queue.state);
      await queue.askRelease();
      assert.deepEqual(await queue.run(), ["opened"]);
      assert.deepEqual(queue.joined(), [[1]]);
      return queue.state.statuses.get(RELEASE_HEAD).description.split(":")[0];
    };
    const untag = (state) => state.tagged.clear();
    assert.equal(await reasonOf({}, untag), "landing_release_untagged");
    const release = { mergeState: "DIRTY" };
    assert.equal(await reasonOf({ release }), "landing_release_conflicts");
    const options = { forbids: (heads) => heads.includes(RELEASE_HEAD) };
    assert.equal(await reasonOf({ options }), "landing_merge_refused");
  });

  it("does not merge after its requester withdrew, nor while main may be red", async () => {
    const queue = await queueWithRelease([]);
    await queue.askRelease();
    const readMainRed = () => ({ status: "red" });
    assert.deepEqual(await queue.run({ readMainRed }), ["main_red"]);
    await queue.github.writeStatus(RELEASE_HEAD, "error", "landing_withdrawn: x");
    assert.deepEqual(await queue.run(), ["empty"]);
    assert.deepEqual(queue.state.main, []);

    // What the queue writes over a withdrawal carries a link and does not undo it.
    const asked = requestDescription({ review });
    await queue.github.writeStatus(RELEASE_HEAD, "pending", asked, "pull/1001");
    await queue.run();
    assert.deepEqual(queue.state.main, []);
  });

  it("is not a pull request that only looks like one", () => {
    const branch = "sena/release";
    assert.equal(isRelease({ branch, tip: preparation("cli") }), true);
    assert.equal(isRelease({ branch, tip: { ...preparation("cli"), author: "kim" } }), false);
    assert.equal(isRelease({ branch, tip: { ...preparation("cli"), subject: "fix: x" } }), false);
    assert.equal(isRelease({ branch, tip: null }), false);
    assert.equal(isRelease({ branch: "lervo/release-cli", tip: null }), true);
  });
});

describe("asking for a release to land", () => {
  const drive = (double, log = () => {}) =>
    requestAndDrive({
      github: double.github,
      number: RELEASE,
      head: RELEASE_HEAD,
      review,
      template,
      readMainRed: () => ({ status: "none" }),
      readProofStop: () => null,
      log,
      sleep: async () => double.finishRuns(),
    });

  it("is refused before its tag, and writes nothing", async () => {
    const inFeature = { branch: "sena/release-inside-small-pr", tip: preparation("cli") };
    for (const release of [{ branch: "lervo/release-ade" }, inFeature]) {
      const double = landingGitHubDouble();
      double.add(RELEASE, release);
      const { code, exitCode } = await drive(double);
      assert.deepEqual([code, exitCode], ["landing_release_untagged", 2]);
      assert.equal(double.state.statuses.size, 0);
    }
  });

  it("says what it waits for, and ends when it is on main", async () => {
    const queue = await queueWithRelease([1, 2]);
    await queue.run();
    const logs = [];
    const { code } = await drive(queue, (line) => logs.push(line));
    assert.equal(code, "landing_landed");
    assert.ok(logs.some((line) => /^landing_release_waits: #9 merges when #\d+ has/u.test(line)));
  });
});

describe("the tag of a release", () => {
  const head = "a".repeat(40);
  const tags = (...lines) => ({
    git: () => ({ status: 0, stdout: lines.join("\n"), stderr: "" }),
    head,
  });

  it("counts when a CLI or an ADE release tag names exactly the head", () => {
    const tag = "b".repeat(40);
    assert.equal(
      isReleaseTagged(tags(`${tag}\trefs/tags/v1.2.3`, `${head}\trefs/tags/v1.2.3^{}`)),
      true,
    );
    assert.equal(isReleaseTagged(tags(`${head}\trefs/tags/ade-v0.27.39`)), true);
    assert.equal(isReleaseTagged(tags(`${tag}\trefs/tags/v1.2.3`)), false);
    assert.equal(isReleaseTagged(tags(`${head}\trefs/tags/keep/v1.2.3`)), false);
    assert.equal(isReleaseTagged(tags(`${head}\trefs/tags/v1.2.3-rc.1`)), false);
  });

  it("is unread, not missing, when Git gives no answer", () => {
    const git = () => ({ status: 128, stdout: "", stderr: "no route" });
    assert.throws(() => isReleaseTagged({ git, head }), /landing_release_tags_unread.*no route/u);
  });
});

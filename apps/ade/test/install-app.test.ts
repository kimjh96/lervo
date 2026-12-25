import { describe, expect, it } from "vitest";

// @ts-expect-error The install steps are a plain build script without type declarations.
import { installApp, stampOf, stopMessage } from "../scripts/install-steps.mjs";

type Run = { status: number; stdout: string };
type Answer = (key: string, count: number) => Run | undefined;
type Options = { cwd?: string; env?: Record<string, string> };

const COMMIT = "3d9aef82f0a1b2c3d4e5f60718293a4b5c6d7e8f";
const STAMP = "20261208T0215Z";
const PATHS = {
  root: "/repo",
  target: "/target",
  applications: "/Applications",
  releases: "/releases",
};
const BUILT = "/target/release/bundle/macos/Lervo.app";
const INSTALLED = "/Applications/Lervo.app";
const STAGED = `/Applications/.Lervo.app.installing-${STAMP}`;
const RELEASE = "/releases/ade-0.26.2";
const KEPT = `${RELEASE}/replaced-Lervo.app-${STAMP}`;
const GATE_PASSED =
  "long-conversation-light: 0 misses\nlong-conversation-dark: 0 misses\nreal-app check: passed\n";

/** What a Mac with a good `ade-v0.26.2` tag answers to each command. */
function usual(key: string): Run {
  if (key === "git rev-parse") return { status: 0, stdout: `${COMMIT}\n` };
  if (key === "node scripts/check-real-app.mjs") return { status: 0, stdout: GATE_PASSED };
  if (key === "/usr/libexec/PlistBuddy") return { status: 0, stdout: "0.26.2\n" };
  return { status: 0, stdout: "" };
}

/**
 * A Mac that records every effect in order, one line each. `answer` replaces the usual answer for
 * a command, `installed` says whether an app is already in `/Applications`, `failRename` names the
 * paths whose rename fails, and `failWrite` fails writing the install record. `releases` is what
 * the release directories hold, and `failRemove` names the paths that cannot be removed or listed.
 */
function mac({
  answer = () => undefined,
  installed = true,
  failRename = [],
  failWrite = false,
  releases = {},
  failRemove = [],
}: {
  answer?: Answer;
  installed?: boolean;
  failRename?: string[];
  failWrite?: boolean;
  releases?: Record<string, string[]>;
  failRemove?: string[];
} = {}) {
  const files: Record<string, string[]> = structuredClone(releases);
  const effects: string[] = [];
  const environments: Record<string, Record<string, string> | undefined> = {};
  const counts = new Map<string, number>();
  return {
    effects,
    environments,
    run(command: string, args: string[], options: Options = {}) {
      const node = command === process.execPath;
      const key =
        node || command === "git" || command === "pnpm"
          ? `${node ? "node" : command} ${args[0]}`
          : command;
      const count = counts.get(key) ?? 0;
      counts.set(key, count + 1);
      effects.push(node ? key : [command, ...args].join(" "));
      environments[key] = options.env;
      return answer(key, count) ?? usual(key);
    },
    temporaryDirectory: () => "/scratch/tree",
    exists: (path: string) => path === INSTALLED && installed,
    list(path: string) {
      if (failRemove.includes(path)) throw new Error(`EACCES: cannot list ${path}`);
      return path === PATHS.releases
        ? Object.keys(files)
        : (files[path.slice(PATHS.releases.length + 1)] ?? []);
    },
    mkdir(path: string) {
      effects.push(`mkdir ${path}`);
    },
    rename(from: string, to: string) {
      effects.push(`rename ${from} ${to}`);
      if (failRename.includes(from)) throw new Error(`EXDEV: cannot move ${from}`);
      if (to === KEPT) (files["ade-0.26.2"] ??= []).push(KEPT.slice(RELEASE.length + 1));
    },
    remove(path: string) {
      effects.push(`remove ${path}`);
      if (failRemove.includes(path)) throw new Error(`EACCES: cannot remove ${path}`);
    },
    writeFile(path: string, text: string) {
      effects.push(`write ${path} ${text}`);
      if (failWrite) throw new Error("ENOSPC: no space left");
    },
    hashes: () => ({ Lervo: "a".repeat(64), "lervo-session-host": "b".repeat(64) }),
    now: () => new Date("2026-12-08T02:15:30.000Z"),
  };
}

/** The effects that bundle, or touch `/Applications` or the release directory. */
const installing = (effects: string[]) =>
  effects.filter((line) => /^(ditto|mkdir|rename|write) |bundle-app\.mjs/u.test(line));
const copying = (effects: string[]) =>
  effects.filter((line) => /^(ditto|rename|write) /u.test(line));

function refusal(run: () => unknown) {
  try {
    run();
  } catch (error) {
    return error as Error & { code: string; app: string };
  }
  throw new Error("the install did not refuse");
}

describe("the ADE install command (pli_770246de)", () => {
  it("names files by minute, as the release directory already does", () => {
    expect(stampOf(new Date("2026-12-08T02:15:30.000Z"))).toBe(STAMP);
  });

  it("refuses any ref that is not an ade-v tag before running anything", () => {
    const fake = mac();
    for (const ref of ["v0.26.2", "main", "ade-v0.26", "ade-v0.26.2-rc.1", "3d9aef82f"])
      expect(refusal(() => installApp(ref, PATHS, fake)).code).toBe("ade_install_tag_invalid");
    expect(fake.effects).toEqual([]);
  });

  it("refuses a tag origin does not have, before making a worktree", () => {
    const fake = mac({
      answer: (key) => (key === "git fetch" ? { status: 1, stdout: "" } : undefined),
    });
    expect(refusal(() => installApp("ade-v0.26.2", PATHS, fake)).code).toBe(
      "ade_install_tag_unknown",
    );
    expect(fake.effects.some((line) => line.startsWith("git worktree"))).toBe(false);
  });

  it("refuses the install when the real-app check fails, and leaves the installed app alone", () => {
    const fake = mac({
      answer: (key) =>
        key === "node scripts/check-real-app.mjs"
          ? { status: 1, stdout: "long-conversation-dark: 3 misses\nreal-app check: FAILED\n" }
          : undefined,
    });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error.code).toBe("ade_install_gate_failed");
    expect(error.message).toContain("real-app check: FAILED");
    expect(installing(fake.effects)).toEqual([]);
    expect(fake.effects.some((line) => line.startsWith("codesign"))).toBe(false);
    expect(fake.effects.at(-1)).toBe("git worktree remove --force /scratch/tree");
  });

  it("checks and builds only the tag's commit, in a worktree with no changes", () => {
    const fake = mac();
    installApp("ade-v0.26.2", PATHS, fake);
    const gate = fake.effects.indexOf("node scripts/check-real-app.mjs");
    expect(fake.effects.slice(0, gate)).toEqual([
      "git fetch --quiet origin refs/tags/ade-v0.26.2:refs/tags/ade-v0.26.2",
      "git rev-parse --verify ade-v0.26.2^{commit}",
      `git worktree add --detach /scratch/tree ${COMMIT}`,
      "git rev-parse HEAD",
      "git status --porcelain",
      "pnpm install --frozen-lockfile --prefer-offline",
    ]);
    expect(fake.effects[gate + 1]).toBe("node scripts/bundle-app.mjs");
    expect(fake.environments["node scripts/bundle-app.mjs"]).toEqual({
      LERVO_ADE_REQUIRE_SIGNING: "1",
    });
  });

  it("refuses when the build changed the worktree, before copying anything", () => {
    const fake = mac({
      answer: (key, count) =>
        key === "git status" && count === 1
          ? { status: 0, stdout: " M pnpm-lock.yaml\n" }
          : undefined,
    });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error.code).toBe("ade_install_tree_changed");
    expect(error.message).toContain("after building");
    expect(copying(fake.effects)).toEqual([]);
  });

  it("refuses a worktree that is not at the tag's commit, before building", () => {
    const fake = mac({
      answer: (key, count) =>
        key === "git rev-parse" && count === 1
          ? { status: 0, stdout: `${"0".repeat(40)}\n` }
          : undefined,
    });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error.code).toBe("ade_install_tree_changed");
    expect(error.message).toContain("before building");
    expect(fake.effects.some((line) => line.startsWith("pnpm"))).toBe(false);
  });

  it("refuses a built bundle whose signature fails, before copying it", () => {
    const fake = mac({
      answer: (key, count) =>
        key === "codesign" && count === 0 ? { status: 1, stdout: "invalid signature" } : undefined,
    });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error.code).toBe("ade_install_signature_invalid");
    expect(fake.effects).toContain(`codesign --verify --deep --strict ${BUILT}`);
    expect(copying(fake.effects)).toEqual([]);
  });

  it("removes the copy from /Applications when its signature fails", () => {
    const fake = mac({
      answer: (key, count) =>
        key === "codesign" && count === 1 ? { status: 1, stdout: "invalid signature" } : undefined,
    });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error).toMatchObject({ code: "ade_install_signature_invalid", app: "unchanged" });
    expect(installing(fake.effects).slice(-1)).toEqual([`ditto ${BUILT} ${STAGED}`]);
    expect(fake.effects).toContain(`remove ${STAGED}`);
  });

  it("refuses a bundle whose version is not the tag's, before copying anything", () => {
    const fake = mac({
      answer: (key) =>
        key === "/usr/libexec/PlistBuddy" ? { status: 0, stdout: "0.26.1\n" } : undefined,
    });
    expect(refusal(() => installApp("ade-v0.26.2", PATHS, fake)).code).toBe(
      "ade_install_version_mismatch",
    );
    expect(copying(fake.effects)).toEqual([]);
  });

  it("installs by rename after the check passed, keeps the replaced app, and records the tag's commit", () => {
    const fake = mac();
    const record = installApp("ade-v0.26.2", PATHS, fake);
    expect(installing(fake.effects).map((line) => line.split(" {")[0])).toEqual([
      "node scripts/bundle-app.mjs",
      `ditto ${BUILT} ${STAGED}`,
      `mkdir ${RELEASE}`,
      `rename ${INSTALLED} ${KEPT}`,
      `rename ${STAGED} ${INSTALLED}`,
      `write ${RELEASE}/installed-${STAMP}.json`,
    ]);
    expect(fake.effects).toContain(`codesign --verify --deep --strict ${STAGED}`);
    expect(record).toMatchObject({
      tag: "ade-v0.26.2",
      version: "0.26.2",
      commit: COMMIT,
      app: INSTALLED,
      replaced: KEPT,
      gate: GATE_PASSED.trimEnd().split("\n"),
    });
    const written = fake.effects.find((line) => line.startsWith("write ")) ?? "";
    expect(JSON.parse(written.slice(written.indexOf("{")))).toEqual(record);
    expect(fake.effects.at(-1)).toBe("git worktree remove --force /scratch/tree");
  });

  describe("the apps earlier installs replaced (pli_f4c19a7b)", () => {
    const older = "/releases/ade-0.26.1/replaced-Lervo.app-20261207T0900Z";
    const oldest = "/releases/ade-0.26.10/replaced-Lervo.app-20261201T0900Z";
    const releases = {
      "ade-0.26.1": ["replaced-Lervo.app-20261207T0900Z", "installed-20261207T0900Z.json"],
      "ade-0.26.10": ["replaced-Lervo.app-20261201T0900Z"],
      "v0.99.1": ["replaced-Lervo.app-20261101T0900Z"],
      ".DS_Store": [],
    };
    const removals = (effects: string[]) => effects.filter((line) => line.startsWith("remove "));

    it("keeps only the app this install replaced, and touches nothing else there", () => {
      const fake = mac({ releases });
      const record = installApp("ade-v0.26.2", PATHS, fake);
      expect(removals(fake.effects)).toEqual([`remove ${oldest}`, `remove ${older}`]);
      expect(record.earlierReplaced).toEqual({ removed: [oldest, older], failed: [] });
      // The new app is in place before any way back to an older one goes.
      expect(fake.effects.indexOf(`remove ${oldest}`)).toBeGreaterThan(
        fake.effects.indexOf(`rename ${STAGED} ${INSTALLED}`),
      );
    });

    it("keeps the newest by its stamp when this install replaced none", () => {
      const fake = mac({ releases, installed: false });
      installApp("ade-v0.26.2", PATHS, fake);
      expect(removals(fake.effects)).toEqual([`remove ${oldest}`]);
    });

    it("installs, and names the app it could not remove, when a removal fails", () => {
      const fake = mac({ releases, failRemove: [oldest] });
      const record = installApp("ade-v0.26.2", PATHS, fake);
      expect(record.replaced).toBe(KEPT);
      expect(record.earlierReplaced).toEqual({
        removed: [older],
        failed: [{ path: oldest, reason: `EACCES: cannot remove ${oldest}` }],
      });
    });

    it("installs, and names the directory, when the release directories cannot be read", () => {
      const fake = mac({ releases, failRemove: ["/releases"] });
      expect(installApp("ade-v0.26.2", PATHS, fake).earlierReplaced).toEqual({
        removed: [],
        failed: [{ path: "/releases", reason: "EACCES: cannot list /releases" }],
      });
    });

    it("removes none when the new app could not take its place", () => {
      const fake = mac({ releases, failRename: [STAGED] });
      refusal(() => installApp("ade-v0.26.2", PATHS, fake));
      expect(removals(fake.effects)).toEqual([`remove ${STAGED}`]);
    });
  });

  it("puts the installed app back when the new one cannot take its place", () => {
    const fake = mac({ failRename: [STAGED] });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error).toMatchObject({ code: "ade_install_swap_failed", app: "unchanged" });
    expect(fake.effects.filter((line) => /^(rename|remove) /u.test(line))).toEqual([
      `rename ${INSTALLED} ${KEPT}`,
      `rename ${STAGED} ${INSTALLED}`,
      `rename ${KEPT} ${INSTALLED}`,
      `remove ${STAGED}`,
    ]);
    expect(fake.effects.some((line) => line.startsWith("write "))).toBe(false);
  });

  it("refuses before the swap when the old app cannot move to the release directory (pli_86067955)", () => {
    const fake = mac({ failRename: [INSTALLED] });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error).toMatchObject({ code: "ade_install_keep_failed", app: "unchanged" });
    expect(fake.effects.filter((line) => /^(rename|remove) /u.test(line))).toEqual([
      `rename ${INSTALLED} ${KEPT}`,
      `remove ${STAGED}`,
    ]);
  });

  it("says the app is missing, and where the old one is, when the way back fails too", () => {
    const fake = mac({ failRename: [STAGED, KEPT] });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error).toMatchObject({ code: "ade_install_restore_failed", app: "missing" });
    expect(error.message).toContain(KEPT);
  });

  it("says the new build is installed when only its record cannot be written", () => {
    const fake = mac({ failWrite: true });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error).toMatchObject({ code: "ade_install_record_failed", app: "new" });
    expect(fake.effects).not.toContain(`remove ${STAGED}`);
  });

  it("leaves the installed app in place on every refusal before the swap", () => {
    const failing: Answer[] = [
      (key) => (key === "node scripts/check-real-app.mjs" ? { status: 1, stdout: "" } : undefined),
      (key) => (key === "node scripts/bundle-app.mjs" ? { status: 1, stdout: "" } : undefined),
      (key) => (key === "ditto" ? { status: 1, stdout: "" } : undefined),
      (key, count) => (key === "codesign" && count === 1 ? { status: 1, stdout: "" } : undefined),
    ];
    for (const answer of failing) {
      const fake = mac({ answer });
      expect(refusal(() => installApp("ade-v0.26.2", PATHS, fake)).app).toBe("unchanged");
      expect(fake.effects.some((line) => line.startsWith(`rename ${INSTALLED}`))).toBe(false);
    }
  });

  it("installs on a Mac with no Lervo yet and records that nothing was replaced", () => {
    const fake = mac({ installed: false });
    const record = installApp("ade-v0.26.2", PATHS, fake);
    expect(record.replaced).toBeNull();
    expect(fake.effects.filter((line) => /^(rename|remove) /u.test(line))).toEqual([
      `rename ${STAGED} ${INSTALLED}`,
    ]);
  });

  it("removes the copy and says nothing changed when a first install cannot take its place", () => {
    const fake = mac({ installed: false, failRename: [STAGED] });
    const error = refusal(() => installApp("ade-v0.26.2", PATHS, fake));
    expect(error).toMatchObject({ code: "ade_install_swap_failed", app: "unchanged" });
    expect(error.message).toContain(`${STAGED} could not move to ${INSTALLED}`);
    expect(fake.effects.filter((line) => /^(rename|remove|write) /u.test(line))).toEqual([
      `rename ${STAGED} ${INSTALLED}`,
      `remove ${STAGED}`,
    ]);
  });

  it("prints why the install stopped and what /Applications/Lervo.app is then (pli_86067955)", () => {
    const stopped = (options: Parameters<typeof mac>[0]) =>
      stopMessage(
        refusal(() => installApp("ade-v0.26.2", PATHS, mac(options))),
        "ade-v0.26.2",
      );
    expect(stopped({ failRename: [INSTALLED] })).toBe(
      `ade_install_keep_failed: ${INSTALLED} could not move to ${KEPT}: EXDEV: cannot move ${INSTALLED}\n` +
        "/Applications/Lervo.app is unchanged.\n",
    );
    expect(stopped({ failWrite: true })).toBe(
      "ade_install_record_failed: ade-v0.26.2 is installed, but its record was not written: ENOSPC: no space left\n" +
        "/Applications/Lervo.app is the ade-v0.26.2 build.\n",
    );
    expect(stopped({ failRename: [STAGED, KEPT] })).toMatch(
      /\n\/Applications\/Lervo\.app is missing: move the old app named above back to it\.\n$/u,
    );
    const unexpected = new TypeError("hashes is not a function");
    expect(stopMessage(unexpected, "ade-v0.26.2")).toBe(
      `${unexpected.stack}\nThe install stopped on an unexpected error: check /Applications/Lervo.app.\n`,
    );
  });
});

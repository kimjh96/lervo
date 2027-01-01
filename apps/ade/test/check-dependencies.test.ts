import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error The dependency check is a plain build script without type declarations.
import {
  checkDependencies,
  dependenciesChanged,
  readAdvisories,
} from "../scripts/check-dependencies.mjs";

describe("the check of the Rust dependencies (ADR-1216)", () => {
  const run = (rules: boolean, open: string[], changed?: () => boolean) => {
    const letStand = vi.fn();
    const passed = checkDependencies({
      rulesPass: () => rules,
      advisories: () => open,
      changed,
      letStand,
    });
    return { passed, stands: letStand.mock.calls.length > 0 };
  };

  it("passes without a word when nothing is denied", () => {
    for (const changed of [undefined, () => true, () => false])
      expect(run(true, [], changed)).toEqual({ passed: true, stands: false });
  });

  it("lets an advisory stand only when the change touches no dependency", () => {
    const open = ["RUSTSEC-0000-0001"];
    expect(run(true, open, () => false)).toEqual({ passed: true, stands: true });
    expect(run(true, open, () => true)).toEqual({ passed: false, stands: false });
    expect(run(true, open)).toEqual({ passed: false, stands: false });
  });

  it("fails on a ban, a license, or a source whatever the change touches", () => {
    expect(run(false, ["RUSTSEC-0000-0001"], () => false)).toEqual({
      passed: false,
      stands: false,
    });
  });
});

describe("the answer of cargo deny about advisories", () => {
  // The lines cargo-deny 0.22.0 wrote for each case on 2027-01-01, shortened.
  const line = (type: string, fields: object) => `${JSON.stringify({ type, fields })}\n`;
  const summary = (errors: number) => line("summary", { advisories: { errors } });
  const unfetched = {
    status: 1,
    stderr: line("log", { level: "ERROR", message: "failed to fetch advisory database" }),
  };
  const found = {
    status: 1,
    stderr:
      line("diagnostic", {
        severity: "error",
        code: "vulnerability",
        message: "A deadlock",
        labels: [{ span: "zbus 6.5.0" }],
        advisory: { id: "RUSTSEC-2026-0752", url: "https://example.invalid/752" },
      }) + summary(1),
  };
  const passed = { status: 0, stderr: summary(0) };

  it("names each advisory once the check reached its end", () => {
    expect(readAdvisories(() => passed)).toEqual([]);
    expect(readAdvisories(() => found)).toEqual([
      "RUSTSEC-2026-0752: A deadlock (zbus 6.5.0) https://example.invalid/752",
    ]);
  });

  it("asks again when the list could not be fetched", () => {
    const ask = vi.fn().mockReturnValueOnce(unfetched).mockReturnValueOnce(unfetched);
    expect(readAdvisories(ask.mockReturnValue(passed))).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it("fails, and names no advisory, when the check never reaches its end", () => {
    const ask = vi.fn(() => unfetched);
    expect(() => readAdvisories(ask)).toThrow(
      /^ade_advisories_unread: .*Run the job again.*\n.*failed to fetch/u,
    );
    expect(ask).toHaveBeenCalledTimes(3);
    const notStarted = { status: null, stderr: null, error: new Error("spawnSync cargo ENOENT") };
    expect(() => readAdvisories(() => notStarted)).toThrow(
      /^ade_advisories_unread: .*\nspawnSync/u,
    );
    const brokenOff = { status: 1, stderr: found.stderr.slice(0, 40) };
    expect(() => readAdvisories(() => brokenOff)).toThrow(/^ade_advisories_unread: /u);
    // Exit code 0 without a summary is no answer either.
    expect(() => readAdvisories(() => ({ status: 0, stderr: "" }))).toThrow("unread");
  });
});

describe("whether a change touches the dependencies", () => {
  let cwd: string;
  let base: string;
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
      ].concat(args),
      { cwd, encoding: "utf8" },
    ).trim();
  const commit = (path: string, text: string) => {
    writeFileSync(join(cwd, path), text);
    git("add", "-A");
    git("commit", "-q", "-m", path);
  };

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "lervo-ade-dependencies-"));
    git("init", "-q");
    mkdirSync(join(cwd, "shell/inner"), { recursive: true });
    commit("Cargo.lock", "one");
    base = git("rev-parse", "HEAD");
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("says so for the lockfile, the policy, and a manifest at any depth", () => {
    for (const path of ["Cargo.lock", "deny.toml", "Cargo.toml", "shell/inner/Cargo.toml"]) {
      commit(path, `two of ${path}`);
      expect(dependenciesChanged(base, { cwd }), path).toBe(true);
      git("reset", "-q", "--hard", base);
    }
  });

  it("reads the commits, not what a tool wrote into the checkout", () => {
    writeFileSync(join(cwd, "Cargo.lock"), "rewritten");
    expect(dependenciesChanged(base, { cwd })).toBe(false);
    commit("Cargo.lock", "two");
    writeFileSync(join(cwd, "Cargo.lock"), "one");
    expect(dependenciesChanged(base, { cwd })).toBe(true);
  });

  it("does not for any other file", () => {
    commit("shell/main.rs", "fn main() {}");
    expect(dependenciesChanged(base, { cwd })).toBe(false);
  });

  it("fails when Git does not know the base", () => {
    expect(() => dependenciesChanged("0".repeat(40), { cwd })).toThrow(
      /^ade_dependency_base_unread: .*Fetch that commit.*\n0{40}: \S/u,
    );
  });
});

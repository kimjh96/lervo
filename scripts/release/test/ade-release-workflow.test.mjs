import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflowPath = resolve(import.meta.dirname, "../../../.github/workflows/ade-release.yml");
const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

describe("ADE release workflow", () => {
  it("tags the preparation commit even when ADE intent merged after it", async () => {
    const steps = parse(await readFile(workflowPath, "utf8")).jobs.tag.steps;
    const checkout = steps.find(({ name }) => name === "Check out repository");
    expect(checkout.with["fetch-depth"]).toBe(0);
    const preparationStep = steps.find(({ name }) => name === "Check out the preparation commit");
    const tagStep = steps.find(({ name }) => name === "Tag the prepared release");
    expect(steps.indexOf(preparationStep)).toBeLessThan(steps.indexOf(tagStep));

    const root = await mkdtemp(resolve(tmpdir(), "lervo-ade-release-"));
    roots.push(root);
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
        },
      }).trim();
    git("init", "--quiet", "--initial-branch=main");
    const write = async (path, text) => {
      await mkdir(resolve(root, path, ".."), { recursive: true });
      await writeFile(resolve(root, path), text);
    };
    const commit = (message) => {
      git("add", ".");
      git("commit", "--quiet", "-m", message);
      return git("rev-parse", "HEAD");
    };
    const checkOut = () =>
      execFileSync("bash", ["-c", preparationStep.run], { cwd: root, encoding: "utf8" });
    await write("apps/ade/package.json", '{"version":"0.1.0"}\n');
    await write(".changes/ade/current-release.md", "# 0.1.0\n");
    commit("chore(ade): prepare release");
    await write("apps/ade/package.json", '{"version":"0.2.0"}\n');
    await write(".changes/ade/current-release.md", "# 0.2.0\n");
    const preparation = commit("chore(ade): prepare release");
    // After it: ADE intent, and someone's edit of the notes; neither is the preparation.
    await write(".changes/ade/relint_later.yaml", "impact: patch\n");
    commit("feat(ade): later change");
    await write(".changes/ade/current-release.md", "# 0.2.0, fixed\n");
    commit("docs(ade): fix a typo in the notes");

    checkOut();
    expect(git("rev-parse", "HEAD")).toBe(preparation);

    // A version that no preparation sets fails instead of tagging another commit.
    git("checkout", "--quiet", "main");
    await write("apps/ade/package.json", '{"version":"0.3.0"}\n');
    commit("chore(ade): bump without preparing");
    expect(checkOut).toThrow();
  });
});

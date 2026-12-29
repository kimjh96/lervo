import { access, chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

import { initialKnowledgePolicyText } from "@lervo/project";
import { listRegisteredRepositories } from "@lervo/repository-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { storeRecordedAuthority } from "../src/knowledge-host-authority.js";
import { cloneFolderName, newProjectFolderName } from "../src/project-add.js";
import { runCli } from "../src/main.js";

const roots: string[] = [];
let state: string;
const previous = process.env.LERVO_USER_STATE_DIRECTORY;

beforeEach(async () => {
  state = await mkdtemp(resolve(tmpdir(), "lervo-project-add-state-"));
  roots.push(state);
  // The registry and the projects location live here, never in the host's own state.
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  if (previous === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = previous;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-project-add-"));
  roots.push(root);
  return root;
}

async function run(args: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli([...args, "--json"], {
    cwd,
    stdout: (message: string) => out.push(message),
    stderr: (message: string) => err.push(message),
  });
  return { code, value: JSON.parse((code === 0 ? out : err).join("")) as Record<string, unknown> };
}

const git = (cwd: string, ...arguments_: string[]) =>
  execFileSync("git", ["-C", cwd, ...arguments_], { encoding: "utf8" }).trim();

const isFile = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("adding a project", () => {
  it("names new folders from ASCII words and links from their last part", () => {
    expect(newProjectFolderName("Todo App with reminders")).toBe("todo-app-with-reminders");
    expect(newProjectFolderName("할 일 앱", new Date("2026-11-26T00:00:00Z"))).toMatch(
      /^project-20261126-[0-9a-f]{4}$/u,
    );
    expect(cloneFolderName("git@github.com:acme/argo.git")).toBe("argo");
    expect(cloneFolderName("https://github.com/acme/argo/")).toBe("argo");
  });

  it("makes a plain folder a registered project, with Git and Lervo initialized", async () => {
    const root = await workspace();
    const folder = join(root, "plain");
    await mkdir(folder);
    const added = await run(["project", "add", "--folder", folder, "--write"], root);
    expect(added).toMatchObject({
      code: 0,
      value: { source: "folder", gitInitialized: true, lervoInitialized: true },
    });
    expect(await isFile(join(folder, ".git"))).toBe(true);
    expect(await isFile(join(folder, ".lervo/project.yaml"))).toBe(true);
    const registered = await listRegisteredRepositories(join(state, "repositories.json"));
    expect(registered.map((entry) => entry.projectId)).toContain(added.value.projectId);
    // The owner's folder is never committed for them.
    expect(git(folder, "rev-list", "-n", "1", "--all")).toBe("");
  });

  it("says once that it started background knowledge upkeep", async () => {
    const root = await workspace();
    const add = async (name: string) => {
      await mkdir(join(root, name));
      const out: string[] = [];
      const code = await runCli(["project", "add", "--folder", join(root, name), "--write"], {
        cwd: root,
        stdout: (message: string) => out.push(message),
        stderr: (message: string) => out.push(message),
      });
      expect(code).toBe(0);
      return out.join("");
    };
    // As outside a test: `lervo init` inside the command onboards, and its output is not shown.
    vi.stubEnv("NODE_ENV", "production");
    const started = "Lervo started background knowledge upkeep for every project on this host.";
    const first = await add("first");
    expect(first).toContain(started);
    // The hooks that carry owner rules went in too, and the owner hears which files changed.
    expect(first).toMatch(
      /^terminal hooks: installed, not committed: .*\.claude\/settings\.json/mu,
    );
    expect(await isFile(join(root, "first/.codex/hooks.json"))).toBe(true);
    expect(await add("second")).not.toContain(started);
  }, 120_000);

  it("packages a cloned Lervo project's skills, as lervo init would", async () => {
    const root = await workspace();
    const origin = join(root, "origin");
    await mkdir(join(origin, ".agents/skills/notes"), { recursive: true });
    await writeFile(
      join(origin, ".agents/skills/notes/SKILL.md"),
      "---\nname: notes\ndescription: Keeps notes.\n---\n\n# Notes\n",
    );
    expect((await run(["project", "add", "--folder", origin, "--write"], root)).code).toBe(0);
    // As a project committed before its knowledge moved: its policy still is `lervo init`'s text.
    const policy = ".lervo/knowledge/policy.yaml";
    await writeFile(join(origin, policy), initialKnowledgePolicyText);
    git(origin, "add", ".agents", ".lervo/project.yaml", policy);
    git(
      origin,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "-qm",
      "Start",
    );
    const clone = join(root, "clone");
    git(root, "clone", "--quiet", origin, clone);
    expect(await isFile(join(clone, ".lervo/capabilities"))).toBe(false);
    // Another registry, as when the owner adds the clone after unregistering the first checkout.
    process.env.LERVO_USER_STATE_DIRECTORY = await workspace();
    const added = await run(["project", "add", "--folder", clone, "--write"], root);
    // Lervo leaves its hooks uncommitted, so this clone came without them and gets its own.
    expect(added).toMatchObject({
      code: 0,
      value: { lervoInitialized: false, terminalHooks: { status: "installed" } },
    });
    expect(await isFile(join(clone, ".claude/settings.json"))).toBe(true);
    // Its knowledge moved to this host's store, and the file somebody else committed is unchanged.
    expect(await storeRecordedAuthority(clone)).toBe("store");
    expect(await readFile(join(clone, policy), "utf8")).toBe(initialKnowledgePolicyText);
    expect(await readdir(join(clone, ".lervo/capabilities/packages"))).toEqual([
      expect.stringContaining("notes"),
    ]);
  });

  it("starts a new project in the projects location, keeping the given name", async () => {
    const root = await workspace();
    const into = join(root, "projects");
    expect(
      (await run(["project", "location", "--set", into, "--write"], root)).value,
    ).toMatchObject({
      path: into,
    });
    const added = await run(["project", "add", "--new", "할 일 앱", "--write"], root);
    expect(added.code).toBe(0);
    expect(added.value.displayName).toBe("할 일 앱");
    expect(String(added.value.root).startsWith(into)).toBe(true);
    const profile = JSON.parse(
      await readFile(join(String(added.value.root), ".lervo/project-profile.json"), "utf8"),
    ) as { displayName: string };
    expect(profile.displayName).toBe("할 일 앱");
    // A new project starts with a commit, which holds the profile, so work can start at once.
    const created = String(added.value.root);
    expect(git(created, "log", "--format=%s")).toBe("Start the project with Lervo");
    expect(git(created, "ls-files")).toContain(".lervo/project-profile.json");
    expect(git(created, "status", "--porcelain")).toBe("");
  });

  it("says which hook files a new project's first commit holds, and what their undo leaves", async () => {
    const root = await workspace();
    const output: string[] = [];
    const io = {
      cwd: root,
      stdout: (message: string) => output.push(message),
      stderr: (message: string) => output.push(message),
    };
    vi.stubEnv("NODE_ENV", "production");
    expect(
      await runCli(["project", "add", "--new", "Hook demo", "--into", root, "--write"], io),
    ).toBe(0);
    const said = output.join("");
    const created = join(root, "hook-demo");
    const line = /^terminal hooks: installed, in the first commit: (?<paths>.+)$/mu.exec(said);
    const paths = line!.groups!.paths!.split(", ");
    expect(paths).toContain(".claude/settings.json");
    for (const path of paths) expect(git(created, "ls-files", path)).toBe(path);
    expect(said).not.toContain("not committed");
    expect(said).toContain("leaves the committed files as changes for you to commit");
  }, 120_000);

  it("removes a new project's folder when adding it fails", async () => {
    const root = await workspace();
    const into = join(root, "projects");
    expect((await run(["project", "location", "--set", into, "--write"], root)).code).toBe(0);
    // A user state directory others can read makes the registry refuse the project.
    await chmod(state, 0o755);
    const added = await run(["project", "add", "--new", "Broken start", "--write"], root);
    expect(added.code).toBe(1);
    expect(await isFile(join(into, "broken-start"))).toBe(false);
  });

  it("clones a link once and leaves nothing behind when cloning fails", async () => {
    const root = await workspace();
    const origin = join(root, "argo.git");
    execFileSync("git", ["init", "--quiet", "--bare", origin]);
    const into = join(root, "projects");
    const cloned = await run(
      ["project", "add", "--clone", origin, "--into", into, "--write"],
      root,
    );
    expect(cloned).toMatchObject({ code: 0, value: { source: "clone", name: "argo" } });
    // The same repository again names the clone already there, with or without `.git`.
    for (const link of [origin, origin.replace(/\.git$/u, ".git/"), origin.replace(/\.git$/u, "")])
      expect(
        (await run(["project", "add", "--clone", link, "--into", into, "--write"], root)).value,
      ).toMatchObject({ error: "project_already_cloned" });
    // A folder of that name that is no clone of the link is only in the way.
    const other = join(root, "other", "argo.git");
    execFileSync("git", ["init", "--quiet", "--bare", other]);
    expect(
      (await run(["project", "add", "--clone", other, "--into", into, "--write"], root)).value,
    ).toMatchObject({
      error: "project_folder_exists",
    });
    const missing = join(root, "missing.git");
    expect(
      (await run(["project", "add", "--clone", missing, "--into", into, "--write"], root)).value,
    ).toMatchObject({
      error: "project_clone_failed",
    });
    expect(await isFile(join(into, "missing"))).toBe(false);
  });

  it("refuses a projects location inside a Git work tree", async () => {
    const root = await workspace();
    // A checkout at ~/lervo is also ~/Lervo on a case-insensitive Mac.
    const checkout = join(root, "lervo");
    await mkdir(checkout);
    git(checkout, "init", "--quiet");
    const inside = join(checkout, "projects");
    expect(
      (await run(["project", "location", "--set", inside, "--write"], root)).value,
    ).toMatchObject({ error: "projects_location_invalid" });
    expect(
      (await run(["project", "add", "--new", "Todo app", "--into", checkout, "--write"], root))
        .value,
    ).toMatchObject({ error: "projects_location_invalid" });
    expect(await isFile(join(checkout, "todo-app"))).toBe(false);
  });

  it("refuses without --write or with two sources", async () => {
    const root = await workspace();
    expect((await run(["project", "add", "--new", "x"], root)).value).toMatchObject({
      error: "write_required",
    });
    expect(
      (await run(["project", "add", "--new", "x", "--folder", root, "--write"], root)).value,
    ).toMatchObject({ error: "project_argument_missing" });
  });
});

import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repository = resolve(import.meta.dirname, "../../..");
/** Names the Cargo the ADE builds with; elsewhere a machine's own default runs. */
const TOOLCHAIN = "apps/ade/rust-toolchain.toml";
/** The first Cargo that keeps intermediate builds apart from finished programs. */
const [NEEDED_MAJOR, NEEDED_MINOR] = [1, 91];

/** A program with a dash in its name, which Cargo gives its integration tests in a variable's name. */
const DASHED = "sample-host";

/** Whether the ADE's Cargo reads `build.build-dir`; an older one ignores it. */
function cargoSharesBuilds(): boolean {
  const run = spawnSync("cargo", ["--version"], {
    cwd: join(repository, "apps/ade"),
    encoding: "utf8",
  });
  const version = /^cargo (\d+)\.(\d+)/u.exec(run.stdout ?? "");
  if (version === null) return false;
  const [major, minor] = [Number(version[1]), Number(version[2])];
  return major > NEEDED_MAJOR || (major === NEEDED_MAJOR && minor >= NEEDED_MINOR);
}

/**
 * Two worktrees of one small workspace, with the repository's own Cargo configuration and one
 * Cargo home. They differ in what the library answers and in one Clippy finding, and the second's
 * files are older than the first's build, so Cargo's file times alone call its build fresh.
 */
describe.skipIf(!cargoSharesBuilds())(
  "worktrees that share the Rust build cache (ADR-0870)",
  () => {
    let place: string;
    const ade = (name: string) => join(place, name, "apps/ade");
    const cargo = (name: string, ...args: string[]) => {
      const { CARGO_TARGET_DIR: _, CARGO_BUILD_BUILD_DIR: __, ...environment } = process.env;
      const run = spawnSync("cargo", ["--offline", ...args], {
        cwd: ade(name),
        encoding: "utf8",
        env: { ...environment, CARGO_HOME: join(place, "home") },
      });
      return { status: run.status, stdout: run.stdout, output: `${run.stdout}${run.stderr}` };
    };

    function worktree(name: string, library: string) {
      const root = ade(name);
      for (const directory of ["src", "tests"])
        mkdirSync(join(root, directory), { recursive: true });
      cpSync(join(repository, ".cargo"), join(place, name, ".cargo"), { recursive: true });
      cpSync(join(repository, TOOLCHAIN), join(place, name, TOOLCHAIN));
      const files = {
        "Cargo.toml":
          '[package]\nname = "sample"\nversion = "0.0.0"\nedition = "2021"\n' +
          '[[bin]]\nname = "sample"\npath = "src/main.rs"\n' +
          `[[bin]]\nname = "${DASHED}"\npath = "src/main.rs"\n`,
        "src/lib.rs": `${library}\n#[test]\nfn answers() { println!("tested {}", answer()); }\n`,
        "src/main.rs": 'fn main() { println!("ran {}", sample::answer()); }\n',
        "tests/program.rs": `#[test]
fn runs() {
    let run = std::process::Command::new(env!("CARGO_BIN_EXE_${DASHED}")).output().unwrap();
    print!("{}", String::from_utf8(run.stdout).unwrap());
}
`,
      };
      for (const [path, text] of Object.entries(files)) {
        writeFileSync(join(root, path), text);
        utimesSync(join(root, path), 1_700_000_000, 1_700_000_000);
      }
    }

    beforeAll(() => {
      place = realpathSync(mkdtempSync(join(tmpdir(), "lervo-build-cache-")));
      worktree("first", 'pub fn answer() -> &\'static str { return "first"; }');
      worktree("second", 'pub fn answer() -> &\'static str { "second" }');
    });
    afterAll(() => rmSync(place, { recursive: true, force: true }));

    it("each runs and tests its own source, and keeps only finished programs of its own", () => {
      for (const name of ["first", "second", "first"]) {
        expect(cargo(name, "run", "--quiet", "--bin", "sample").stdout).toBe(`ran ${name}\n`);
        expect(cargo(name, "test", "--lib", "--", "--nocapture").output).toContain(
          `tested ${name}`,
        );
        expect(existsSync(join(ade(name), "target/debug/sample"))).toBe(true);
        expect(existsSync(join(ade(name), "target/debug/deps"))).toBe(false);
      }
      expect(readdirSync(join(place, "home/lervo-ade-build/debug"))).toContain("deps");
    }, 120_000);

    it("an integration test finds a program whose name holds a dash, its own worktree's", () => {
      for (const name of ["first", "second"])
        expect(cargo(name, "test", "--test", "program", "--", "--nocapture").output).toContain(
          `ran ${name}`,
        );
    }, 120_000);

    it("each sees its own Clippy findings", () => {
      if (cargo("first", "clippy", "--version").status !== 0)
        throw new Error("cargo clippy is not installed, so its findings were not compared");
      for (const [name, found] of [
        ["first", true],
        ["second", false],
        ["first", true],
      ] as const)
        expect(cargo(name, "clippy").output.includes("needless_return")).toBe(found);
    }, 120_000);

    it("refuses a prune while a build holds the cache, and leaves it due", () => {
      const directory = join(place, "home/lervo-ade-build");
      const lock = join(directory, "debug/.cargo-build-lock");
      const hold = process.platform === "darwin" ? ["lockf", "-k", lock] : ["flock", lock];
      const script = join(repository, "apps/ade/scripts/prune-build-cache.mjs");
      const environment = { ...process.env, CARGO_HOME: join(place, "home") };
      const held = spawnSync(
        hold[0] as string,
        [...hold.slice(1), process.execPath, script, "--when-due"],
        { encoding: "utf8", env: environment },
      );
      expect(held.stderr).toContain("not pruned, a build is using it; still due");
      execFileSync(process.execPath, [script, "--when-due"], { env: environment, stdio: "ignore" });
      expect(existsSync(join(directory, ".lervo-pruned"))).toBe(true);
    }, 60_000);

    it("holds the lock of a profile the cache does not have yet, while it prunes", () => {
      const directory = join(place, "home/lervo-ade-build");
      const lock = join(directory, "release/.cargo-build-lock");
      rmSync(join(directory, "release"), { recursive: true, force: true });
      // Runs inside the prune itself: tries the lock a first release build would take.
      const probe = join(place, "probe.mjs");
      const answer = join(place, "answer");
      const take =
        process.platform === "darwin"
          ? ["lockf", "-k", "-s", "-t", "0", lock, "true"]
          : ["flock", "-n", "-E", "75", lock, "true"];
      writeFileSync(
        probe,
        `import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const [command, ...rest] = ${JSON.stringify(take)};
if (process.argv.includes("--holding"))
  writeFileSync(${JSON.stringify(answer)}, String(spawnSync(command, rest).status));
`,
      );
      execFileSync(process.execPath, [join(repository, "apps/ade/scripts/prune-build-cache.mjs")], {
        env: {
          ...process.env,
          CARGO_HOME: join(place, "home"),
          NODE_OPTIONS: `--import=${pathToFileURL(probe).href}`,
        },
        stdio: "ignore",
      });
      expect(readFileSync(answer, "utf8")).toBe("75");
      expect(spawnSync(take[0] as string, take.slice(1)).status).toBe(0);
    }, 60_000);
  },
);

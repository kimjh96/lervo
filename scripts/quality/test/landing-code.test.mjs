import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

import { DRIVER_MODULE, LandingCodeError, mainLandingCode } from "../lib/landing-code.mjs";
import { PULL_REQUEST_TEMPLATE } from "../lib/landing-pull-request.mjs";
import { gitPort } from "../lib/main-red-marker.mjs";

const repository = resolve(import.meta.dirname, "../../..");
const LIBRARY = "scripts/quality/lib";
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** `main` with today's landing code, and an old checkout from before that code existed. */
function oldCheckout() {
  const root = mkdtempSync(join(tmpdir(), "landing-code-test-"));
  roots.push(root);
  const [remote, author, checkout, temporary] = ["remote", "author", "checkout", "unpacked"].map(
    (name) => join(root, name),
  );
  mkdirSync(temporary);
  const git = (cwd, ...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "init", "--quiet", "--initial-branch=main", author);
  git(author, "remote", "add", "origin", remote);
  const publish = (message) => {
    git(author, "add", "-A");
    git(author, "commit", "--quiet", "--allow-empty", "-m", message);
    git(author, "push", "--quiet", "origin", "main");
    return git(author, "rev-parse", "HEAD");
  };
  publish("before");
  git(root, "clone", "--quiet", remote, checkout);
  cpSync(join(repository, LIBRARY), join(author, LIBRARY), { recursive: true });
  mkdirSync(join(author, ".github"));
  cpSync(join(repository, PULL_REQUEST_TEMPLATE), join(author, PULL_REQUEST_TEMPLATE));
  const logs = [];
  const code = mainLandingCode({
    ...{ git: gitPort(checkout), temporary },
    log: (line) => logs.push(line),
  });
  return { code, logs, author, checkout, remote, temporary, publish, git };
}

describe("the code a landing runs (ADR-1080)", () => {
  it("is main's own in a checkout that is behind it, and leaves that checkout alone", async () => {
    const at = oldCheckout();
    const main = at.publish("the landing code");
    const before = at.git(at.checkout, "for-each-ref");
    const { landingDriver, landingCommand } = await at.code.load();
    assert.equal(typeof landingDriver, "function");
    assert.deepEqual(landingCommand(["rejoin", "--landing", "7", "--cause", "pli_1"]), {
      ...{ mode: "rejoin", landing: 7, cause: "pli_1" },
    });
    assert.deepEqual(at.logs, [`landing_code main ${main}`]);
    assert.equal(at.git(at.checkout, "status", "--porcelain"), "");
    assert.equal(at.git(at.checkout, "for-each-ref"), before);
    assert.deepEqual(readdirSync(at.checkout), [".git"]);
  });

  it("changes when main's landing code changes, and only then", async () => {
    const at = oldCheckout();
    at.publish("the landing code");
    const first = await at.code.load();
    at.publish("something else");
    assert.equal(await at.code.load(), first);
    appendFileSync(join(at.author, DRIVER_MODULE), "\nexport const added = true;\n");
    const main = at.publish("newer landing code");
    assert.equal((await at.code.load()).added, true);
    assert.equal(at.logs.at(-1), `landing_code main ${main}`);
    assert.equal(at.logs.length, 2);
  });

  it("is refused, never replaced by the checkout's, when main's cannot be read", async () => {
    const at = oldCheckout();
    await assert.rejects(at.code.load(), LandingCodeError);
    at.publish("the landing code");
    await at.code.load();
    rmSync(at.remote, { recursive: true });
    await assert.rejects(at.code.load(), LandingCodeError);
  });

  it("is deleted once the command ends", async () => {
    const at = oldCheckout();
    at.publish("the landing code");
    await at.code.load();
    assert.equal(readdirSync(at.temporary).length, 1);
    at.code.remove();
    assert.deepEqual(readdirSync(at.temporary), []);
  });
});

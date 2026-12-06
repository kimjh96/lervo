// Builds the desktop application with the session host inside it. The shell starts the session
// host from beside its own executable (ADE session host protocol, "Transport"), so the bundle
// carries `lervo-session-host` as a Tauri external binary, which Tauri places there without its
// target suffix. The binary is staged in src-tauri/binaries/, which Git ignores, and only the
// configuration this script passes names it, so `cargo build`, Clippy, and the tests never need it.
//
// On macOS the app icon is the Icon Composer document `src-tauri/icons/AppIcon.icon`, which Xcode's
// asset compiler turns into `Assets.car`, named by `CFBundleIconName` in `src-tauri/Info.plist`.
// macOS 26 draws it with its icon styles, and earlier macOS reads `icons/icon.icns`. Without Xcode
// the bundle carries the `.icns` alone.
//
// Usage: pnpm --filter @lervo/ade bundle [tauri build options], such as `--bundles app`.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { cargoEnvironment } from "./shared-target.mjs";
import { rerunHolding } from "./target-lock.mjs";

const root = join(import.meta.dirname, "..");

/** The Rust target `rustc -vV` reports as its host, such as `aarch64-apple-darwin`. */
export function hostTarget(rustcVersion) {
  const target = /^host: (\S+)$/mu.exec(rustcVersion)?.[1];
  if (target === undefined) throw new Error("rustc -vV reported no host target");
  return target;
}

/** The name Tauri looks for when it bundles the session host for `target`. */
export function stagedName(target) {
  return `lervo-session-host-${target}${target.includes("-windows-") ? ".exe" : ""}`;
}

/** The session host's executable, from the JSON messages of `cargo build`. */
export function builtExecutable(messages) {
  for (const line of messages.split("\n")) {
    if (!line.startsWith("{")) continue;
    const message = JSON.parse(line);
    if (
      message.reason === "compiler-artifact" &&
      message.target?.name === "lervo-session-host" &&
      typeof message.executable === "string"
    )
      return message.executable;
  }
  throw new Error("cargo build reported no lervo-session-host executable");
}

/** The bundle configuration with the compiled app icon placed in the app's resources. */
export function withAppIcon(configuration, assetCatalog) {
  const bundle = configuration.bundle ?? {};
  const macOS = bundle.macOS ?? {};
  return {
    ...configuration,
    bundle: {
      ...bundle,
      macOS: { ...macOS, files: { ...macOS.files, "Resources/Assets.car": assetCatalog } },
    },
  };
}

/**
 * The identity the bundle is signed with on macOS. An ad-hoc signature (`-`) changes with every
 * build, so macOS treats each update as a new app and drops its Screen Recording grant though
 * Settings still shows it on. A certificate identity gives every build one designated requirement.
 * `LERVO_ADE_SIGNING_IDENTITY` names one; otherwise the host's single valid code-signing identity is
 * used. With none, or several and none named, the bundle stays ad-hoc and says so.
 */
export function signingIdentity(named, foundIdentities) {
  if (named !== undefined && named !== "") return { identity: named, source: "named" };
  const identities = [
    ...new Set(
      [...foundIdentities.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"[^"]+"$/gmu)].map(
        (match) => match[1],
      ),
    ),
  ];
  if (identities.length === 1) return { identity: identities[0], source: "keychain" };
  return {
    identity: "-",
    source: identities.length === 0 ? "ad_hoc_no_identity" : "ad_hoc_several_identities",
  };
}

/**
 * A build meant for installing on this Mac must keep the Screen Recording grant, so with
 * `LERVO_ADE_REQUIRE_SIGNING=1` it fails instead of falling back to an ad-hoc signature.
 */
export function requireSigned(signing, required) {
  if (signing.identity === "-" && required === "1")
    throw new Error(`ade_signing_identity_required: ${signing.source}`);
}

/** The bundle configuration signed with `identity`. */
export function withSigningIdentity(configuration, identity) {
  const bundle = configuration.bundle ?? {};
  return {
    ...configuration,
    bundle: { ...bundle, macOS: { ...bundle.macOS, signingIdentity: identity } },
  };
}

/** Reads the host's valid code-signing identities, or none off macOS or when they cannot be read. */
function hostSigningIdentities() {
  if (process.platform !== "darwin") return "";
  try {
    return execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
    });
  } catch {
    return "";
  }
}

/** Xcode's developer directory when its asset compiler can run, or undefined. */
function xcodeDeveloperDirectory() {
  for (const directory of [undefined, "/Applications/Xcode.app/Contents/Developer"]) {
    const env =
      directory === undefined ? process.env : { ...process.env, DEVELOPER_DIR: directory };
    try {
      execFileSync("xcrun", ["actool", "--version"], { env, stdio: "ignore" });
      return env;
    } catch {
      // Try the next location.
    }
  }
  return undefined;
}

/** Compiles the app icon into `Assets.car` in `staging`, or returns undefined without Xcode. */
function compileAppIcon(staging) {
  if (process.platform !== "darwin") return undefined;
  const env = xcodeDeveloperDirectory();
  if (env === undefined) {
    process.stderr.write("Xcode's actool is unavailable; the bundle carries icon.icns alone.\n");
    return undefined;
  }
  const output = join(staging, "app-icon");
  mkdirSync(output, { recursive: true });
  execFileSync(
    "xcrun",
    [
      "actool",
      join(root, "src-tauri/icons/AppIcon.icon"),
      "--compile",
      output,
      "--platform",
      "macosx",
      "--minimum-deployment-target",
      "11.0",
      "--app-icon",
      "AppIcon",
      "--output-partial-info-plist",
      join(output, "partial.plist"),
    ],
    { env, stdio: ["ignore", "ignore", "inherit"] },
  );
  const catalog = join(output, "Assets.car");
  return existsSync(catalog) ? catalog : undefined;
}

// The whole bundle holds the shared build cache, so the session host it builds is the one it ships
// (`target-lock.mjs`).
const held =
  import.meta.url === `file://${process.argv[1]}`
    ? rerunHolding(
        fileURLToPath(import.meta.url),
        process.argv.slice(2),
        process.env,
        cargoEnvironment(root).CARGO_TARGET_DIR,
      )
    : null;
if (held !== null) process.exitCode = held;
else if (import.meta.url === `file://${process.argv[1]}`) {
  const target = hostTarget(execFileSync("rustc", ["-vV"], { cwd: root, encoding: "utf8" }));
  const messages = execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "-p",
      "lervo-session-host",
      "--message-format=json-render-diagnostics",
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: cargoEnvironment(root),
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 << 20,
    },
  );
  const staging = join(root, "src-tauri/binaries");
  mkdirSync(staging, { recursive: true });
  copyFileSync(builtExecutable(messages), join(staging, stagedName(target)));
  const catalog = compileAppIcon(staging);
  const signing = signingIdentity(process.env.LERVO_ADE_SIGNING_IDENTITY, hostSigningIdentities());
  requireSigned(signing, process.env.LERVO_ADE_REQUIRE_SIGNING);
  process.stderr.write(
    signing.identity === "-"
      ? `The bundle is signed ad hoc (${signing.source}); macOS will ask for Screen Recording again after this update.\n`
      : `The bundle is signed with ${signing.identity} (${signing.source}).\n`,
  );
  const base = JSON.parse(readFileSync(join(root, "src-tauri/tauri.bundle.conf.json"), "utf8"));
  const signed = withSigningIdentity(base, signing.identity);
  const configuration = join(staging, "tauri.bundle.conf.json");
  writeFileSync(
    configuration,
    `${JSON.stringify(catalog === undefined ? signed : withAppIcon(signed, catalog), null, 2)}\n`,
  );
  const options = process.argv.slice(2);
  execFileSync(
    "pnpm",
    [
      "tauri",
      "build",
      "--config",
      configuration,
      ...(options[0] === "--" ? options.slice(1) : options),
    ],
    { cwd: root, stdio: "inherit" },
  );
}

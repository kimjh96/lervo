import { describe, expect, it } from "vitest";

// @ts-expect-error The bundle build is a plain build script without type declarations.
import {
  builtExecutable,
  hostTarget,
  requireSigned,
  signingIdentity,
  stagedName,
  withAppIcon,
  withSigningIdentity,
} from "../scripts/bundle-app.mjs";

describe("the application bundle build", () => {
  it("stages the session host under the name Tauri looks for on the build's target", () => {
    const target = hostTarget("rustc 1.92.0\nbinary: rustc\nhost: aarch64-apple-darwin\n");
    expect(target).toBe("aarch64-apple-darwin");
    expect(stagedName(target)).toBe("lervo-session-host-aarch64-apple-darwin");
    expect(stagedName("x86_64-pc-windows-msvc")).toBe(
      "lervo-session-host-x86_64-pc-windows-msvc.exe",
    );
    expect(() => hostTarget("rustc 1.92.0\n")).toThrow("no host target");
  });

  it("takes the session host's executable from cargo's messages", () => {
    const messages = [
      JSON.stringify({ reason: "compiler-artifact", target: { name: "libc" }, executable: null }),
      "warning: rendered diagnostics stay on stderr",
      JSON.stringify({
        reason: "compiler-artifact",
        target: { name: "lervo-session-host" },
        executable: "/repo/target/release/lervo-session-host",
      }),
      JSON.stringify({ reason: "build-finished", success: true }),
    ].join("\n");
    expect(builtExecutable(messages)).toBe("/repo/target/release/lervo-session-host");
    expect(() => builtExecutable(messages.split("\n")[0])).toThrow("no lervo-session-host");
  });

  it("places the compiled app icon in the app's resources and keeps the rest", () => {
    const base = {
      bundle: { externalBin: ["binaries/lervo-session-host"], macOS: { signingIdentity: "-" } },
    };
    expect(withAppIcon(base, "/stage/app-icon/Assets.car")).toEqual({
      bundle: {
        externalBin: ["binaries/lervo-session-host"],
        macOS: {
          signingIdentity: "-",
          files: { "Resources/Assets.car": "/stage/app-icon/Assets.car" },
        },
      },
    });
    expect(base.bundle.macOS).toEqual({ signingIdentity: "-" });
  });

  it("signs with one stable identity so macOS keeps the app's Screen Recording grant", () => {
    const one = `  1) ${"A".repeat(40)} "Apple Development: Owner (TEAM)"\n     1 valid identities found\n`;
    const two = `${one}  2) ${"B".repeat(40)} "Developer ID Application: Owner (TEAM)"\n`;
    expect(signingIdentity(undefined, one)).toEqual({
      identity: "A".repeat(40),
      source: "keychain",
    });
    expect(signingIdentity("Named", two)).toEqual({ identity: "Named", source: "named" });
    expect(signingIdentity(undefined, two)).toEqual({
      identity: "-",
      source: "ad_hoc_several_identities",
    });
    expect(signingIdentity(undefined, "     0 valid identities found\n")).toEqual({
      identity: "-",
      source: "ad_hoc_no_identity",
    });
    const adHoc = { identity: "-", source: "ad_hoc_several_identities" };
    expect(() => requireSigned(adHoc, "1")).toThrow(
      "ade_signing_identity_required: ad_hoc_several_identities",
    );
    expect(() => requireSigned(adHoc, undefined)).not.toThrow();
    expect(() =>
      requireSigned({ identity: "A".repeat(40), source: "keychain" }, "1"),
    ).not.toThrow();
    expect(
      withSigningIdentity({ bundle: { macOS: { signingIdentity: "-" } } }, "A".repeat(40)),
    ).toEqual({ bundle: { macOS: { signingIdentity: "A".repeat(40) } } });
  });
});

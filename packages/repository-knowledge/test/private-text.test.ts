import { describe, expect, it } from "vitest";
import { withoutPrivateText } from "../src/private-text.js";

const keys = ["password", "TOKEN", "Secret", "api_key", "Authorization", "cookie", "PRIVATE_KEY"];
describe("text without its private parts", () => {
  it.each(keys)("drops nested JSON values under %s without masking", (key) => {
    const input = {
      safe: "public",
      nested: [{ [key]: { value: "fixture-credential" }, ok: true }],
    };
    const output = withoutPrivateText(JSON.stringify(input, null, 2));
    expect(JSON.parse(output)).toEqual({ safe: "public", nested: [{ ok: true }] });
    expect(output).not.toContain("fixture-credential");
  });
  it("recognizes escaped JSON keys and JSON inside a text value", () => {
    expect(withoutPrivateText('{"\\u0070assword":"fixture-credential"}')).toBe("{}");
    const input = JSON.stringify({ reply: 'Result: {"password":"fixture-credential"}', ok: true });
    expect(JSON.parse(withoutPrivateText(input))).toEqual({ reply: "", ok: true });
  });
  it("drops fenced or incomplete JSON with multiline secret values", () => {
    expect(
      withoutPrivateText('```json\n{"password": {\n"value": "fixture-credential"\n}}\n```'),
    ).toBe("");
    expect(withoutPrivateText('{"password":\n"fixture-credential"')).toBe("");
    expect(withoutPrivateText('```json\n{"\\u0070assword":"fixture-credential"}\n```')).toBe("");
  });
  it("also drops textual credentials and preserves public text", () => {
    expect(withoutPrivateText("Public.\npassword=fixture-credential\nDone.")).toBe(
      "Public.\nDone.",
    );
    expect(withoutPrivateText('{"public":"value"}')).toBe('{"public":"value"}');
  });
  it("removes complete secret lines and private-key blocks", () => {
    const secret = "sk-" + "x".repeat(24);
    const text = `Useful step.\nAPI_TOKEN=${secret}\n-----BEGIN PRIVATE KEY-----\nsecret material\n-----END PRIVATE KEY-----\nConfirm success.\n/home/someone/host-only`;
    expect(withoutPrivateText(text)).toBe("Useful step.\n\nConfirm success.");
  });
  it("keeps a rule's line that names a long repository path, and drops one with a home path", () => {
    const line = "- Knowledge: `docs/specs/repository-knowledge-compilation-and-exchange.md`";
    expect(withoutPrivateText(`${line}\n- Data: /Users/someone/data`)).toBe(line);
  });
});

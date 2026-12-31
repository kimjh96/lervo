import { describe, expect, it } from "vitest";

import { redactDiagnosticText } from "../src/index.js";

describe("diagnostic text redaction", () => {
  it("removes credential-shaped substrings and keeps Git diagnostics readable", () => {
    const objectId = "a".repeat(40);
    const digest = redactDiagnosticText(
      [
        "fatal: unable to access 'https://user:hunter2@example.com/repo.git/'",
        "Authorization: Bearer abcdefghijklmnop",
        `error: bad object ${objectId}`,
        "password=correct-horse token: ghp_abcdefghijklmnopqrstuvwxyz0123",
        `opaque ${"Zx9".repeat(20)}`,
        "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
        "\u001b[31mcolour\u001b[0m",
      ].join("\n"),
    );

    expect(digest).not.toMatch(/hunter2|abcdefghijklmnop|correct-horse|ghp_|AAAA|Zx9Zx9/u);
    expect(digest).toContain("https://[redacted]@example.com");
    expect(digest).toContain(`bad object ${objectId}`);
    expect(digest).toContain("password=[redacted]");
    expect(digest).toContain("[redacted:private_key]");
    expect(digest).not.toContain("\u001b");
    expect(digest).not.toContain("\n");
  });

  it("keeps a path or a name made of words, and still redacts a long generated secret", () => {
    for (const kept of [
      "packages/repository-knowledge-runtime/src/instruction-capture-assessment.ts",
      "packages/bridge/src/web/createBridgeClient.ts",
      "docs/specs/background-knowledge-convergence/README.md",
      "complements-central-multi-tenant-service-rule",
      "docs/decisions/knowledge/store/0822-end-tool-answers-with-the-rules.md",
    ])
      expect(redactDiagnosticText(`See ${kept} first`)).toBe(`See ${kept} first`);
    for (const secret of [
      "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      "q3dT0c1vR2k/Yw8xP5m-Zs7Lh4Jf9_bN6aVgKeUoXi",
      "a".repeat(41),
      "abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdef",
      // Recovery keys: groups of digits, or of capitals.
      "184703-592816-037465-918273-645019-283746-501928-374651",
      "18470359-28160374-65918273-64501928-37465019-28374650",
      "QWZRT-PLMKN-HGVBF-XCDSA-YTRUI-OPLKJ-MNBVC-ZXASD",
    ])
      expect(redactDiagnosticText(`See ${secret} first`)).toBe("See [redacted:opaque] first");
    // A key names its value a secret, whatever the value is made of.
    expect(
      redactDiagnosticText("token=correct-horse-battery-staple-under-the-old-bridge-again"),
    ).toBe("token=[redacted]");
  });

  it.each([
    ["password=hunter22", "password=[redacted]"],
    // Behind another name.
    ["Error: password=hunter22", "Error: password=[redacted]"],
    ["Error: token: hunter22", "Error: token: [redacted]"],
    ["secrets: token: hunter22 host=db", "secrets: [redacted] host=db"],
    ['{"secrets": {"token": "hunter22"}, "user": "bo"}', '{"secrets": [redacted]}, "user": "bo"}'],
    // A value that ends as a name's separator does: padded base64, before the next name.
    [
      "api_token = ZGVmZ2hpamts==\npassword = hunter22",
      "api_token = [redacted] | password = [redacted]",
    ],
    ["TOKEN=aGVsbG8xMjM=\nPASSWORD='my hunter22'", "TOKEN=[redacted] | PASSWORD=[redacted]"],
    [
      "client_secret=YWJjZGU= password = hunter22",
      "client_secret=[redacted] password = [redacted]",
    ],
    ['password="token: a hunter22"', "password=[redacted]"],
    ["DB=password=hunter22 host=db", "DB=password=[redacted] host=db"],
    ["error:password:hunter22", "error:password:[redacted]"],
    ['stderr: "password=hunter22 host=db"', 'stderr: "password=[redacted] host=db"'],
    // The name in quotes, as JSON, Python, and JSON inside JSON print it.
    ['{"password": "hunter22", "user": "bo"}', '{"password": [redacted], "user": "bo"}'],
    ["{'secret': 'hunter22'}", "{'secret': [redacted]}"],
    [
      String.raw`{"stderr":"{\"password\":\"hunter22\"}"}`,
      String.raw`{"stderr":"{\"password\":[redacted]}"}`,
    ],
    ['password => "hunter22"', "password => [redacted]"],
    // A quote inside the value, a value joined to a quoted one, and one cut before its quote.
    [String.raw`{"password": "a\"b hunter22"}`, '{"password": [redacted]}'],
    [`password="a b"hunter22 host=db`, "password=[redacted] host=db"],
    ['password="a hunter22', "password=[redacted]"],
    ['password="a hunter22\nhost=db', "password=[redacted] | host=db"],
  ])("redacts what a sensitive name holds, whatever stands before it: %s", (text, expected) => {
    expect(redactDiagnosticText(text)).toBe(expected);
  });

  it("keeps the values of names that are not sensitive", () => {
    expect(redactDiagnosticText("Error: token: aGVsbG8=\n    at src/sum.test.ts:12:3")).toBe(
      "Error: token: [redacted] | at src/sum.test.ts:12:3",
    );
    const text = `Error: expected: 3, received: "four" at src/sum.test.ts:12:3 {"status": "failed"}`;
    expect(redactDiagnosticText(text)).toBe(text);
  });

  it("bounds the digest to the requested length", () => {
    const digest = redactDiagnosticText("x ".repeat(2_000));
    expect(digest.length).toBeLessThanOrEqual(512);
    expect(digest.endsWith("…")).toBe(true);
    expect(() => redactDiagnosticText("x", 4)).toThrow(RangeError);
  });
});

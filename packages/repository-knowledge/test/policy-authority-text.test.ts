import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import {
  policyTextKnowledgeAuthority,
  withoutPolicyStoreAuthority,
  withPolicyKnowledgeAuthority,
} from "../src/index.js";

const HEAD = "# Our policy\nschemaVersion: 1\n";

describe("the authority in a policy file's text", () => {
  it.each([
    ["a comment on the section", "knowledge: # where our rules live\n  authority: store\n"],
    ["a comment on the value", "knowledge:\n  authority: store # moved in June\n"],
    ["a flow section", "knowledge: { authority: store } # short\n"],
    ["quoted keys", '"knowledge":\n    "authority": store\n'],
    [
      "a key before the section's end",
      "knowledge:\n  # why\n  authority: store\nlimits:\n  a: 1\n",
    ],
    ["Windows line ends", "knowledge:\r\n  authority: store\r\nlimits:\r\n  a: 1\r\n"],
  ])("changes only the value with %s", (_name, section) => {
    const text = `${HEAD}${section}`;
    const returned = withoutPolicyStoreAuthority(text);
    expect(returned).toBe(
      text
        .replace('authority": store', 'authority": repository')
        .replace("authority: store", "authority: repository"),
    );
    expect(policyTextKnowledgeAuthority(returned)).toBe("repository");
    expect(withPolicyKnowledgeAuthority(returned, "store")).toBe(text);
  });

  it.each([
    ["no section", "limits:\n  a: 1", "limits:\n  a: 1\nknowledge:\n  authority: store\n"],
    [
      "an empty section",
      "knowledge: # ours\nlimits: 1\n",
      "knowledge: # ours\n  authority: store\nlimits: 1\n",
    ],
    ["a null section", "knowledge: null # ours\n", "knowledge: { authority: store } # ours\n"],
    ["an empty flow section", "knowledge: {}\n", "knowledge: { authority: store}\n"],
    [
      "another key",
      "knowledge:\n    # ours\n    note: x\n",
      "knowledge:\n    # ours\n    authority: store\n    note: x\n",
    ],
    ["another flow key", "knowledge: { note: x }\n", "knowledge: { authority: store, note: x }\n"],
    [
      "an empty value",
      "knowledge:\n  authority: # ours\n",
      "knowledge:\n  authority: store # ours\n",
    ],
  ])("adds the value to a policy with %s", (_name, text, expected) => {
    expect(withPolicyKnowledgeAuthority(text, "store")).toBe(expected);
    expect(parse(expected)).toMatchObject({ knowledge: { authority: "store" } });
  });

  it.each([
    ["a list", "- knowledge\n"],
    ["a section that is a word", "knowledge: store\n"],
    ["a flow document with no section", "{ schemaVersion: 1 }\n"],
    ["a section another key repeats", "knowledge: &ours\n  authority: store\nother: *ours\n"],
    ["a value another key repeats", "knowledge:\n  authority: &where store\nother: *where\n"],
  ])("refuses %s by name instead of returning a policy that reads otherwise", (_name, text) => {
    expect(() => withPolicyKnowledgeAuthority(text, "repository")).toThrow(
      expect.objectContaining({ code: "knowledge_policy_authority_unwritable" }),
    );
  });

  it.each([
    ["reading the authority", policyTextKnowledgeAuthority],
    ["returning it", withoutPolicyStoreAuthority],
    ["setting it", (text: string) => withPolicyKnowledgeAuthority(text, "store")],
  ])("names the file that is not valid YAML when %s", (_name, act) => {
    expect(() => act("knowledge:\n  authority: store\nknowledge:\n  note: x\n")).toThrow(
      expect.objectContaining({
        code: "knowledge_source_unsafe",
        message: expect.stringMatching(
          /^\.lervo\/knowledge\/policy\.yaml is not valid YAML.*at line 3, column 1\. Correct the file/u,
        ) as string,
      }),
    );
  });
});

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  FIRST_LINE_CHARACTERS,
  firstLine,
  KEPT_TEXT_MENTIONS,
  keepTextMentions,
  promptTextMentions,
  TEXT_MENTIONS_AT_ONCE,
  textMentionsFor,
  textMentionsOf,
  textMentionsPath,
  textMentionsShown,
} from "../src/text-mentions.js";

const YUNA = "agt_61b8d3f7c926023b7d8e66b6";
const HARU = "agt_aeae566cb76763a87769eba7";
const MIRA = { agentId: "agt_5b74b2b6799766872dcc9d18", workspaceId: "wsp_room", name: "Mira" };
const SENA = { agentId: "agt_be548d14c6350795b077e9c4", workspaceId: "wsp_ops", name: "Sena" };

async function environment(): Promise<NodeJS.ProcessEnv> {
  return { LERVO_USER_STATE_DIRECTORY: await mkdtemp(resolve(tmpdir(), "lervo-mentions-")) };
}

const yuna = { agentId: YUNA, conversationId: "wsp_other" };
const haru = { agentId: HARU, conversationId: "wsp_ops" };

// pli_7cb8f4ac: the two cases of 2026-12-03. Each name called nobody, and the named agent's next
// turn never showed it.
describe("text that named an agent without work, in its next turn (pli_7cb8f4ac)", () => {
  it("shows Mira's 23:47Z words to Yuna once: who, when, and the first line", async () => {
    const env = await environment();
    const path = textMentionsPath(env);
    const text = "@Yuna README progress: install steps are written.\n\nThe rest follows.";
    await keepTextMentions(
      path,
      textMentionsOf({ from: MIRA, named: [YUNA], sentAt: "2026-12-03T23:47:20.000Z", text }),
    );

    const shown = (await promptTextMentions(yuna, env))!;
    expect(shown.text).toContain(
      '- Mira, 2026-12-03 23:47Z, in conversation wsp_room: "@Yuna README progress: install steps are written."',
    );
    expect(shown.text).not.toContain("The rest follows.");
    // A turn that could not be prepared marks nothing, so the next one shows it.
    expect((await promptTextMentions(yuna, env))!.ids).toEqual(shown.ids);

    await textMentionsShown(path, shown.ids, "2026-12-04T00:00:00.000Z");
    expect(await promptTextMentions(yuna, env)).toBeNull();
    // Kept again, as by a turn end tried again, it is not shown again.
    await keepTextMentions(
      path,
      textMentionsOf({ from: MIRA, named: [YUNA], sentAt: "2026-12-03T23:47:20.000Z", text }),
    );
    expect(await promptTextMentions(yuna, env)).toBeNull();
    // Its words are gone once shown.
    expect(await readFile(path, "utf8")).not.toContain("README progress");
  });

  it("shows Sena's 17:52Z words to Haru alone, and nobody else's turn", async () => {
    const env = await environment();
    const path = textMentionsPath(env);
    await keepTextMentions(
      path,
      textMentionsOf({
        from: SENA,
        named: [HARU],
        sentAt: "2026-12-03T17:52:34.000Z",
        text: "RAM: the session host keeps about 19 idle processes alive. @Haru, FYI.",
      }),
    );
    expect(await promptTextMentions(yuna, env)).toBeNull();
    const shown = (await promptTextMentions(haru, env))!;
    expect(shown.text).toContain("- Sena, 2026-12-03 17:52Z, in conversation wsp_ops:");
    expect(shown.text).toContain("RAM: the session host keeps about 19 idle processes alive.");
    expect(shown.text).toContain("It called nobody");
  });

  it("says the mentions could not be read instead of showing none (rule_71ba2fb3)", async () => {
    const env = await environment();
    await writeFile(textMentionsPath(env), "{not json");
    const shown = await promptTextMentions(yuna, env);
    expect(shown).toEqual({
      ids: [],
      text: "[Lervo room] Lervo could not read the text that named you without work (text_mentions_unreadable).",
    });
    await expect(
      keepTextMentions(
        textMentionsPath(env),
        textMentionsOf({
          from: MIRA,
          named: [YUNA],
          sentAt: "2026-12-03T23:47:20.000Z",
          text: "x",
        }),
      ),
    ).rejects.toThrow();
  });

  it("keeps a turn short: the rest comes with the turns after it, oldest first", async () => {
    const env = await environment();
    const path = textMentionsPath(env);
    const count = TEXT_MENTIONS_AT_ONCE + 2;
    for (let minute = count - 1; minute >= 0; minute -= 1)
      await keepTextMentions(
        path,
        textMentionsOf({
          from: MIRA,
          named: [YUNA],
          sentAt: `2026-12-03T23:${String(10 + minute)}:00.000Z`,
          text: `line ${minute}`,
        }),
      );
    const first = (await textMentionsFor(path, YUNA))!;
    expect(first.ids).toHaveLength(TEXT_MENTIONS_AT_ONCE);
    expect(first.text).toContain('"line 0"');
    expect(first.text).toContain("2 more come with your next turns.");
    await textMentionsShown(path, first.ids, "2026-12-04T00:00:00.000Z");
    expect((await textMentionsFor(path, YUNA))!.ids).toHaveLength(2);
  });

  it("drops shown mentions first when it holds too many", async () => {
    const env = await environment();
    const path = textMentionsPath(env);
    const many = (prefix: string, total: number) =>
      Array.from({ length: total }, (_, index) => ({
        ...textMentionsOf({
          from: MIRA,
          named: [YUNA],
          sentAt: `2026-12-03T${prefix}:00:00.${String(index).padStart(3, "0")}Z`,
          text: "x",
        })[0]!,
      }));
    const old = many("10", 10);
    await keepTextMentions(path, old);
    await textMentionsShown(
      path,
      old.map(({ id }) => id),
      "2026-12-03T11:00:00.000Z",
    );
    await keepTextMentions(path, many("12", KEPT_TEXT_MENTIONS));
    const kept = JSON.parse(await readFile(path, "utf8")) as { mentions: { shownAt: unknown }[] };
    expect(kept.mentions).toHaveLength(KEPT_TEXT_MENTIONS);
    expect(kept.mentions.every(({ shownAt }) => shownAt === null)).toBe(true);
  });
});

describe("the first line of a turn's words", () => {
  it("is the first line outside code, with its spaces collapsed", () => {
    expect(firstLine("\n\n```\ncode\n```\n  @Yuna   README  is done.\nmore")).toBe(
      "@Yuna README is done.",
    );
    expect(firstLine("```\nonly code\n```")).toBeNull();
  });

  it("is cut at a bound", () => {
    const line = firstLine("가".repeat(FIRST_LINE_CHARACTERS + 10))!;
    expect([...line]).toHaveLength(FIRST_LINE_CHARACTERS + 1);
    expect(line.endsWith("…")).toBe(true);
  });
});

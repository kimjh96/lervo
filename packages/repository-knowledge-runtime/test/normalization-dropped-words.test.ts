import { expect, it } from "vitest";

import { droppedPassages } from "../src/normalization-dropped-words.js";

const texts = (source: string, rewrite: string) =>
  droppedPassages(source, rewrite).map((passage) => passage.text);

it("marks a word the rewrite left out, inside its own line", () => {
  expect(
    texts(
      "# Calls\n\nA retried call for the same turn records nothing.\nIt ends.\n",
      "# Calls\n\nA retried call records nothing. It ends.\n",
    ),
  ).toEqual(["A retried call ⟦for the same turn⟧ records nothing."]);
});

it("marks nothing when words only moved or changed their case and punctuation", () => {
  expect(
    texts(
      "When the lock is held, the call waits for 5 seconds.",
      "- the call waits for 5 seconds\n- when the lock is held",
    ),
  ).toEqual([]);
});

it("marks the use that is gone when the rewrite keeps another use of the word", () => {
  expect(
    texts(
      "Only the owner may close a room.\n\nA guest reads only the newest page.\n",
      "Only the owner may close a room.\n\nA guest reads the newest page.\n",
    ),
  ).toEqual(["A guest reads ⟦only⟧ the newest page."]);
});

it("marks far places apart and near ones together", () => {
  expect(
    texts(
      "The local host keeps one private copy of each of the records it reads for thirty days.",
      "The host keeps one copy of each of the records it reads for days.",
    ),
  ).toEqual([
    "The ⟦local⟧ host keeps one private copy of each of the records it reads for thirty days.",
    "The local host keeps one ⟦private⟧ copy of each of the records it reads for thirty days.",
    "The local host keeps one private copy of each of the records it reads for ⟦thirty⟧ days.",
  ]);
});

it("keeps a bounded part of a long line around the mark", () => {
  const side = "word ".repeat(100);
  const [passage] = texts(`${side}rarely ${side}`, `${side}${side}`);
  expect(passage).toContain("⟦rarely⟧");
  expect(passage!.length).toBeLessThan(340);
});

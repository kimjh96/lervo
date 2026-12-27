// The start screen takes a start that came back: its card records it, then the start lets go.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { recordedImages } from "../src/features/conversation/model";
import { placeOf } from "../src/features/start/model/held-start";
import { holdStart } from "../src/features/start/model/hold-start";
import { useStartStore } from "../src/features/start/model/store";
import { useStartAttachments } from "../src/features/start/view/StartScreen/start-attachments";
import { type Adapters, AdaptersProvider, type PreparedImage } from "../src/ports";
import { emptyPage } from "./empty-page";
import { lentImages, storedDrafts } from "./stored-drafts";

afterEach(() => {
  vi.unstubAllGlobals();
  useStartStore.setState(useStartStore.getInitialState());
});

it("records what came back under the card and ends the start's own record", async () => {
  const drafts = storedDrafts();
  const image: PreparedImage = { mediaType: "image/png", data: "aaaa", width: 8, height: 8 };
  const lent = lentImages(drafts, [image]);
  const returnedHold = holdStart(drafts, { id: 1, words: "Fix the login", files: [], lent });
  const startPlaces = () =>
    [...drafts.stored.words.keys()].filter((key) => key.includes(placeOf("")));
  expect(startPlaces()).not.toEqual([]);
  useStartStore.setState({ returnedImages: [image], returnedFiles: [], returnedHold });
  const Card = () => {
    useStartAttachments();
    return null;
  };
  const root = createRoot(emptyPage());
  const replacement = { identity: null, onIdentity: () => () => undefined };
  const adapters = { drafts, replacement, images: {}, files: {} } as unknown as Adapters;
  await act(async () =>
    root.render(
      createElement(AdaptersProvider, { value: adapters, children: createElement(Card) }),
    ),
  );
  expect(recordedImages(drafts, "start")).toEqual(lent.kept);
  expect(startPlaces()).toEqual([]);
  expect(drafts.stored.images.size).toBe(1);
  expect(useStartStore.getState().returnedHold).toBeNull();
  await act(async () => root.unmount());
});

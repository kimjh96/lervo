import { MAX_SENT_IMAGES } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createIntl, IntlProvider } from "react-intl";
import { describe, expect, it, vi } from "vitest";
import { AttachmentTray } from "@lervo/ui";

import { hostKnows } from "../src/features/connection/model/update";
import {
  type AttachmentPorts,
  Attachments,
  type Waiting,
} from "../src/features/conversation/model/attachments";
import { MAX_ATTACHED_FILES } from "../src/features/conversation/model/files";
import { Adding, trayFile } from "../src/features/conversation/view/attaching";
import { trayOf, useAttachments, viewable } from "../src/features/conversation/view/attachments";
import {
  type AttachedFile,
  type Adapters,
  AdaptersProvider,
  type Drafts,
  ImageFailure,
  type PreparedImage,
} from "../src/ports";
import { everyMessage } from "./every-message";
import { storedDrafts } from "./stored-drafts";

const prepared: PreparedImage = { mediaType: "image/png", data: "AAAA", width: 2, height: 1 };
const file = (path: string, more: Partial<AttachedFile> = {}): AttachedFile => ({
  path,
  name: path.split("/").at(-1) ?? path,
  size: 10,
  directory: false,
  exists: true,
  ...more,
});

/** Ports whose image preparation and clipboard answer what each test says. */
function ports(input: {
  prepare?: () => Promise<PreparedImage>;
  pasted?: AttachedFile[];
  described?: AttachedFile[];
  drafts?: Drafts;
  addingFails?: boolean;
}) {
  const released: string[] = [];
  let previews = 0;
  const fake: AttachmentPorts = {
    images: { prepare: input.prepare ?? (async () => prepared) },
    files: {
      pasted: async () => input.pasted ?? [],
      describe: async () => input.described ?? [],
      readImage: async () => new Blob(["png"], { type: "image/png" }),
    },
    preview: () => {
      previews += 1;
      const url = `blob:${previews}`;
      return { url, release: () => released.push(url) };
    },
    drafts: input.drafts ?? storedDrafts(),
    adding: async () => (input.addingFails === true ? null : Adding),
  };
  return { fake, released };
}

const png = (name = "shot.png") => new File(["png"], name, { type: "image/png" });
/** Lets the part that adds load, and its work run. */
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("what waits in an input card", () => {
  it("shows a pasted image at once, then the prepared image, and releases its preview", async () => {
    let finish: (image: PreparedImage) => void = () => undefined;
    const { fake, released } = ports({
      prepare: () => new Promise<PreparedImage>((resolve) => (finish = resolve)),
    });
    const card = new Attachments(fake, { key: "reply:1" });
    card.paste("reply:1", [png()], true);
    await settle();
    expect(card.held("reply:1").images).toEqual([{ id: 1, preview: "blob:1" }]);
    finish(prepared);
    await settle();
    expect(card.held("reply:1").images[0]?.image).toEqual(prepared);
    expect(released).toEqual(["blob:1"]);
    expect(card.take("reply:1")).toEqual({ images: [prepared], files: [] });
    expect(card.held("reply:1")).toEqual({ images: [], files: [] });
  });

  it("drops an image the system cannot prepare and says why", async () => {
    const { fake } = ports({
      prepare: async () => Promise.reject(new ImageFailure("image_too_large")),
    });
    const card = new Attachments(fake, { key: "reply:1" });
    card.paste("reply:1", [png()], true);
    await settle();
    await settle();
    expect(card.held("reply:1").images).toEqual([]);
    expect(card.store.getState().notice).toBe("image_too_large");
  });

  it("adds nothing, and blames no image, when the part that adds could not load", async () => {
    const { fake, released } = ports({ addingFails: true, described: [file("/w/a.ts")] });
    const card = new Attachments(fake, { key: "reply:1" });
    card.paste("reply:1", [png()], true);
    card.drop("reply:1", ["/w/a.ts"], true);
    await settle();
    expect(card.held("reply:1")).toEqual({ images: [], files: [] });
    expect(card.store.getState().notice).toBeNull();
    expect(released).toEqual([]);
  });

  it("refuses an image past the limit", async () => {
    const card = new Attachments(ports({}).fake, {
      key: "reply:1",
      images: Array.from({ length: MAX_SENT_IMAGES }, () => prepared),
    });
    card.paste("reply:1", [png()], true);
    await settle();
    expect(card.held("reply:1").images).toHaveLength(MAX_SENT_IMAGES);
    expect(card.store.getState().notice).toBe("tooMany");
  });

  it("keeps each dropped file once, within the limit, and an image as a path when images do not go", async () => {
    const paths = Array.from({ length: MAX_ATTACHED_FILES + 1 }, (_, index) => `/w/f${index}.ts`);
    const { fake } = ports({
      described: [file("/w/shot.png"), file("/w/shot.png"), ...paths.map((path) => file(path))],
    });
    const card = new Attachments(fake, { key: "reply:1" });
    card.drop("reply:1", [], false);
    await settle();
    const kept = card.held("reply:1").files.map((item) => item.file.path);
    expect(kept[0]).toBe("/w/shot.png");
    expect(kept).toHaveLength(MAX_ATTACHED_FILES);
    expect(new Set(kept).size).toBe(kept.length);
    expect(card.store.getState().notice).toBe("tooManyFiles");
  });

  it("reads the clipboard's files for a pasted image when the session takes no images", async () => {
    const empty = new Attachments(ports({ pasted: [] }).fake, { key: "reply:1" });
    empty.paste("reply:1", [png()], false);
    await settle();
    expect(empty.store.getState().notice).toBe("unsupported");
    const copied = new Attachments(ports({ pasted: [file("/w/shot.png")] }).fake, {
      key: "reply:1",
    });
    copied.paste("reply:1", [png()], false);
    await settle();
    expect(copied.held("reply:1").files.map((item) => item.file.path)).toEqual(["/w/shot.png"]);
  });

  it("changes nothing when work ends after the card turned to another conversation", async () => {
    let finish: (image: PreparedImage) => void = () => undefined;
    const prepare = vi.fn(() => new Promise<PreparedImage>((resolve) => (finish = resolve)));
    const card = new Attachments(ports({ prepare }).fake, { key: "reply:1" });
    card.paste("reply:1", [png()], true);
    await settle();
    card.follow("reply:2");
    finish(prepared);
    await settle();
    expect(card.held("reply:2")).toEqual({ images: [], files: [] });
    expect(card.held("reply:1").images[0]?.image).toBeUndefined();
  });

  it("puts back what a failed send took, before what was added since", async () => {
    const { fake } = ports({ described: [file("/w/later.ts")] });
    const card = new Attachments(fake, { key: "reply:1", files: [file("/w/first.ts")] });
    const taken = card.take("reply:1");
    card.drop("reply:1", ["/w/later.ts"], true);
    await settle();
    card.restore("reply:1", taken);
    expect(card.held("reply:1").files.map((item) => item.file.path)).toEqual([
      "/w/first.ts",
      "/w/later.ts",
    ]);
  });
});

describe("images that wait in a card", () => {
  const picture = (data: string): PreparedImage => ({ ...prepared, data });
  const shown = (card: Attachments, key = "reply:1") =>
    card.held(key).images.map(({ image }) => image?.data);

  /** A card under `reply:1` whose images are stored. */
  const holding = async (...data: string[]) => {
    const drafts = storedDrafts();
    const { fake } = ports({ drafts });
    const card = new Attachments(fake, { key: "reply:1", images: data.map(picture) });
    card.follow("reply:1");
    await settle();
    return { card, fake, stored: drafts.stored };
  };
  /** The card as the app starts again with what was stored. */
  const again = (stored: ReturnType<typeof storedDrafts>["stored"]) =>
    new Attachments(ports({ drafts: storedDrafts(stored) }).fake, { key: "reply:1" });
  /** The places that hold `data`. */
  const placesOf = (stored: ReturnType<typeof storedDrafts>["stored"], data: string) =>
    [...stored.images].flatMap(([place, images]) =>
      images.some((image) => image.data === data) ? [place] : [],
    );

  it("come back after the app ended, in places the first frame already has", async () => {
    const { stored } = await holding("a", "b");
    const card = again(stored);
    expect(shown(card)).toEqual([undefined, undefined]);
    const places = card.held("reply:1").images.map(({ id }) => id);
    card.follow("reply:1");
    await settle();
    expect(shown(card)).toEqual(["a", "b"]);
    expect(card.held("reply:1").images.map(({ id }) => id)).toEqual(places);
    expect(card.store.getState().notice).toBeNull();
  });

  it("say so when fewer come back, and count the rest from then on", async () => {
    const { stored } = await holding("a", "b");
    for (const place of placesOf(stored, "b")) stored.images.delete(place);
    const card = again(stored);
    card.follow("reply:1");
    await settle();
    expect(shown(card)).toEqual(["a"]);
    expect(card.store.getState().notice).toBe("draft_images_lost");
    const next = again(stored);
    next.follow("reply:1");
    await settle();
    expect(shown(next)).toEqual(["a"]);
    expect(next.store.getState().notice).toBeNull();
  });

  it("stay stored when they could not be read, until the card's images change", async () => {
    const { stored } = await holding("a");
    const drafts = storedDrafts(stored);
    const unreadable = { ...drafts, readImages: async () => null };
    const card = new Attachments(ports({ drafts: unreadable }).fake, { key: "reply:1" });
    card.follow("reply:1");
    await settle();
    expect(shown(card)).toEqual([]);
    expect(card.store.getState().notice).toBe("draft_images_unreadable");
    const next = again(stored);
    next.follow("reply:1");
    await settle();
    expect(shown(next)).toEqual(["a"]);

    card.paste("reply:1", [png()], true);
    await settle();
    await settle();
    expect([...stored.images.values()]).toEqual([[prepared]]);
  });

  it("are forgotten when the message goes without those that could not be read", async () => {
    const { stored } = await holding("a");
    const drafts = { ...storedDrafts(stored), readImages: async () => null };
    const card = new Attachments(ports({ drafts }).fake, { key: "reply:1" });
    card.follow("reply:1");
    await settle();
    expect(card.take("reply:1").images).toEqual([]);
    await settle();
    expect(stored.images.size).toBe(0);
    expect(shown(again(stored))).toEqual([]);
  });

  it("all come back when one was added while the others turned out unreadable", async () => {
    const { stored } = await holding("a");
    let answer: (images: null) => void = () => undefined;
    const readImages = () => new Promise<null>((resolve) => (answer = resolve));
    const drafts = { ...storedDrafts(stored), readImages };
    const card = new Attachments(ports({ drafts }).fake, { key: "reply:1" });
    card.follow("reply:1");
    card.paste("reply:1", [png()], true);
    await settle();
    await settle();
    answer(null);
    await settle();
    expect(shown(card)).toEqual([prepared.data]);
    const next = again(stored);
    next.follow("reply:1");
    await settle();
    expect(shown(next)).toEqual(["a", prepared.data]);
  });

  it("say at once when they could not be saved, and stay in the card", async () => {
    const drafts = { ...storedDrafts(), writeImages: async () => false };
    const card = new Attachments(ports({ drafts }).fake, { key: "reply:1" });
    card.paste("reply:1", [png()], true);
    await settle();
    await settle();
    expect(shown(card)).toEqual([prepared.data]);
    expect(card.store.getState().notice).toBe("draft_images_unkept");
  });

  it("say nothing of a refused save once the card no longer holds them", async () => {
    let refuse: (kept: boolean) => void = () => undefined;
    const writeImages = () => new Promise<boolean>((resolve) => (refuse = resolve));
    const drafts = { ...storedDrafts(), writeImages };
    const card = new Attachments(ports({ drafts }).fake, { key: "reply:1" });
    card.paste("reply:1", [png()], true);
    await settle();
    await settle();
    const first = refuse;
    card.take("reply:1");
    first(false);
    await settle();
    expect(card.store.getState().notice).toBeNull();
  });

  it("come back without the one removed, though the Mac has not forgotten it yet", async () => {
    const { stored } = await holding("a", "b");
    const writeImages = () => new Promise<boolean>(() => undefined);
    const card = new Attachments(ports({ drafts: { ...storedDrafts(stored), writeImages } }).fake, {
      key: "reply:1",
    });
    card.follow("reply:1");
    await settle();
    card.remove("reply:1", `image-${card.held("reply:1").images[0]?.id}`);
    await Promise.resolve();
    const next = again(stored);
    next.follow("reply:1");
    await settle();
    expect(shown(next)).toEqual(["b"]);
    expect(next.store.getState().notice).toBeNull();
  });

  it("are stored with the card's next change when the Mac refused them", async () => {
    const drafts = storedDrafts();
    let full = true;
    const writeImages: Drafts["writeImages"] = async (key, images) =>
      full && images.length > 0 ? false : drafts.writeImages(key, images);
    const card = new Attachments(ports({ drafts: { ...drafts, writeImages } }).fake, {
      key: "reply:1",
      images: [picture("a")],
    });
    card.follow("reply:1");
    await settle();
    expect(drafts.stored.images.size).toBe(0);
    full = false;
    card.paste("reply:1", [png()], true);
    await settle();
    await settle();
    expect(placesOf(drafts.stored, "a")).toHaveLength(1);
  });

  it("do not come back once sent or removed", async () => {
    for (const leave of [
      (card: Attachments) => void card.take("reply:1"),
      (card: Attachments) => card.remove("reply:1", "image-1"),
    ]) {
      const { card, stored } = await holding("a");
      leave(card);
      await settle();
      expect(again(stored).held("reply:1").images).toEqual([]);
      expect(stored.images.size).toBe(0);
    }
  });

  it("are forgotten only after whoever took them had its turn to store them", async () => {
    const { card, stored } = await holding("a");
    card.take("reply:1");
    expect(stored.images.size).toBe(1);
    await settle();
    expect(stored.images.size).toBe(0);
  });

  describe("after a reply brought some back", () => {
    const place = "reply:1\u0000sending\u00001";
    const lent = (images: number, unread = false) => [{ place, images, unread }];
    /** Drafts that cannot read what is stored at `unreadable`. */
    const without = (
      stored: ReturnType<typeof storedDrafts>["stored"],
      ...unreadable: string[]
    ) => {
      const drafts = storedDrafts(stored);
      return {
        ...drafts,
        readImages: async (key: string) =>
          unreadable.includes(key) ? null : drafts.readImages(key),
      };
    };
    const card = (drafts: Drafts) => {
      const made = new Attachments(ports({ drafts }).fake, { key: "reply:1" });
      made.follow("reply:1");
      return made;
    };
    /** What the next start of the app shows. */
    const nextStart = async (stored: ReturnType<typeof storedDrafts>["stored"]) => {
      const next = again(stored);
      const places = next.held("reply:1").images.length;
      next.follow("reply:1");
      await settle();
      expect(shown(next)).toHaveLength(places);
      expect(next.store.getState().notice).toBeNull();
      return shown(next);
    };

    it("stay where the reply stored them, until none of them is the card's", async () => {
      const { card: first, stored } = await holding("mine");
      stored.images.set(place, [picture("reply")]);
      first.restore("reply:1", { images: [picture("reply")], files: [] }, lent(1));
      await settle();
      expect(placesOf(stored, "reply")).toEqual([place]);
      expect(await nextStart(stored)).toEqual(["reply", "mine"]);
      first.take("reply:1");
      await settle();
      expect(stored.images.size).toBe(0);
    });

    it("come back with the next start when the reply's could not be read", async () => {
      const { card: first, stored } = await holding("mine");
      stored.images.set(place, [picture("reply")]);
      first.restore("reply:1", { images: [], files: [] }, lent(1, true));
      await settle();
      expect(shown(first)).toEqual(["mine"]);
      expect(first.store.getState().notice).toBe("draft_images_unreadable");
      expect(await nextStart(stored)).toEqual(["mine", "reply"]);
      expect(await nextStart(stored)).toEqual(["mine", "reply"]);
    });

    it("come back when the card's own could not be read, or are read once more in vain", async () => {
      const { stored } = await holding("mine");
      stored.images.set(place, [picture("reply")]);
      const second = card(without(stored, ...placesOf(stored, "mine")));
      await settle();
      second.restore("reply:1", { images: [picture("reply")], files: [] }, lent(1));
      await settle();
      expect(shown(second)).toEqual(["reply"]);
      const third = card(without(stored, place));
      await settle();
      expect(third.store.getState().notice).toBe("draft_images_unreadable");
      expect(await nextStart(stored)).toEqual(["reply", "mine"]);
    });

    it("come back when they arrived while the card's own turned out unreadable", async () => {
      const { stored } = await holding("mine");
      stored.images.set(place, [picture("reply")]);
      const second = card(without(stored, ...placesOf(stored, "mine")));
      second.restore("reply:1", { images: [picture("reply")], files: [] }, lent(1));
      await settle();
      expect(shown(second)).toEqual(["reply"]);
      expect(await nextStart(stored)).toEqual(["reply", "mine"]);
    });

    it("come back when they could not be read while the card's own still were", async () => {
      const { stored } = await holding("mine");
      stored.images.set(place, [picture("reply")]);
      const second = card(storedDrafts(stored));
      second.restore("reply:1", { images: [], files: [] }, lent(1, true));
      await settle();
      expect(shown(second)).toEqual([]);
      expect(await nextStart(stored)).toEqual(["mine", "reply"]);
    });

    it("come back whenever the app ends, also while the Mac stores or refuses other images", async () => {
      for (const answer of [() => new Promise<boolean>(() => undefined), async () => false]) {
        const { stored } = await holding();
        stored.images.set(place, [picture("a"), picture("b")]);
        const drafts = storedDrafts(stored);
        const writeImages: Drafts["writeImages"] = (key, images) =>
          images.length > 0 ? answer() : drafts.writeImages(key, images);
        const first = card({ ...drafts, writeImages });
        const back = { images: [picture("a"), picture("b")], files: [] };
        first.restore("reply:1", back, lent(2));
        await settle();
        expect(await nextStart(stored)).toEqual(["a", "b"]);
      }
    });

    it("come back without the one removed, however soon the app ends", async () => {
      const { stored } = await holding();
      stored.images.set(place, [picture("a"), picture("b")]);
      // Nothing more is stored or forgotten from here on, only the record.
      const drafts = {
        ...storedDrafts(stored),
        writeImages: () => new Promise<boolean>(() => undefined),
      };
      const first = card(drafts);
      const back = { images: [picture("a"), picture("b")], files: [] };
      first.restore("reply:1", back, lent(2));
      first.remove("reply:1", `image-${first.held("reply:1").images[0]?.id}`);
      await Promise.resolve();
      expect(await nextStart(stored)).toEqual(["b"]);
      first.take("reply:1");
      await Promise.resolve();
      expect(await nextStart(stored)).toEqual([]);
    });

    it("are stored by the card when the reply could not store them", async () => {
      const { card: first, stored } = await holding();
      first.restore("reply:1", { images: [picture("reply")], files: [] }, []);
      await settle();
      expect(await nextStart(stored)).toEqual(["reply"]);
    });

    it("are not stored over the card's own that could not be read, whatever was removed before", async () => {
      for (let removed = 0; removed < 6; removed += 1) {
        const drafts = storedDrafts();
        const { stored } = drafts;
        const first = card(drafts);
        for (let turn = 0; turn < removed; turn += 1) {
          first.restore("reply:1", { images: [picture("sent")], files: [] });
          first.take("reply:1");
        }
        first.restore("reply:1", { images: [picture("own")], files: [] });
        await settle();
        const second = card({ ...storedDrafts(stored), readImages: async () => null });
        await settle();
        second.restore("reply:1", { images: [picture("reply"), picture("too")], files: [] });
        await settle();
        expect((await nextStart(stored)).sort()).toEqual(["own", "reply", "too"]);
      }
    });

    it("are forgotten, read or not, once the person sends or adds", async () => {
      for (const act of [
        (held: Attachments) => void held.take("reply:1"),
        (held: Attachments) => held.paste("reply:1", [png()], true),
      ]) {
        const { card: first, stored } = await holding();
        stored.images.set(place, [picture("reply")]);
        first.restore("reply:1", { images: [], files: [] }, lent(1, true));
        await settle();
        act(first);
        await settle();
        await settle();
        expect(stored.images.has(place)).toBe(false);
        expect(await nextStart(stored)).toEqual(shown(first));
      }
    });
  });

  it("hold back sending until they are read", async () => {
    const { stored } = await holding("a");
    function Card() {
      const { preparing, holds } = useAttachments({ acceptsImages: true, resetKey: "reply:1" });
      return createElement("p", null, `${preparing} ${holds}`);
    }
    const { images, files } = ports({}).fake;
    const adapters = { images, files, drafts: storedDrafts(stored) } as unknown as Adapters;
    const drawn = renderToStaticMarkup(
      createElement(AdaptersProvider, { adapters, children: createElement(Card) }),
    );
    expect(drawn).toBe("<p>true false</p>");
  });

  it("stay with their conversation while the card shows another", async () => {
    const { card } = await holding("a");
    card.follow("reply:2");
    expect(shown(card, "reply:2")).toEqual([]);
    card.follow("reply:1");
    await settle();
    expect(shown(card)).toEqual(["a"]);
  });

  it("are not stored over while they are read, and one added meanwhile stays behind them", async () => {
    const { stored } = await holding("a");
    const card = again(stored);
    card.follow("reply:1");
    card.restore("reply:1", { images: [], files: [] });
    await Promise.resolve();
    expect(placesOf(stored, "a")).toHaveLength(1);
    card.paste("reply:1", [png()], true);
    await settle();
    await settle();
    expect(shown(card)).toEqual(["a", prepared.data]);
    expect(stored.images.size).toBe(2);
  });

  it("count toward the limit before they are read", async () => {
    const { stored } = await holding(...Array.from({ length: MAX_SENT_IMAGES }, () => "a"));
    const drafts = { ...storedDrafts(stored), readImages: () => new Promise<never>(() => {}) };
    const card = new Attachments(ports({ drafts }).fake, { key: "reply:1" });
    card.follow("reply:1");
    card.paste("reply:1", [png()], true);
    await settle();
    expect(card.store.getState().notice).toBe("tooMany");
  });

  it("open in the viewer without those that are still read, at the one pressed", () => {
    const tray = [
      { key: "1", src: undefined, alt: "one" },
      { key: "2", src: "two.png", alt: "two" },
      { key: "3", src: "three.png", alt: "three" },
    ] as unknown as Parameters<typeof viewable>[0];
    const [images, index] = viewable(tray, 2);
    expect(images.map(({ src }) => src)).toEqual(["two.png", "three.png"]);
    expect(images[index]?.src).toBe("three.png");
  });
});

describe("an image in the card's tray", () => {
  const intl = createIntl({ locale: "en", messages: everyMessage });
  const tray = (waiting: Waiting) => {
    const shown = trayOf(intl, waiting, trayFile);
    return renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(AttachmentTray, {
          images: shown.images,
          files: shown.files,
          onRemove: () => undefined,
          onOpenImage: () => undefined,
          onOpenFile: () => undefined,
        }),
      ),
    );
  };

  it("renders a dropped PNG as its preview through a session host one release older than the app", async () => {
    // The owner restarted into 0.17.4 while the 0.17.3 session host kept its sessions running.
    const identity = {
      hostVersion: "0.17.3",
      appVersion: "0.17.4",
      hostBuild: null,
      replaceable: true,
    };
    const card = new Attachments(ports({ described: [file("/w/shot.png")] }).fake, {
      key: "reply:1",
    });
    card.drop("reply:1", ["/w/shot.png"], hostKnows(identity, "images"));
    await settle();
    await settle();
    const markup = tray(card.held("reply:1"));
    expect(markup).toContain('src="data:image/png;base64,AAAA"');
    expect(markup).toContain('alt="Image 1, 2 × 1"');
    expect(markup).not.toContain(">PNG<");
  });
});

describe("an image in the tray that cannot be opened yet", () => {
  const tile = (src: string | undefined) =>
    renderToStaticMarkup(
      createElement(AttachmentTray, {
        images: [{ key: "1", src, alt: "Image 1", removeLabel: "Remove", preparing: true }],
        files: [],
        onRemove: () => undefined,
        onOpenImage: () => undefined,
        onOpenFile: () => undefined,
      }),
    );

  it("sweeps while it is prepared, and holds its place still while it is read", () => {
    expect(tile("blob:1")).toContain("data-preparing");
    expect(tile(undefined)).not.toContain("data-preparing");
    for (const shown of [tile("blob:1"), tile(undefined)]) {
      expect(shown).toMatch(/<button[^>]*disabled/u);
      expect(shown).not.toContain("Remove");
    }
  });
});

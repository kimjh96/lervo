import { beforeEach, describe, expect, it, vi } from "vitest";

import { shellFiles } from "../src/platform/files";
import { ImageFailure } from "../src/ports";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

/** The failure `readImage` rejects with when the shell refuses with `refusal`. */
async function refusedWith(refusal: unknown): Promise<unknown> {
  invoke.mockRejectedValueOnce(refusal);
  return shellFiles()
    .readImage("/Users/me/logo.png")
    .then(
      () => null,
      (failure: unknown) => failure,
    );
}

describe("an image file the shell reads (pli_03302797)", () => {
  beforeEach(() => invoke.mockReset());

  it("hands back the file's bytes", async () => {
    invoke.mockResolvedValueOnce(new TextEncoder().encode("png").buffer);
    const blob = await shellFiles().readImage("/Users/me/logo.png");
    expect(await blob.text()).toBe("png");
    expect(invoke).toHaveBeenCalledWith("read_image_file", { path: "/Users/me/logo.png" });
  });

  it("names a file past the shell's bound image_too_large", async () => {
    const failure = await refusedWith("image_too_large");
    expect(failure).toBeInstanceOf(ImageFailure);
    expect((failure as ImageFailure).code).toBe("image_too_large");
  });

  it("names any other refusal image_unreadable, never the session host's code", async () => {
    for (const refusal of ["No such file or directory (os error 2)", new Error("denied")]) {
      const failure = await refusedWith(refusal);
      expect(failure).toBeInstanceOf(ImageFailure);
      expect((failure as ImageFailure).code).toBe("image_unreadable");
    }
  });
});

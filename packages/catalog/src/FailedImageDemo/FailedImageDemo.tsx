// The demos of an image that failed to show: in a lone image's place, in a tile, and with an action
// (Lervo ADE sessions, "Images that do not show").
import { sizes } from "@lervo/design-tokens";
import { FailedImage } from "@lervo/ui";

/** The place of a 320 by 200 image at the widest a lone image shows. */
const LONE = { width: sizes.image.single, height: (sizes.image.single * 200) / 320 };
const TILE = { width: sizes.image.tile, height: sizes.image.tile };

export function FailedImageDemo(props: { kind: "lone" | "tile" | "action" }) {
  if (props.kind === "action")
    return (
      <FailedImage
        alt="Image 1, 320 × 200"
        code="request_timeout"
        action={{ label: "Try again", onClick: () => undefined }}
        {...LONE}
      >
        Lervo could not read this image.
      </FailedImage>
    );
  return (
    <FailedImage
      alt="Image 1, 320 × 200"
      code="image_not_kept"
      reason="StorageFull"
      {...(props.kind === "lone" ? LONE : TILE)}
    >
      Lervo could not keep this image: the disk was full.
    </FailedImage>
  );
}

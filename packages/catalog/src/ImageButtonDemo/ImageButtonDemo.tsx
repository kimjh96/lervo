// The demos of an image that opens at full size: a lone image in a message, square tiles, an image
// still being read, and a tray's thumbnail still being prepared (Lervo ADE sessions, "Images in a
// message").
import { sizes } from "@lervo/design-tokens";
import { ImageButton } from "@lervo/ui";

import { samplePicture } from "../sample-picture";

/** The sample picture's shape, 320 by 200, at the widest a lone image shows. */
const LONE = { width: sizes.image.single, height: (sizes.image.single * 200) / 320 };

export function ImageButtonDemo(props: { kind: "lone" | "tiles" | "reading" | "preparing" }) {
  if (props.kind === "lone")
    return (
      <ImageButton
        src={samplePicture(220)}
        alt="Image 1, 1568 × 980"
        {...LONE}
        onClick={() => undefined}
      />
    );
  if (props.kind === "reading")
    return (
      <ImageButton src={undefined} alt="Image 1, 1568 × 980" {...LONE} onClick={() => undefined} />
    );
  if (props.kind === "tiles")
    return (
      <div style={{ display: "flex", gap: "var(--space-4)" }}>
        {[220, 20].map((hue, index) => (
          <ImageButton
            key={hue}
            src={samplePicture(hue)}
            alt={`Image ${index + 1} of 2`}
            width={sizes.image.tile}
            height={sizes.image.tile}
            onClick={() => undefined}
          />
        ))}
      </div>
    );
  // A tray's thumbnail fills its tile; the tray adds the waiting sweep over it.
  return (
    <div style={{ width: "var(--size-thumbnail)", height: "var(--size-thumbnail)" }}>
      <ImageButton
        src={samplePicture(20)}
        alt="Preparing image 2"
        disabled
        onClick={() => undefined}
      />
    </div>
  );
}

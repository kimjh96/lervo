import { useState } from "react";
import { Button, ImageViewer } from "@lervo/ui";
import { samplePicture } from "../sample-picture";

export function ImageViewerDemo() {
  const [index, setIndex] = useState<number | null>(null);
  const images = [
    { src: samplePicture(220), alt: "Image 1 of 2, 1568 × 980" },
    { src: samplePicture(150), alt: "Image 2 of 2, 1200 × 800" },
  ];
  return (
    <span>
      <Button variant="secondary" onClick={() => setIndex(0)}>
        Open two images
      </Button>
      {index === null ? null : (
        <ImageViewer
          images={images}
          index={index}
          labels={{
            dialog: "Image",
            close: "Close",
            previous: "Previous image",
            next: "Next image",
            count: `${index + 1} / ${images.length}`,
          }}
          onIndex={setIndex}
          onClose={() => setIndex(null)}
        />
      )}
    </span>
  );
}

import { useState } from "react";
import { AttachmentTray, type TrayImage } from "@lervo/ui";
import { samplePicture } from "../sample-picture";

export function AttachmentTrayDemo() {
  const [images, setImages] = useState<TrayImage[]>([
    {
      key: "a",
      src: samplePicture(220),
      alt: "Image 1, 1568 × 980",
      removeLabel: "Remove image 1",
    },
    {
      key: "c",
      src: samplePicture(20),
      alt: "Preparing image 2",
      removeLabel: "Remove image 2",
      preparing: true,
    },
    {
      key: "d",
      src: undefined,
      alt: "Reading image 3",
      removeLabel: "Remove image 3",
      preparing: true,
    },
  ]);
  const [files, setFiles] = useState([
    {
      key: "f",
      name: "report.pdf",
      detail: "Downloads · 1.2 MB",
      badge: "PDF",
      folder: false,
      removeLabel: "Remove report.pdf",
    },
    {
      key: "g",
      name: "design-handoff",
      detail: "Documents · Folder",
      badge: "",
      folder: true,
      removeLabel: "Remove design-handoff",
    },
  ]);
  // As wide as its place, up to the start card's width, as the input card that holds it is.
  return (
    <div style={{ width: "100%", maxWidth: "var(--layout-start-max-width)" }}>
      <AttachmentTray
        images={images}
        files={files}
        onRemove={(key) => {
          setImages(images.filter((image) => image.key !== key));
          setFiles(files.filter((file) => file.key !== key));
        }}
        onOpenImage={() => undefined}
        onOpenFile={() => undefined}
      />
    </div>
  );
}

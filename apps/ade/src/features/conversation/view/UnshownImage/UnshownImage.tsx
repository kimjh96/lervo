import { FailedImage } from "@lervo/ui";
import { FormattedMessage } from "react-intl";

import { type ImageReadFailure, readAgainCanSucceed, wasNotKept } from "../../model/image-reads";

/**
 * Stands in a bubble where an image that failed to show would: one the session host could not save,
 * or one it could not be asked for (Lervo ADE sessions, "Images that do not show").
 */
export function UnshownImage(props: {
  alt: string;
  failure: ImageReadFailure;
  size: { width: number; height: number };
  onReadAgain: () => void;
}) {
  const { failure } = props;
  return (
    <FailedImage
      alt={props.alt}
      code={failure.code}
      reason={failure.reason}
      width={props.size.width}
      height={props.size.height}
      action={
        readAgainCanSucceed(failure)
          ? {
              label: <FormattedMessage id="conversation.images.readAgain" />,
              onClick: props.onReadAgain,
            }
          : undefined
      }
    >
      {/* motion: Fixed parts */}
      {wasNotKept(failure) ? (
        <FormattedMessage id="conversation.images.unkept" values={{ reason: failure.reason }} />
      ) : (
        <FormattedMessage id="conversation.images.unread" />
      )}
    </FailedImage>
  );
}

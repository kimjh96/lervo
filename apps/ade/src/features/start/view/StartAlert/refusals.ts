import type { MessageDescriptor } from "react-intl";

import { JOIN_IMAGES_UNSUPPORTED } from "../../../conversation";

/** What the interface says of each refused start it can explain, by the refusal's code. */
export const refusals: ReadonlyMap<string, MessageDescriptor> = new Map([
  ["application_unavailable", { id: "start.error.application_unavailable" }],
  ["conversation_mode_unsupported", { id: "start.error.conversation_mode_unsupported" }],
  [JOIN_IMAGES_UNSUPPORTED, { id: "start.error.join_images_unsupported" }],
  ["provider_cli_unavailable", { id: "start.error.provider_cli_unavailable" }],
  ["session_host_unavailable", { id: "start.error.session_host_unavailable" }],
  ["workspace_start_failed", { id: "start.error.workspace_start_failed" }],
]);

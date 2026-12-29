import { useIntl } from "react-intl";
import { Presence, Select } from "@lervo/ui";

/**
 * Which provider's command-line tool starts the conversation: a quiet round chooser beside the
 * participants chip, shown only while more than one provider is offered (`chosen` is null
 * otherwise; Lervo ADE patterns, "The start card").
 */
export function ProviderChoice(props: {
  offered: readonly { provider: string; displayName: string; installed: boolean }[];
  chosen: string | null;
  onChange: (provider: string) => void;
}) {
  const intl = useIntl();
  return (
    <Presence as="span">
      {props.chosen === null ? null : (
        <Select
          round
          label={intl.formatMessage({ id: "start.provider.label" })}
          value={props.chosen}
          options={props.offered.map((item) => ({
            value: item.provider,
            text: item.installed
              ? item.displayName
              : intl.formatMessage({ id: "start.provider.missing" }, { name: item.displayName }),
            disabled: !item.installed,
          }))}
          onChange={props.onChange}
        />
      )}
    </Presence>
  );
}

import { FormattedNumber } from "react-intl";

/** A computer's memory is counted in powers of two, as macOS counts it, and called GB. */
const BYTES_PER_GIGABYTE = 1024 ** 3;

export function Gigabytes({ bytes }: { bytes: number }) {
  return (
    <FormattedNumber
      value={bytes / BYTES_PER_GIGABYTE}
      minimumFractionDigits={1}
      maximumFractionDigits={1}
    />
  );
}

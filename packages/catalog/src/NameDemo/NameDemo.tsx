import { useState } from "react";
import { EditableName } from "@lervo/ui";
import styles from "../Catalog/Catalog.module.css";

/**
 * A name that turns into its field when pressed, in the type of what holds it: a heading, as an
 * agent's name is, or the header's title.
 */
export function NameDemo(props: { heading: boolean }) {
  const [name, setName] = useState("Release reviewer");
  const editable = <EditableName name={name} label="Name" action="Rename" onRename={setName} />;
  return props.heading ? <h3 className={styles.nameHeading}>{editable}</h3> : editable;
}

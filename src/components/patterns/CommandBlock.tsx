// CommandBlock — one shell command the operator copies out and runs
// elsewhere: the CLI download line, the kubeconfig line, the OpenSSL export
// behind a PKCS#12 bundle.
//
// One shared treatment for fill, prompt character and copy-button geometry,
// used by `ViewDialog.commands` (and so by the images detail CLI dialog and
// the k8s detail kubeconfig dialog) and by the certificate import dialog.
//
// - No accent-dark fill: a command is machine material like every other mono
//   block in a dialog, not a terminal emulator.
// - No `$ ` prompt glyph: it is not part of the command, and a character that
//   must be excluded from the copied string is one that eventually gets
//   included by accident.
// - No caption slot: the label is the surface's — a ViewDialog row's label
//   column, a FormDialog field's label.
// - Long commands wrap (`pre-wrap` + `overflow-wrap: anywhere`) instead of
//   scrolling their tail out of reach. `word-break: break-all` is not used:
//   it breaks a token like `chain.pem` mid-word even when the adjacent space
//   would have fit — a command shown verbatim cannot lose a token boundary.
//   `anywhere` still keeps one un-spaced token (a UUID, an endpoint URL) from
//   overflowing.
import { cn } from "@/lib/utils";

import { CopyButton } from "./CopyButton";
import styles from "./CommandBlock.module.css";

export interface CommandBlockProps {
  /** The command, verbatim — never decorated with a prompt character. */
  value: string;
  /** The overlaid copy action. @default true */
  copyable?: boolean;
  /** What the copy button announces it copied. @default "command" */
  copyLabel?: string;
  className?: string;
}

export function CommandBlock({ value, copyable = true, copyLabel = "command", className }: CommandBlockProps) {
  return (
    <div className={cn(styles.block, className)}>
      <pre className={copyable ? styles.textWithCopy : styles.text}>{value}</pre>
      {copyable ? <CopyButton value={value} label={copyLabel} floating /> : null}
    </div>
  );
}

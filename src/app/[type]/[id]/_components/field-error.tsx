"use client";

/**
 * FieldError — shared inline field-validation error row. The optional `id` lets a field
 * reference the row from `aria-describedby`, and `role="alert"` is always set so the message is
 * announced when it appears.
 */

import { Glyph } from "@/components/icons";
import styles from "./field-error.module.css";

export function FieldError({ id, message }: { id?: string; message: string }) {
  return (
    <div id={id} role="alert" className={styles.fieldError}>
      <span className={styles.fieldErrorIcon}><Glyph name="alert" size={14} strokeWidth={1.8} /></span>
      {message}
    </div>
  );
}

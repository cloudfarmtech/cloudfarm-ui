"use client";

/**
 * KeyValueSection — the ONE detail-page key→value section.
 *
 * Servers · Metadata, Volumes · Metadata, Volumes · Encryption, Images ·
 * Properties, Kubernetes · Labels, and (in `draft` mode) the create-page
 * key/value editors all mount this. Capabilities differ per surface; the object
 * does not.
 *
 * WHY NOT SubResourceTable: a sub-resource table lists RECORDS — a row is a
 * resource with an identity, a state and a route, so it earns column headers,
 * width presets, drag-resize and a permanent action track. A key→value map has
 * two columns of the same kind on every screen, no per-row identity and nowhere
 * to navigate. This keeps the sub-table's density and hairlines and drops the
 * rest. It is a sibling of that pattern, not a variant of it.
 *
 * The section shell (Accordion + SectionState) stays with the screen: this
 * component owns the list, its empty line and its skeleton — never the section's
 * error state, which stays in the screen's existing per-section error slot.
 */

import * as React from "react";

import { Glyph } from "@/components/icons";
import { DialogSpinner } from "@/components/patterns/DialogShell";
import { CopyButton } from "@/components/patterns/ValueCell";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { resolveActionWidth } from "@/lib/table-layout";
import { cn } from "@/lib/utils";
import { spacedKeyWarning } from "@/lib/validation/field-rules";

import styles from "./KeyValueSection.module.css";

/** Below this much section width the pair stacks, key above value. */
const NARROW_AT = 420;

export interface KeyValueRow {
  key: string;
  value: string;
  /** Opt this row into the inline copy affordance (technical values). */
  copy?: boolean;
  /** `false` exempts this row from a capability the section otherwise has. */
  editable?: boolean;
  removable?: boolean;
  /**
   * Stable React key for DRAFT rows only. In read mode `key` is already unique
   * and identifies the row; in draft mode a row's key is user-typed and starts
   * empty, so the index would be the only fallback — and indexing breaks
   * middle-removal, which reuses the removed row's input node for its
   * successor. The three create pages already carry a per-row `id` for exactly
   * this reason (`ImagesCreateClient.tsx`, `VolumesCreateClient.tsx`); they
   * pass it here so this component does not index by position.
   */
  rowKey?: string;
}

export interface KeyValueGate {
  ok: boolean;
  reason?: React.ReactNode;
}

export interface KeyValueSectionProps {
  rows: KeyValueRow[];
  /** Singular noun used in accessible names and generated copy: "metadata" | "property" | "label". */
  noun: string;
  /** The "+" row's tooltip and accessible name. Defaults to `Add ${noun}`. */
  addLabel?: string;
  /** The section's own one-line empty sentence. Omitted in draft mode: the
   *  field's label already says what the field is. */
  emptyText?: string;
  /** "Remove" (a row that exists only inside its parent) | "Delete". Default "Remove". */
  removeVerb?: string;
  /** Read-only provenance line above the list (Encryption). */
  note?: React.ReactNode;
  loading?: boolean;
  canEdit?: boolean;
  canAdd?: boolean;
  canRemove?: boolean;
  gate?: KeyValueGate;
  onSaveValue?: (key: string, value: string) => Promise<unknown> | void;
  onAddPair?: (key: string, value: string) => Promise<unknown> | void;
  onRemove?: (row: KeyValueRow) => void;
  draft?: boolean;
  onChange?: (pairs: [string, string][]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
}

/** Observe the section's own width so the stacked layout is a function of the
 *  space the section actually has, not of the viewport. */
function useNarrow(ref: React.RefObject<HTMLDivElement | null>): boolean {
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => setNarrow(entries[0].contentRect.width < NARROW_AT));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return narrow;
}

export function KeyValueSection({
  rows,
  noun,
  addLabel,
  emptyText,
  note,
  loading,
  canEdit = false,
  canAdd = false,
  canRemove = false,
  removeVerb = "Remove",
  gate = { ok: true },
  onSaveValue,
  onAddPair,
  onRemove,
  draft,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
}: KeyValueSectionProps) {
  const wrap = React.useRef<HTMLDivElement>(null);
  const narrow = useNarrow(wrap);

  type Editor =
    | { mode: "idle" }
    | { mode: "edit"; key: string; draft: string; saving: boolean; error: string | null }
    | { mode: "add"; k: string; v: string; saving: boolean; error: string | null; errorField: "k" | "v" | null };

  const [editor, setEditor] = React.useState<Editor>({ mode: "idle" });
  const errorId = React.useId();

  // Focus management for the inline editor — the dialog-restore promise
  // (CONTRIBUTING.md, "Accessibility baseline": focus returns to its trigger
  // when a dialog closes) applied to a row that opens in place instead of in an
  // overlay. One mechanism
  // (a ref + an effect keyed on mode/row, not three autoFocus props) drives
  // every open — pencil, in-list "+", and the external `addOpen` — and one
  // mechanism drives every close back to whichever control opened it.
  const pencilRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const addTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const editValueRef = React.useRef<HTMLInputElement>(null);
  const addKeyRef = React.useRef<HTMLInputElement>(null);
  const restoreTarget = React.useRef<{ type: "edit"; key: string } | { type: "add" } | null>(null);

  // Identifies which OPEN this is, bumped every time a new edit or add
  // session starts (never on a keystroke or a commit). `commitEdit`/
  // `commitAdd` capture it before the await; if the operator has since left
  // for a different row, a different add session, or closed the section
  // entirely, the id no longer matches and the settled promise is a no-op —
  // it can neither close nor error a session it was never for.
  const sessionIdRef = React.useRef(0);

  const openSignature = editor.mode === "edit" ? `edit:${editor.key}` : editor.mode === "add" ? "add" : "idle";

  // Open: land the operator in the field they are about to type in.
  React.useEffect(() => {
    if (openSignature.startsWith("edit:")) editValueRef.current?.focus();
    else if (openSignature === "add") addKeyRef.current?.focus();
  }, [openSignature]);

  // Close: return focus to the control that opened the editor — the pencil
  // for an edit, the "+" trigger for an add. If that control no longer
  // exists (its row was removed, or the section lost `canAdd`), fall back to
  // the section wrapper rather than stranding focus on <body>.
  const prevOpenRef = React.useRef(openSignature);
  React.useEffect(() => {
    const wasOpen = prevOpenRef.current !== "idle";
    const isNowIdle = openSignature === "idle";
    prevOpenRef.current = openSignature;
    if (!wasOpen || !isNowIdle) return;
    const target = restoreTarget.current;
    restoreTarget.current = null;
    const el =
      target?.type === "edit"
        ? (pencilRefs.current.get(target.key) ?? null)
        : target?.type === "add"
          ? addTriggerRef.current
          : null;
    (el ?? wrap.current)?.focus();
  }, [openSignature]);

  // Add is reached ONLY through this section's own "+" row. There is no
  // external opener, so a caller cannot open the editor from outside and there
  // is no flag to report a close back to.
  const closeEditor = () => {
    setEditor({ mode: "idle" });
  };

  const setEditing = (key: string) => {
    const row = rows.find((r) => r.key === key);
    restoreTarget.current = { type: "edit", key };
    sessionIdRef.current += 1;
    setEditor({ mode: "edit", key, draft: row?.value ?? "", saving: false, error: null });
  };

  const commitEdit = () => {
    if (editor.mode !== "edit") return;
    // Validate on the trimmed value (blank/whitespace-only is still rejected)
    // but SEND the value raw: the value is sent untouched, so a trailing space
    // an operator never typed themselves (just opened the pencil and pressed
    // Save) is not silently stripped from the backend's stored string.
    if (!editor.draft.trim()) {
      setEditor({ ...editor, error: "Enter a value" });
      return;
    }
    const value = editor.draft;
    const session = sessionIdRef.current;
    setEditor({ ...editor, saving: true, error: null });
    Promise.resolve(onSaveValue?.(editor.key, value)).then(
      () => {
        // The operator may have switched to a different row's editor (or
        // closed the section) while this save was in flight — a stale
        // resolution must not close whatever is open now.
        if (sessionIdRef.current === session) closeEditor();
      },
      // A failed save keeps the editor OPEN with the entered value: the operator
      // never retypes. The verbatim backend fault rides the tracked toast the
      // mutation hook already raises; this is the field's own one-clause state.
      // Same staleness guard as the resolve path — a rejection for a row the
      // operator has since left must not paint an error on whatever is open now.
      () => {
        if (sessionIdRef.current !== session) return;
        setEditor((e) => (e.mode === "edit" ? { ...e, saving: false, error: `Couldn’t save ${noun}` } : e));
      },
    );
  };

  const commitAdd = () => {
    if (editor.mode !== "add") return;
    // Key trimmed and SENT trimmed (an identifier). Value validated on the
    // trimmed form but SENT raw, same parity rule as commitEdit above.
    const k = editor.k.trim();
    if (!k) { setEditor({ ...editor, error: "Enter a key", errorField: "k" }); return; }
    if (rows.some((r) => r.key === k)) { setEditor({ ...editor, error: "Key already exists", errorField: "k" }); return; }
    if (!editor.v.trim()) { setEditor({ ...editor, error: "Enter a value", errorField: "v" }); return; }
    const v = editor.v;
    const session = sessionIdRef.current;
    setEditor({ ...editor, saving: true, error: null, errorField: null });
    Promise.resolve(onAddPair?.(k, v)).then(
      () => {
        if (sessionIdRef.current === session) closeEditor();
      },
      () => {
        if (sessionIdRef.current !== session) return;
        setEditor((e) => (e.mode === "add" ? { ...e, saving: false, error: `Couldn’t save ${noun}`, errorField: "v" } : e));
      },
    );
  };

  // Draft rows always carry exactly one action, the neutral remove — so the
  // track is reserved regardless of the read-mode capability set.
  const actionCount = draft ? 1 : (canEdit ? 1 : 0) + (canRemove ? 1 : 0);
  const actionsW = resolveActionWidth(actionCount);

  // CopyButton owns the clipboard write and its own "Copied" tick; this fires
  // after a successful copy so the section still emits the product's copy toast
  // (`src/app/[type]/_components/cells.tsx` is the precedent for its shape).
  // No consumer opt-out: the copy toast (docs/UI-CONVENTIONS.md,
  // "Notifications") is a baseline, not a per-row choice a screen can suppress.
  const doCopy = (row: KeyValueRow) => {
    toast.success(`Copied ${row.key}`, row.value);
  };

  /**
   * The one action affordance in this section: a ghost IconButton at `sm` with a
   * 16px glyph — the row-action box every other detail page renders, so a row
   * here reads at exactly the weight of a row there.
   *
   * A gated action stays VISIBLE and disabled with the reason in a tooltip: the
   * operator can see what the section can do and read why they cannot do it. A
   * disabled <button> fires no pointer events, so ReasonTooltip wraps it in a
   * focusable span — which is also what raises a gated action for the keyboard.
   * A disabled destructive action is never danger-toned; IconButton already
   * neutralises tone when disabled.
   */
  const action = (
    glyph: "pencil" | "trash",
    label: string,
    onClick: () => void,
    danger?: boolean,
    ref?: React.Ref<HTMLButtonElement>,
  ) => {
    const btn = (
      <IconButton
        ref={ref}
        size="sm"
        variant="ghost"
        tone={danger && gate.ok ? "danger" : undefined}
        disabled={!gate.ok}
        label={label}
        onClick={gate.ok ? onClick : undefined}
      >
        <Glyph name={glyph} size={16} strokeWidth={1.8} />
      </IconButton>
    );
    return gate.ok ? btn : <ReasonTooltip reason={gate.reason}>{btn}</ReasonTooltip>;
  };

  const rowActions = (row: KeyValueRow) => {
    if (!actionCount) return null;
    return (
      <span className={styles.actions}>
        {canEdit && row.editable !== false
          ? action("pencil", `Edit ${noun} ${row.key}`, () => setEditing(row.key), undefined, (el) => {
              if (el) pencilRefs.current.set(row.key, el);
              else pencilRefs.current.delete(row.key);
            })
          : null}
        {canRemove && row.removable !== false
          ? action("trash", `${removeVerb} ${noun} ${row.key}`, () => onRemove?.(row), true)
          : null}
      </span>
    );
  };

  const keyCell = (row: KeyValueRow) => (
    <span title={row.key} className={cn(styles.cell, styles.mono, styles.clip, styles.key)}>
      {row.key}
    </span>
  );

  const valueCell = (row: KeyValueRow) => {
    const missing = row.value === "" || row.value == null;
    const copyable = !missing && row.copy === true;
    return (
      <span className={cn(styles.cell, styles.valueCell)}>
        <span
          title={missing ? undefined : row.value}
          className={cn(styles.mono, styles.clip, missing ? styles.missing : styles.value)}
        >
          {missing ? "—" : row.value}
        </span>
        {copyable ? (
          <span className={styles.copySlot}>
            <CopyButton text={row.value} label={`Copy ${row.key}`} onCopied={() => doCopy(row)} />
          </span>
        ) : null}
      </span>
    );
  };

  const readRow = (row: KeyValueRow) => (
    <div key={row.key} className={styles.row}>
      {narrow ? (
        <span className={styles.stack}>
          {keyCell(row)}
          {valueCell(row)}
        </span>
      ) : (
        <>
          {keyCell(row)}
          {valueCell(row)}
        </>
      )}
      {rowActions(row)}
    </div>
  );

  /** × cancels, ✓ commits. Icon controls, not labelled buttons: labelled words
   *  out-weigh a one-field edit, and check/x are the corpus' commit/dismiss
   *  glyphs. The pending commit keeps its place and swaps the check for the
   *  spinner. */
  const editorButtons = (onCommit: () => void, commitLabel: string, saving: boolean) => (
    <span className={styles.editorButtons}>
      <IconButton size="sm" variant="ghost" label="Cancel" disabled={saving} onClick={closeEditor}>
        <Glyph name="close" size={16} strokeWidth={1.8} />
      </IconButton>
      <IconButton size="sm" variant="ghost" label={commitLabel} disabled={saving} onClick={onCommit}>
        {saving ? <DialogSpinner size={16} /> : <Glyph name="check" size={16} strokeWidth={2} />}
      </IconButton>
    </span>
  );

  const fieldError = (message: string | null) =>
    message ? <span id={errorId} className={styles.fieldError}>{message}</span> : null;

  /** A non-blocking caution under the add row. Derived from the draft on every
   *  render rather than stored, so the editor union keeps its two shapes and
   *  there is no second piece of state to clear. Suppressed while a real error
   *  is showing — one message at a time, the same rule `field-rules.ts` states
   *  for composed validators. */
  const fieldNote = (message: string | undefined, suppressed: boolean) =>
    message && !suppressed ? <span className={styles.fieldNote}>{message}</span> : null;

  const editRow = (row: KeyValueRow) => {
    if (editor.mode !== "edit") return null;
    return (
      <div key={row.key} className={cn(styles.row, styles.editRow)}>
        <span
          title={row.key}
          className={cn(styles.cell, styles.mono, styles.clip, styles.key, styles.keyDim, styles.keyCellTop)}
        >
          {row.key}
        </span>
        <div className={styles.editor}>
          <div className={styles.editorFields}>
            <Input
              ref={editValueRef}
              mono
              className={styles.editorInput}
              value={editor.draft}
              aria-label={`Value for ${row.key}`}
              aria-invalid={editor.error ? true : undefined}
              aria-describedby={editor.error ? errorId : undefined}
              disabled={editor.saving}
              onChange={(e) => setEditor({ ...editor, draft: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  closeEditor();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  commitEdit();
                }
              }}
            />
            {editorButtons(commitEdit, "Save", editor.saving)}
          </div>
          {fieldError(editor.error)}
        </div>
      </div>
    );
  };

  const addRow = () => {
    if (editor.mode !== "add") return null;
    return (
      <div className={cn(styles.addFields, !rows.length && styles.addFieldsBare)}>
        <div className={styles.editorFields}>
          <Input
            ref={addKeyRef}
            mono
            className={styles.editorInput}
            placeholder={keyPlaceholder ?? "key"}
            value={editor.k}
            aria-label={`New ${noun} key`}
            aria-invalid={editor.errorField === "k" ? true : undefined}
            aria-describedby={editor.errorField === "k" ? errorId : undefined}
            disabled={editor.saving}
            onChange={(e) => setEditor({ ...editor, k: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeEditor();
              } else if (e.key === "Enter") {
                e.preventDefault();
                commitAdd();
              }
            }}
          />
          <Input
            mono
            className={styles.editorValueInput}
            placeholder={valuePlaceholder ?? "value"}
            value={editor.v}
            aria-label={`New ${noun} value`}
            aria-invalid={editor.errorField === "v" ? true : undefined}
            aria-describedby={editor.errorField === "v" ? errorId : undefined}
            disabled={editor.saving}
            onChange={(e) => setEditor({ ...editor, v: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeEditor();
              } else if (e.key === "Enter") {
                e.preventDefault();
                commitAdd();
              }
            }}
          />
          {editorButtons(commitAdd, "Add", editor.saving)}
        </div>
        {fieldError(editor.error)}
        {fieldNote(spacedKeyWarning(editor.k), editor.error != null)}
      </div>
    );
  };

  // The "+" trigger also opens the add row internally — same restore-target
  // bookkeeping as `setEditing`, so a close (cancel or a successful add)
  // always knows what to focus.
  const openAdd = () => {
    restoreTarget.current = { type: "add" };
    sessionIdRef.current += 1;
    setEditor({ mode: "add", k: "", v: "", saving: false, error: null, errorField: null });
  };

  // Controlled: draft mode never holds its own copy of `rows`. Every change
  // reports the whole set up as [[key, value], ...] — the shape all three
  // create pages already hold — and the page re-renders this component with
  // the next `rows`.
  const emit = (next: KeyValueRow[]) => onChange?.(next.map((r) => [r.key, r.value] as [string, string]));

  /** Add is a bare "+" in a new row at the END of the list, not a button in the
   *  accordion header: the header row IS the collapse trigger, so an action
   *  inside it would nest a button in a button and eat the collapse hit area,
   *  and its meta slot fades to 0 on open — exactly when Add becomes reachable.
   *  It reads as "one more pair", which is what the affordance means here. */
  const addTrigger = (bare?: boolean) => {
    const label = addLabel ?? `Add ${noun}`;
    const btn = (
      <IconButton
        ref={addTriggerRef}
        size="sm"
        variant="ghost"
        disabled={!gate.ok}
        label={label}
        onClick={
          gate.ok
            ? draft
              ? () => emit([...rows, { key: "", value: "" }])
              : openAdd
            : undefined
        }
      >
        <Glyph name="plus" size={16} strokeWidth={1.8} />
      </IconButton>
    );
    return (
      <div className={cn(styles.addTrigger, bare && styles.addTriggerBare)}>
        {gate.ok ? btn : <ReasonTooltip reason={gate.reason}>{btn}</ReasonTooltip>}
      </div>
    );
  };

  /** Draft mode: on a create page nothing is saved yet, so every row IS the
   *  editor — two mono inputs and a neutral remove, on the section's own
   *  column shares, with the same "+" row at the end. No separators, no hover
   *  wash, no empty sentence, no Save/Cancel — see the module docblock. */
  // Sentence case, matching the read-mode add row's "New metadata key" /
  // "New metadata value" (docs/UI-CONVENTIONS.md, "Copy, casing and
  // terminology" — form-field labels are sentence case).
  const nounCap = noun.charAt(0).toUpperCase() + noun.slice(1);

  const draftBody = () => (
    <div className={styles.draftList}>
      {rows.map((row, i) => {
        const field = (which: "key" | "value") => (
          <Input
            mono
            placeholder={which === "key" ? (keyPlaceholder ?? "key") : (valuePlaceholder ?? "value")}
            value={which === "key" ? row.key : row.value}
            aria-label={`${nounCap} ${which} ${i + 1}`}
            onChange={(e) => {
              const next = rows.slice();
              next[i] = which === "key" ? { ...row, key: e.target.value } : { ...row, value: e.target.value };
              emit(next);
            }}
          />
        );
        const remove = (
          <span className={styles.draftAction}>
            <IconButton
              size="sm"
              variant="ghost"
              label={`Remove ${noun} row ${i + 1}`}
              onClick={() => emit(rows.filter((_, j) => j !== i))}
            >
              <Glyph name="trash" size={16} strokeWidth={1.8} />
            </IconButton>
          </span>
        );
        return (
          // rowKey when the page owns stable ids (all three create pages do);
          // the index only as a last resort.
          <div key={row.rowKey ?? String(i)} className={styles.draftRow}>
            {narrow ? (
              <span className={styles.draftStack}>
                {field("key")}
                {field("value")}
              </span>
            ) : (
              <>
                {field("key")}
                {field("value")}
              </>
            )}
            {remove}
          </div>
        );
      })}
      {addTrigger(true)}
    </div>
  );

  // Same two tracks and the same row padding as the data, so the read resolving
  // never moves anything.
  const skeleton = (
    <div className={styles.list} data-testid="kv-loading">
      {[0, 1, 2].map((i) => (
        <div key={i} className={styles.row}>
          <Skeleton className={styles.cell} style={{ height: 12, width: i === 1 ? "58%" : "72%" }} />
          <Skeleton className={styles.cell} style={{ height: 12, width: i === 2 ? "44%" : "66%" }} />
          {actionsW ? <span /> : null}
        </div>
      ))}
    </div>
  );

  let body: React.ReactNode;
  if (draft) {
    body = draftBody();
  } else if (loading) {
    body = skeleton;
  } else if (!rows.length && editor.mode !== "add") {
    body = (
      <div className={styles.list}>
        <div className={styles.empty}>{emptyText}</div>
        {canAdd ? addTrigger(true) : null}
      </div>
    );
  } else {
    body = (
      <div className={styles.list}>
        {rows.map((row) =>
          editor.mode === "edit" && editor.key === row.key ? editRow(row) : readRow(row),
        )}
        {editor.mode === "add" ? addRow() : canAdd ? addTrigger() : null}
      </div>
    );
  }

  return (
    <div
      ref={wrap}
      data-kv-list
      tabIndex={-1}
      className={cn(styles.section, narrow && styles.narrow)}
      style={{ "--kv-actions-w": `${actionsW}px` } as React.CSSProperties}
    >
      {note ? (
        <div className={styles.note}>
          <span className={styles.noteIcon}>
            <Glyph name="info" size={15} strokeWidth={1.7} />
          </span>
          {note}
        </div>
      ) : null}
      {body}
    </div>
  );
}

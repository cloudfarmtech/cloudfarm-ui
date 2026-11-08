"use client";

/**
 * TagField — the ONE tag editor.
 *
 * Chips live INSIDE the field frame, on dialogs and on full-page creates
 * alike. There is no separate "Add" button: a second affordance for a commit
 * key that already exists is what lets each screen drift.
 *
 * It lives in `ui/` rather than `patterns/` because it is a missing
 * PRIMITIVE, not a composed capability (CONTRIBUTING.md, "Component
 * boundary"). `patterns/FormDialog` re-exports it.
 *
 * WHO OWNS THE RULES. The component does, live from the first character, so
 * every surface that edits tags enforces the same validation.
 *
 * Three behaviours are easy to lose and are NOT optional:
 *
 *   - one `onAdd` per tag, ONE PER TICK. See `queue` below.
 *   - a rejected draft KEEPS ITS TEXT. See `commit` below.
 *   - at cap is a HINT, not an error. See `atCap` below.
 */

import * as React from "react";

import { cn } from "@/lib/utils";
import { Tag } from "@/components/ui/tag";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";
import styles from "./tag-field.module.css";

/** Inclusive max length for a single tag under `rules="tag"` (Nova's limit,
 *  which Neutron and Octavia also honour). This is the one definition. */
export const TAG_MAX_LENGTH = 60;

/** Max tags one resource may carry under `rules="tag"` (Nova caps at 50).
 *  `use-bulk-server-actions.ts` imports this for the fan-out's per-instance
 *  cap — for n > 1 targets the cap is only knowable per instance. */
export const TAG_MAX = 50;

/** Within this many of the cap, the field shows its `n / max` counter. */
const COUNTER_WITHIN = 10;

export type TagRules = "tag" | "plain";

export interface TagFieldProps {
  /** Wire this to the enclosing field's `id` so `<label htmlFor>` reaches the
   *  input. A chip editor's placeholder is not a label — without this the
   *  field is unlabelled for assistive tech, an axe `label` violation, and
   *  colour-contrast is the ONLY a11y rule this product exempts. */
  id?: string;
  tags: string[];
  /** Fires once per committed tag, at most once per tick — see `queue`. */
  onAdd?: (tag: string) => void;
  onRemove?: (tag: string) => void;
  /**
   * `"tag"` turns on the resource-tag ruleset: a comma is a COMMIT key (so
   * `web, prod, eu` is three chips), 1–`TAG_MAX_LENGTH` characters, no
   * slash, no duplicate, and `max` defaults to `TAG_MAX`.
   *
   * `"plain"` (the default) commits on Enter and blur only, and constrains
   * nothing but duplicates. The Trove CIDR allowlists need it: a CIDR
   * contains a slash, and the tag ruleset would reject every value.
   */
  rules?: TagRules;
  /** Names the thing in generated messages. @default "tag" */
  noun?: string;
  /** Cap on the chip count. @default TAG_MAX under `rules="tag"`, none otherwise. */
  max?: number;
  /**
   * A COUNT of entries that already exist on the target and so count toward
   * `max` without appearing as chips. The bulk Add-tags dialog passes the
   * sole target's existing tag count, which is what makes the field refuse
   * the 51st chip instead of letting the submit fail.
   */
  reserved?: number;
  /** Hint-tier note shown beside the cap message — names the target. */
  capNote?: React.ReactNode;
  /** A form error from the caller (a failed submit). Outranks the draft's own. */
  error?: React.ReactNode;
  /** Marks the frame invalid without supplying a message. */
  invalid?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /**
   * Replaces the RULESET's character rules for one service, keeping the
   * commit keys, the duplicate refusal and the cap. Glance caps an image tag
   * at 255 characters and constrains nothing else, so the default
   * `rules="tag"` character rules would refuse tags the service accepts
   * (`ui/test:tag.v1` and a 200-character tag, for example). Returns a
   * message to refuse with, or null/undefined to accept.
   */
  validate?: (tag: string) => string | null | undefined;
}

export function TagField({
  id,
  tags,
  onAdd,
  onRemove,
  rules = "plain",
  noun = "tag",
  max,
  reserved = 0,
  capNote,
  error,
  invalid,
  placeholder,
  disabled = false,
  validate,
}: TagFieldProps) {
  const [draft, setDraft] = React.useState("");
  const [draftError, setDraftError] = React.useState<string | null>(null);
  const [focused, setFocused] = React.useState(false);

  const cap = max ?? (rules === "tag" ? TAG_MAX : undefined);
  const used = tags.length + reserved;
  // At cap NOTHING WAS REJECTED. The input disables and the line under
  // the field is hint-tier, never the danger tier a refusal earns.
  const atCap = cap != null && used >= cap;
  const showCounter = cap != null && used >= cap - COUNTER_WITHIN;

  /* ------------------------------- the queue ----------------------------- *
   * A comma or a pasted "web, prod, eu" commits three tags. Every call site
   * appends to the list it captured at its own render
   * (`onAdd: (t) => setTags(tags.concat(t))`), so firing three `onAdd` calls
   * inside one event lets React batch them and the LAST one wins — the paste
   * arrives as "eu". So the batch is queued and drained ONE TAG PER TICK:
   * each effect pass emits the head, the parent re-renders with the tag
   * applied, and the next pass runs against a freshly-captured `onAdd`.
   *
   * Two alternatives are deliberately not used: changing `onAdd` to take an
   * array, and pushing functional setState onto the call sites. Either makes
   * a paste's correctness a property of each screen instead of this
   * component's.
   * ---------------------------------------------------------------------- */
  const [queue, setQueue] = React.useState<string[]>([]);
  React.useEffect(() => {
    if (queue.length === 0) return;
    const [head, ...rest] = queue;
    onAdd?.(head);
    setQueue(rest);
    // `onAdd` is deliberately not a dependency: this must run once per queue
    // change, and the closure is already the current render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue]);

  /** The ruleset's verdict on ONE candidate, against the tags it would join. */
  const ruleError = React.useCallback(
    (value: string, against: string[]): string | null => {
      if (against.includes(value)) return `That ${noun} is already in the list.`;
      if (validate) return validate(value) ?? null;
      if (rules !== "tag") return null;
      if (value.length > TAG_MAX_LENGTH) {
        return `A ${noun} must be 1–${TAG_MAX_LENGTH} characters.`;
      }
      // A comma is a COMMIT key here, not a rejection, so it is not checked.
      if (value.includes("/")) return `A ${noun} can’t contain a slash.`;
      return null;
    },
    [noun, rules, validate],
  );

  /* ------------------------------- the commit ---------------------------- *
   * Validate from the first character. A rejected draft is NEITHER committed
   * NOR cleared: it stays in the field with its error under it and danger ink
   * on the frame.
   *
   * A multi-tag draft commits its valid prefix and keeps the first failing
   * part — and everything after it — in the field, so nothing the operator
   * typed is lost and the message points at what is still wrong.
   *
   * Blur REFUSES an invalid draft rather than silently committing it. Blur
   * still commits a VALID draft.
   * ---------------------------------------------------------------------- */
  const commit = React.useCallback(
    (raw: string) => {
      const parts = rules === "tag" ? raw.split(",") : [raw];
      const accepted: string[] = [];
      let rejectedAt = -1;
      let message: string | null = null;

      for (let i = 0; i < parts.length; i++) {
        const value = parts[i].trim();
        // An empty part — a trailing comma, or an all-whitespace draft — is
        // skipped, not refused. Committing nothing is not an error.
        if (value === "") continue;
        if (cap != null && used + accepted.length >= cap) {
          rejectedAt = i;
          message = capMessage(cap, noun);
          break;
        }
        const err = ruleError(value, [...tags, ...accepted]);
        if (err) {
          rejectedAt = i;
          message = err;
          break;
        }
        accepted.push(value);
      }

      // The FIRST accepted tag is emitted SYNCHRONOUSLY; only the rest are
      // queued. The queue exists to serialise MULTIPLE onAdd calls — with one
      // tag there is nothing to serialise, and deferring it by a tick loses the
      // draft on the commonest path there is: type a tag, click Save. The blur
      // that the click itself causes has to have applied the tag before the
      // submit handler reads the list.
      if (accepted.length > 0) {
        onAdd?.(accepted[0]);
        if (accepted.length > 1) setQueue((q) => [...q, ...accepted.slice(1)]);
      }
      setDraft(rejectedAt === -1 ? "" : parts.slice(rejectedAt).join(","));
      setDraftError(message);
      return rejectedAt === -1;
    },
    [cap, noun, onAdd, rules, ruleError, tags, used],
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit(draft);
      return;
    }
    if (e.key === "," && rules === "tag") {
      e.preventDefault();
      commit(draft);
      return;
    }
    // Backspace on an EMPTY draft removes the last chip — the standard chip
    // editor affordance, and the only keyboard route to a remove that does
    // not require tabbing through every chip's ✕.
    if (e.key === "Backspace" && draft === "" && tags.length > 0) {
      e.preventDefault();
      onRemove?.(tags[tags.length - 1]);
      setDraftError(null);
    }
  };

  const capText = atCap ? capMessage(cap!, noun) : null;
  const shownError = error ?? draftError;
  const showInvalid = invalid || !!shownError;

  return (
    <div className={styles.wrap}>
      <div
        className={cn(
          styles.frame,
          focused && !disabled && styles.frameFocus,
          showInvalid && styles.frameInvalid,
          disabled && styles.frameDisabled,
        )}
      >
        {tags.map((t) => (
          <TagChip key={t} value={t} disabled={disabled} onRemove={() => onRemove?.(t)} />
        ))}
        <input
          id={id}
          className={styles.input}
          value={draft}
          // At cap the input disables — nothing is rejected, there is simply
          // no room. The placeholder says so rather than inviting a keystroke
          // that would be refused.
          disabled={disabled || atCap}
          placeholder={atCap ? "Limit reached" : (placeholder ?? `Add a ${noun}…`)}
          aria-invalid={showInvalid || undefined}
          aria-describedby={shownError || capText ? `${id ?? "cf-tag-field"}-msg` : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            // Live from the first character: a correction clears the refusal
            // as it is typed, instead of waiting for the next commit.
            if (draftError) setDraftError(null);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commit(draft);
          }}
          onPaste={(e) => {
            if (rules !== "tag") return;
            const text = e.clipboardData.getData("text");
            if (!text.includes(",")) return;
            e.preventDefault();
            commit(draft + text);
          }}
        />
      </div>
      {(shownError || capText || showCounter) && (
        <div className={styles.footer}>
          {(shownError || capText) && (
            <p
              id={`${id ?? "cf-tag-field"}-msg`}
              className={cn(
                styles.message,
                shownError ? styles.messageError : styles.messageHint,
              )}
            >
              {shownError ?? (
                <>
                  {capText}
                  {capNote ? ` ${capNote}` : null}
                </>
              )}
            </p>
          )}
          {showCounter && (
            <span className={styles.counter}>
              {used} / {cap}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function capMessage(cap: number, noun: string): string {
  return `Limit reached — at most ${cap} ${noun}s.`;
}

/**
 * One chip. `Tag` with `onRemove` is the single removable-chip shape.
 *
 * Only the TEXT track is clamped to `--tag-chip-max-w`, so the ✕ never slides
 * out of reach on a long tag, and the full value is revealed by the shared
 * clip tooltip — not a `title` attribute, which is invisible to the keyboard
 * and fires whether or not anything is actually cut off.
 */
function TagChip({
  value,
  disabled,
  onRemove,
}: {
  value: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  const [ref, clipped] = useClipped<HTMLSpanElement>(value);
  return (
    <Tag onRemove={disabled ? undefined : onRemove} removeLabel={`Remove ${value}`}>
      <ClipTooltip text={value} clipped={clipped}>
        <span ref={ref} className={styles.chipText}>
          {value}
        </span>
      </ClipTooltip>
    </Tag>
  );
}

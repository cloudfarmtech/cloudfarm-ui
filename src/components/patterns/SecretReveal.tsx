"use client";

// SecretReveal — the one-time-secret modal (generated private key, API token,
// service password). Makes accidental loss impossible: the close affordance (X,
// Esc, backdrop) and the primary Done button all stay INERT until the user
// checks the acknowledgement box, then all four unlock at once. Bespoke, NOT
// built on ui/dialog or DialogShell — both have an always-live close via
// onOpenChange, which is exactly what this component must not have before
// acknowledgement. Focus is trapped inside the dialog for its whole lifetime.
import * as React from "react";
import { AnimatePresence, motion } from "motion/react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DIALOG_PX, useDialogMotion, type DialogSize } from "@/components/ui/dialog";
import { CheckIcon, CopyIcon, Glyph, KpGlyph, KP_PATH } from "@/components/icons";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { copyToClipboard } from "@/lib/clipboard";

import { useBlockedReason } from "./blocked-reason";
import styles from "./SecretReveal.module.css";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Canonical dialog size scale. SecretReveal is bespoke (not built on ui/dialog's
// DialogContent) so it needs the raw px, but it derives them from the single
// source DIALOG_PX rather than keeping a copy.
const SIZE_PX = DIALOG_PX;

export interface SecretRevealMetaRow {
  /** Short uppercase label (e.g. "Name", "Type", "Scopes"). */
  label: React.ReactNode;
  /** The value shown beside the label. */
  value: React.ReactNode;
  /** Render the value in the mono font (an id, a token). @default false */
  mono?: boolean;
  /**
   * Adds a 22px inline copy affordance — for a re-fetchable value the
   * operator also has to hand off (e.g. a volume-transfer ID beside its
   * one-time auth key). Only meaningful when `value` is a string or number.
   */
  copyable?: boolean;
}

/**
 * The label as it should read inside a copy affordance's accessible name.
 * Word labels lowercase ("Name" → "Copy name"), acronyms stay verbatim
 * ("ID" → "Copy ID", "API token" → "Copy API token") — matching DetailHeader's
 * "Copy volume ID" lexicon.
 */
function copyName(label: string): string {
  return label
    .split(" ")
    .map((w) => (w && w === w.toUpperCase() && /[A-Z]/.test(w) ? w : w.toLowerCase()))
    .join(" ");
}

export interface SecretRevealProps {
  /** Controlled visibility. */
  open: boolean;
  /**
   * Called only when the user dismisses AFTER acknowledging (X, backdrop, Esc,
   * or Done with no `onDone`). Never fires while the interlock is locked.
   */
  onClose?: () => void;
  /** Dialog title — the success/creation headline (e.g. "Key pair created"). */
  title: React.ReactNode;
  /** Optional header glyph, rendered in --color-success-fg before the title. None by default. */
  icon?: React.ReactNode;
  /** Optional key/value rows shown above the secret (e.g. Name · Type). */
  meta?: SecretRevealMetaRow[];
  /** The one-time secret string, rendered in a copyable, scrollable mono block. */
  secret?: string;
  /** Label above the secret block, styled to match the meta labels. @default "Secret" */
  secretLabel?: string;
  /** Scroll cap for the secret block, px. @default 168 */
  secretMaxHeight?: number;
  /**
   * The irreversible-loss consequence, shown in the danger panel. A generic
   * default is provided; pass the resource-specific consequence.
   */
  warning?: React.ReactNode;
  /** When provided, renders a primary Download action (e.g. "Download .pem"). */
  onDownload?: () => void;
  /** Download button label. @default "Download" */
  downloadLabel?: string;
  /** Acknowledgement checkbox label. A safe default is provided. */
  acknowledgeLabel?: React.ReactNode;
  /** Primary footer button label. @default "Done" */
  doneLabel?: string;
  /** Fires when Done is clicked (only reachable once acknowledged). Falls back to `onClose`. */
  onDone?: () => void;
  /** Max width in px — ESCAPE HATCH; wins over `size` when set. */
  width?: number;
  /** Canonical size, used when `width` is not set. @default "md" */
  size?: DialogSize;
  /** Extra content rendered between the secret block and the download row. */
  children?: React.ReactNode;
}

const DEFAULT_WARNING =
  "This is the only time this secret is shown. If you close without saving it, it is lost for good and can’t be recovered.";
const DEFAULT_ACK =
  "I’ve saved this and understand it can’t be shown again.";

/** Why Done is held — ONE string, read by the footer region and by `title`
 *  alike, so the interlock can never be stated two ways. */
const HELD_REASON = "Save the secret, then check the box to continue";

/** The copyable, scrollable mono block that holds the secret. */
function SecretBlock({
  value,
  label,
  maxHeight,
}: {
  value: string;
  label: string;
  maxHeight: number;
}) {
  const [copied, setCopied] = React.useState(false);
  const name = copyName(label);
  const copy = () => {
    copyToClipboard(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };
  return (
    <div className={styles.secretBlock}>
      <pre
        className={styles.secretPre}
        style={{ maxHeight }}
        tabIndex={0}
        role="region"
        aria-label={`${name} (scrollable)`}
      >
        {value}
      </pre>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy ${name}`}
        title={copied ? "Copied" : `Copy ${name}`}
        className={styles.secretCopyBtn}
      >
        {copied ? <CheckIcon size={15} strokeWidth={2.2} /> : <CopyIcon size={15} strokeWidth={1.7} />}
      </button>
    </div>
  );
}

/**
 * A meta row value — optionally mono, optionally with an inline copy control.
 *
 * A one-time reveal often carries a second, NON-secret value the operator
 * also has to hand to someone (a volume-transfer ID beside its auth key).
 * That value is re-fetchable, so it must NOT wear the secret block's
 * one-time framing — it stays a meta row, but it still needs a copy
 * affordance the component owns rather than each caller hand-rolling one.
 */
function MetaValue({ row }: { row: SecretRevealMetaRow }) {
  const [copied, setCopied] = React.useState(false);
  const text = typeof row.value === "string" || typeof row.value === "number" ? String(row.value) : "";
  const name = typeof row.label === "string" ? copyName(row.label) : "value";
  const copy = () => {
    if (!text) return;
    copyToClipboard(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };
  return (
    <span className={styles.metaValueRow}>
      <span className={row.mono ? styles.metaValueMono : styles.metaValue}>{row.value}</span>
      {row.copyable && text ? (
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${name}`}
          title={copied ? "Copied" : `Copy ${name}`}
          className={styles.metaCopyBtn}
        >
          {copied ? <CheckIcon size={13} strokeWidth={2.2} /> : <CopyIcon size={13} strokeWidth={1.7} />}
        </button>
      ) : null}
    </span>
  );
}

export function SecretReveal(props: SecretRevealProps) {
  // The acknowledgement interlock has to start false on EVERY open, and this
  // dialog's whole point is that nothing dismisses it until the operator has
  // ticked it — so the body remounts on the open edge rather than being
  // un-ticked by an effect a frame after it is already on screen.
  const resetKey = useDialogResetKey(props.open);
  return <SecretRevealBody key={resetKey} {...props} />;
}

function SecretRevealBody({
  open,
  onClose,
  title,
  icon,
  meta,
  secret,
  secretLabel = "Secret",
  secretMaxHeight = 168,
  warning,
  onDownload,
  downloadLabel = "Download",
  acknowledgeLabel,
  doneLabel = "Done",
  onDone,
  width,
  size = "md",
  children,
}: SecretRevealProps) {
  const resolvedWidth = width ?? SIZE_PX[size];
  // The one definition of how a dialog opens and closes, shared with every
  // dialog that IS built on ui/dialog. Bespoke chrome, common motion.
  const { panel, scrim } = useDialogMotion();
  const [acked, setAcked] = React.useState(false);
  const held = useBlockedReason(acked ? undefined : HELD_REASON);
  const cardRef = React.useRef<HTMLDivElement>(null);
  const openerRef = React.useRef<HTMLElement | null>(null);
  const titleId = React.useId();

  // Move focus into the dialog on open, restore it to the opener on close.
  React.useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement as HTMLElement | null;
    const el = cardRef.current;
    if (el) {
      const first = el.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? el).focus();
    }
    return () => {
      openerRef.current?.focus?.();
    };
  }, [open]);

  // No early `if (!open) return null`: this dialog animates out like every
  // other one (it borrows ui/dialog's own timing), and an early return would
  // delete the tree in the very frame the close begins, leaving
  // `AnimatePresence` nothing to animate. Presence is decided at the bottom of
  // the render instead. The interlock is untouched — nothing below dismisses
  // anything until `acked` — and the focus restore keys off `open` rather than
  // off unmount, so it still happens the instant the dialog is dismissed rather
  // than when the animation finishes.

  // The safety interlock: nothing dismisses this dialog until `acked` is true.
  const dismissable = acked;
  const dismiss = () => {
    if (dismissable) onClose?.();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (dismissable) dismiss();
      return; // swallow Esc while locked
    }
    if (e.key !== "Tab") return;
    const card = cardRef.current;
    if (!card) return;
    const nodes = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (!nodes.length) {
      e.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const handleDone = () => {
    if (!acked) return;
    if (onDone) onDone();
    else onClose?.();
  };

  const warnText = warning ?? DEFAULT_WARNING;
  const ackText = acknowledgeLabel ?? DEFAULT_ACK;

  const surfaces = (
    <div
      key="secret-reveal"
      className={styles.overlay}
      onKeyDown={onKeyDown}
      // Dead to the pointer for the frames the close is playing: the card is on
      // its way out but still the topmost thing on the page.
      style={open ? undefined : { pointerEvents: "none" }}
    >
      <motion.div
        onClick={dismiss}
        className={dismissable ? `${styles.backdrop} ${styles.backdropOpen}` : styles.backdrop}
        initial={scrim.initial}
        animate={scrim.animate}
        exit={scrim.exit}
      />
      <motion.div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.card}
        style={{ maxWidth: resolvedWidth }}
        // No centring offset spread in here, unlike ui/dialog's panel: this
        // card is centred by the flex overlay around it, so its transform is
        // the scale and nothing else.
        initial={panel.initial}
        animate={panel.animate}
        exit={panel.exit}
      >
        {/* Header — title + (once acknowledged) a close X */}
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {icon ? <span className={styles.titleIcon}>{icon}</span> : null}
            {title}
          </h2>
          {dismissable ? (
            <button type="button" aria-label="Close" onClick={dismiss} className={styles.close}>
              <Glyph name="close" size={20} strokeWidth={1.8} />
            </button>
          ) : null}
        </div>

        {/* Body */}
        <div className={styles.body}>
          {meta && meta.length ? (
            <div className={styles.meta}>
              {meta.map((m, i) => (
                <div key={i} className={styles.metaRow}>
                  <span className={styles.metaLabel}>{m.label}</span>
                  <MetaValue row={m} />
                </div>
              ))}
            </div>
          ) : null}

          {secret != null ? (
            <div>
              <span className={styles.secretLabel}>{secretLabel}</span>
              <SecretBlock value={secret} label={secretLabel} maxHeight={secretMaxHeight} />
            </div>
          ) : null}

          {children}

          {onDownload ? (
            <Button
              variant="outline"
              iconLeft={<KpGlyph d={KP_PATH.download} size={16} sw={1.8} />}
              onClick={onDownload}
              style={{ alignSelf: "flex-start" }}
            >
              {downloadLabel}
            </Button>
          ) : null}

          {/* One-time caution — restrained: neutral container, the amber lives in the icon + words */}
          <div className={styles.warnPanel}>
            <span className={styles.warnIcon}>
              <KpGlyph d={KP_PATH.alert} size={17} sw={1.8} />
            </span>
            <p className={styles.warnText}>{warnText}</p>
          </div>

          {/* The acknowledgement gate — Checkbox's own Info-blue fill */}
          <label className={styles.ackRow}>
            <Checkbox checked={acked} onCheckedChange={setAcked} aria-label={typeof ackText === "string" ? ackText : "Acknowledge"} />
            <span className={styles.ackText}>{ackText}</span>
          </label>
        </div>

        {/* Footer — Done, disabled until acknowledged. The reason rides the
            same carrier every dialog CTA uses: Done holds the native
            `disabled`, so tabbing never reaches it and its `title` alone would
            be mouse-only — on the one dialog in the product that must not be
            dismissed by accident. The acknowledgement sentence one row up says
            what is being agreed to; only this says what to DO about it, which
            is why it needs a carrier of its own rather than a link to that
            sentence. One string feeds both the region and `title`. */}
        <div className={styles.footerStack}>
          {held.region}
          <div className={styles.footer}>
          <Button
            variant="primary"
            disabled={!acked}
            title={acked ? undefined : HELD_REASON}
            aria-describedby={held.describedBy}
            onClick={handleDone}
          >
            {doneLabel}
          </Button>
          </div>
        </div>
      </motion.div>
    </div>
  );

  return (
    <AnimatePresence>{open ? surfaces : null}</AnimatePresence>
  );
}

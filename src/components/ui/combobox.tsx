"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { ChevronDownIcon, Glyph } from "@/components/icons";
import { DIALOG_AUTOFOCUS_MARKER } from "@/components/patterns/dialog-focus";

// Searchable single-select: the trigger is a text field; focus/click opens a
// popover (rendered position:fixed AND portaled to <body> so it escapes both
// clipping parents and any transformed ancestor — e.g. a Radix Dialog, whose
// transform would otherwise re-base position:fixed and fling the list off-screen)
// where typing filters the options. Options may be flat or grouped. The selected
// row shows an Info-blue tint. Focus uses the focus tokens (CONTRIBUTING.md,
// "Icons and tokens").
//
// ARIA: this is the editable-combobox-with-listbox-popup pattern (APG). The
// input itself carries role="combobox" — NOT a wrapper div, which is the
// deprecated ARIA 1.0 spelling — and names the highlighted row with
// aria-activedescendant. DOM focus never leaves the input, so the popup's rows
// are plain role="option" divs, never buttons: `role="listbox"` may only own
// options (and groups of them), and a listbox full of buttons is an axe
// `aria-required-children` violation.

export interface ComboboxOption {
  value: string;
  label: React.ReactNode;
  /** Secondary right-aligned text (specs, hint). */
  description?: React.ReactNode;
  /**
   * Plain text the filter matches instead of `String(description)`, for a
   * caller whose `description` is a React element (e.g. one wrapping a
   * `Badge`) — `String()` on an element yields the constant
   * `"[object Object]"` for every option alike, which silently breaks
   * filtering on whatever text that element carries. Optional; omitted, the
   * filter falls back to `String(description)`.
   */
  searchText?: string;
  disabled?: boolean;
}

export interface ComboboxOptionGroup {
  label: string;
  options: ComboboxOption[];
}

export interface ComboboxProps {
  value?: string;
  onChange?: (value: string) => void;
  options?: (ComboboxOption | ComboboxOptionGroup)[];
  placeholder?: string;
  displayValue?: React.ReactNode;
  disabled?: boolean;
  required?: boolean;
  label?: string;
  id?: string;
  emptyText?: string;
  style?: React.CSSProperties;
  /** Open the panel when the field takes focus. */
  openOnFocus?: boolean;
  /**
   * Show a clear affordance once a value is set, returning the field to no
   * selection. An OPTIONAL picker must have a way back — typing filters the
   * list, it does not clear the value. "None" is not a row: the rows are what
   * the API returned. Defaults to false.
   */
  clearable?: boolean;
  /**
   * Accessible name for a picker that draws no `label` of its own and has no
   * external `<label htmlFor>` pointing at its `id`. A role="combobox" with no
   * name is an axe `aria-input-field-name` violation, so a caller that renders
   * its own visual label outside this component must pass one of these.
   */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /**
   * Validation wiring, forwarded to the input. `FormField` clones these onto
   * its direct child, but a child that destructures a fixed prop list drops
   * them, and a marked picker then announces nothing. Accepting them here
   * completes the chain: FormField → ChoiceList → Combobox → input.
   */
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
}

function isGroup(o: ComboboxOption | ComboboxOptionGroup): o is ComboboxOptionGroup {
  return Array.isArray((o as ComboboxOptionGroup).options);
}

/** One shared empty list, so an omitted `options` prop is the SAME array every
 *  render and the hooks that depend on it do not re-run for nothing. */
const NO_OPTIONS: never[] = [];

export function Combobox({
  value,
  onChange,
  options = NO_OPTIONS,
  placeholder = "Search…",
  displayValue,
  disabled = false,
  required = false,
  label,
  id,
  emptyText = "No matches",
  style,
  openOnFocus = true,
  clearable = false,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: ComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  // The keyboard-highlighted row, held BY VALUE rather than by index: the set
  // of rows changes under it as the query filters, and an index would go on
  // pointing at whatever slid into that slot — or off the end of the list,
  // leaving aria-activedescendant naming an id that is no longer in the DOM.
  const [activeValue, setActiveValue] = React.useState<string | null>(null);
  const [coords, setCoords] = React.useState<{ left: number; top: number; width: number } | null>(
    null,
  );
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  // A fixed fallback id would put the SAME id on every unlabelled combobox on a page —
  // duplicate ids, and a `<label htmlFor>` that could land on the wrong field.
  // useId is per instance; the colons it contains are legal in an id attribute
  // but not in a CSS selector, so they are stripped and nothing here selects by id.
  const autoId = React.useId().replace(/:/g, "");
  const fieldId = id || "cf-combobox-" + autoId;
  const labelId = fieldId + "-label";
  const listboxId = fieldId + "-listbox";
  const optionId = (i: number) => fieldId + "-opt-" + i;

  const groups: ComboboxOptionGroup[] = React.useMemo(
    () =>
      options.length && isGroup(options[0])
        ? (options as ComboboxOptionGroup[])
        : [{ label: "", options: options as ComboboxOption[] }],
    [options],
  );
  const flat = React.useMemo(() => groups.flatMap((g) => g.options ?? []), [groups]);
  const selected = flat.find((o) => o.value === value);
  const shownClosed = String(displayValue ?? selected?.label ?? "");

  const measure = () => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const next = { left: r.left, top: r.bottom + 6, width: r.width };
    // Same numbers → same object, so the follow loop below can run every frame
    // without re-rendering anything. React bails out on an identical reference.
    setCoords((prev) =>
      prev && prev.left === next.left && prev.top === next.top && prev.width === next.width
        ? prev
        : next,
    );
  };
  // A commit must survive a re-render between mousedown and mouseup, and must not
  // be undone by the focus the panel never gave away: the option commits on
  // mousedown (one event, no click to lose), and openPanel ignores the focus that
  // immediately follows a commit — otherwise the input, still focused, re-opens
  // the panel it just closed and the selection reads as "cleared query, open list".
  const committedAt = React.useRef(0);

  const forceOpen = () => {
    if (disabled) return;
    measure();
    setQuery("");
    setActiveValue(null);
    setOpen(true);
  };
  const openPanel = () => {
    // The debounce belongs to the POINTER/focus path only. A keyboard ArrowDown
    // is a deliberate re-open, so it calls forceOpen and is never swallowed by
    // the cooldown that follows a commit.
    if (Date.now() - committedAt.current < 300) return;
    forceOpen();
  };
  // Setters only, so the dismiss effect below can call it without listing it.
  const closePanel = () => {
    setOpen(false);
    setQuery("");
    setActiveValue(null);
  };
  // The one place a value is committed. The timestamp gates the debounce in
  // `openPanel` above and is written here, atomically with onChange+closePanel,
  // so every commit path — an option (mousedown, keyboard Enter) and the clear
  // control, which commits the empty value — carries it.
  const commitValue = (v: string) => {
    committedAt.current = Date.now();
    onChange?.(v);
    closePanel();
  };
  const commit = (o: ComboboxOption) => {
    if (!o.disabled) commitValue(o.value);
  };
  const clear = () => commitValue("");
  const showClear = clearable && !disabled && !open && value != null && value !== "";

  React.useEffect(() => {
    if (!open) return;
    // The listbox is portaled to <body>, so it is OUTSIDE `wrapRef` in the DOM —
    // a plain `wrapRef.contains(target)` check would misread every in-list click
    // as "outside" and close the panel. Check `listRef` too, exactly like
    // `onScroll` below already does for the list's own internal scroll.
    //
    // This must stay a CONTAINMENT check, not a native `stopPropagation()` on the
    // list: React delegates its synthetic events from the listbox's portal root
    // (document.body), which sits ABOVE this list node in the bubble chain —
    // stopping the native event at the list would silence React's own
    // onMouseDown on every option before it ever reaches that delegate, and the
    // mousedown commit below would never fire in a real browser (jsdom's RTL
    // container coincides with the portal root, so this drift was invisible
    // there — verified against a real Radix Dialog, not jsdom, in
    // e2e/database-configurations-detail.spec.ts).
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrapRef.current?.contains(t) || listRef.current?.contains(t)) return;
      closePanel();
    };
    // The popover is position:fixed at coords measured on open, so a PAGE scroll
    // would leave it drifting away from the input → close it. But this listener
    // is capture-phase on window, so it also fires for the listbox's OWN internal
    // scroll (overflowY:auto) — ignore those so the list stays open while scrolled.
    const onScroll = (e: Event) => {
      const t = e.target as Node | null;
      if (t && listRef.current?.contains(t)) return;
      closePanel();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePanel();
    };

    // The input's on-screen box is not fixed for the life of the panel. A dialog
    // ANIMATES open (src/components/ui/dialog.tsx) — it grows from nothing — so
    // a panel opened during that animation measures a trigger scaled to a few
    // pixels; and a centred dialog re-centres, moving the trigger, whenever its
    // content changes height. Measured once, the popover would stay at stale
    // coordinates for as long as it stayed open. So it follows the trigger for
    // the panel's whole life. One rect read per frame while a dropdown is open
    // is nothing, and `measure` only re-renders when a number moved.
    let following = requestAnimationFrame(function follow() {
      measure();
      following = requestAnimationFrame(follow);
    });

    document.addEventListener("mousedown", onDoc);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(following);
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /**
   * SCROLLING THE PANEL WHILE A MODAL DIALOG IS OPEN.
   *
   * Radix's Dialog locks page scroll through `react-remove-scroll`, and its
   * only exemption is the dialog's own CONTENT node
   * (`<RemoveScroll ... shards={[context.contentRef]}>` in
   * @radix-ui/react-dialog). This panel is portaled to <body>, OUTSIDE that
   * subtree, so the lock's document-level non-passive `wheel` listener traces
   * the event to neither the lock nor a shard and calls `preventDefault()` on
   * it. The browser then never scrolls the list: a long catalogue (the
   * Set-parameter picker on a database configuration group) shows only its
   * first ~320px and the wheel does nothing at all. Keyboard navigation still
   * reaches the rest; a mouse cannot.
   *
   * So the panel scrolls itself. The lock's `preventDefault()` cannot undo a
   * `scrollTop` already written, and this runs first (the node is below
   * `document` in the bubble chain). Only a wheel this panel actually
   * CONSUMES is prevented — at either end of the list, and when there is
   * nothing to scroll, the event passes through and a page scroll closes the
   * panel as usual.
   */
  React.useEffect(() => {
    const el = listRef.current;
    if (!open || !el) return;
    const onWheel = (e: WheelEvent) => {
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return;
      const next = Math.min(max, Math.max(0, el.scrollTop + e.deltaY));
      if (next === el.scrollTop) return;
      el.scrollTop = next;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // `coords` re-attaches the listener onto the node the portal mounts once
    // it exists (the panel renders only with coords), and again if the panel
    // is remounted at new ones. It is reference-stable while nothing moves —
    // see `measure`.
  }, [open, coords]);

  const q = query.trim().toLowerCase();
  const has = (s: unknown) => String(s).toLowerCase().includes(q);
  const match = (o: ComboboxOption) =>
    !q ||
    has(o.label) ||
    has(o.value) ||
    (o.searchText != null ? has(o.searchText) : o.description != null && has(o.description));

  // The rows that are actually on screen, in render order. Option ids, keyboard
  // navigation and aria-activedescendant are all indexes into THIS list, so they
  // can never name a row the filter has removed. A closed panel shows no rows,
  // so nothing is filtered or built until it opens.
  const visibleGroups = open
    ? groups
        .map((g) => ({ label: g.label, options: (g.options ?? []).filter(match) }))
        .filter((g) => g.options.length > 0)
    : [];
  const visible = visibleGroups.flatMap((g) => g.options);

  // Derived, never stored: an index computed from state that the query may have
  // invalidated would point at a removed node the moment someone typed.
  const activeIndex = (() => {
    if (!open) return -1;
    if (activeValue != null) {
      const i = visible.findIndex((o) => o.value === activeValue && !o.disabled);
      if (i >= 0) return i;
    }
    // Typing highlights the first match, so Enter commits what the operator is
    // looking at. Nothing else does: a panel that merely opened on focus — which
    // is what every dialog does to its first field — must leave Enter to the
    // form it sits in, so nothing is active until the operator acts in the picker.
    if (q) return visible.findIndex((o) => !o.disabled);
    return -1;
  })();

  React.useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>('[data-cf-active="true"]');
    // jsdom implements no scrollIntoView; the component must not throw there.
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const moveActive = (dir: 1 | -1 | "first" | "last") => {
    const enabled = visible.filter((o) => !o.disabled);
    if (!enabled.length) return;
    const last = enabled.length - 1;
    // -1 when nothing is active; `activeIndex` only ever names an enabled row.
    const cur = activeIndex < 0 ? -1 : enabled.indexOf(visible[activeIndex]);
    let next: number;
    if (dir === "first") next = 0;
    else if (dir === "last") next = last;
    else if (cur < 0) next = dir === 1 ? 0 : last;
    else next = Math.min(Math.max(cur + dir, 0), last);
    setActiveValue(enabled[next].value);
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === "Escape") {
      closePanel();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        forceOpen();
        return;
      }
      moveActive(e.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (open && (e.key === "Home" || e.key === "End")) {
      e.preventDefault();
      moveActive(e.key === "Home" ? "first" : "last");
      return;
    }
    if (e.key === "Enter") {
      if (open && activeIndex >= 0) {
        // Only swallow the Enter that picks a row. With nothing highlighted it
        // stays the enclosing form's Enter.
        e.preventDefault();
        commit(visible[activeIndex]);
      }
      return;
    }
    if (e.key === "Tab" && open) closePanel();
  };

  // Row ids are positions in `visible`, looked up rather than counted, so they
  // cannot drift from the order keyboard navigation walks.
  const rowIndexOf = new Map(visible.map((o, i) => [o, i]));
  const renderOption = (o: ComboboxOption) => {
    const i = rowIndexOf.get(o)!;
    const sel = o.value === value;
    const active = i === activeIndex;
    return (
      <div
        key={o.value}
        id={optionId(i)}
        role="option"
        aria-selected={sel}
        aria-disabled={o.disabled || undefined}
        data-cf-active={active || undefined}
        onMouseDown={
          o.disabled
            ? undefined
            : (e) => { e.preventDefault(); commit(o); }
        }
        onClick={(e) => { if (e.detail === 0) commit(o); }}
        // The row's background — selected tint, hover and keyboard-active
        // wash — is in field-hover.css, read off the ARIA state above, so
        // hovering is CSS and never re-renders the list.
        className="cf-combobox-option"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          width: "100%",
          textAlign: "left",
          padding: "8px 12px",
          border: "none",
          borderRadius: "var(--radius-sm)",
          cursor: o.disabled ? "not-allowed" : "pointer",
          fontFamily: "var(--font-body)",
        }}
      >
        <span
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            minWidth: 0,
          }}
        >
          <span
            style={{
              fontWeight: sel ? 500 : 400,
              fontSize: 14,
              color: o.disabled ? "var(--color-disabled)" : "var(--text-heading)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {o.label}
          </span>
          {o.description != null ? (
            <span
              style={{
                fontSize: 13,
                color: o.disabled ? "var(--color-disabled)" : "var(--text-muted)",
                flexShrink: 0,
              }}
            >
              {o.description}
            </span>
          ) : null}
        </span>
      </div>
    );
  };

  // A listbox owns options and GROUPS of options — a bare heading div among
  // them is an unallowed child. The heading is drawn for the eye and hidden
  // from the a11y tree; the group carries the same text as its own name.
  const rows = visibleGroups.flatMap((g, gi) =>
    !g.label ? (
      g.options.map(renderOption)
    ) : (
      <div key={"g" + gi} role="group" aria-label={g.label}>
        <div
          aria-hidden="true"
          style={{
            padding: "8px 12px 4px",
            fontFamily: "var(--font-heading)",
            fontWeight: 600,
            fontSize: 11,
            letterSpacing: "var(--ls-wide)",
            textTransform: "uppercase",
            color: "var(--text-muted)",
          }}
        >
          {g.label}
        </div>
        {g.options.map(renderOption)}
      </div>
    ),
  );

  // The name the popup answers to. A role="listbox" with no accessible name is
  // an axe `aria-input-field-name` violation on its own, so it always gets one:
  // the caller's, this component's own label, or a last-resort generic.
  const listNameProps: { "aria-label"?: string; "aria-labelledby"?: string } = ariaLabelledBy
    ? { "aria-labelledby": ariaLabelledBy }
    : ariaLabel
      ? { "aria-label": ariaLabel }
      : label
        ? { "aria-labelledby": labelId }
        : { "aria-label": "Options" };

  return (
    <div ref={wrapRef} style={{ position: "relative", ...style }}>
      {label ? (
        <label
          id={labelId}
          htmlFor={fieldId}
          style={{
            display: "block",
            fontFamily: "var(--font-body)",
            fontWeight: "var(--fw-medium)" as React.CSSProperties["fontWeight"],
            fontSize: "var(--fs-sm)",
            color: "var(--text-heading)",
            marginBottom: 8,
          }}
        >
          {label}
          {/* The marker is an ELEMENT offset from the label, not a character in
              it, so " *" is never part of the label's copy (`Flavor*`, not
              `Flavor *`). Matches FormDialog's own `.required` treatment: 3px
              offset, danger colour, hidden from the a11y tree because
              `aria-required` on the control already announces it. */}
          {required ? (
            <span aria-hidden="true" style={{ color: "var(--color-danger)", marginLeft: 3 }}>
              *
            </span>
          ) : null}
        </label>
      ) : null}
      <div className="cf-field-shell" style={{ position: "relative" }}>
        <input
          id={fieldId}
          ref={inputRef}
          type="text"
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          // Only while the popup exists: aria-controls naming an absent id is
          // itself an axe `aria-valid-attr-value` violation.
          aria-controls={open && coords ? listboxId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
          aria-required={required || undefined}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          disabled={disabled}
          value={open ? query : shownClosed}
          placeholder={placeholder}
          onFocus={
            openOnFocus
              ? (e) => {
                  // A dialog moving focus on its OWN initiative — DialogShell's
                  // opening auto-focus, or ParamDialog sending focus to the
                  // field a rejected submit belongs to — marks the dispatch
                  // (`focusAsDialog`, patterns/dialog-focus.ts). That is the
                  // dialog claiming focus, not the operator asking for the
                  // list, so it is skipped here — otherwise the list would paint
                  // over the dialog's confirm gate and both footer buttons on
                  // every open. Any other focus — a real Tab, a click,
                  // refocusing after the panel closes — carries no marker and
                  // opens the list.
                  if (e.target.dataset[DIALOG_AUTOFOCUS_MARKER] !== undefined) return;
                  openPanel();
                }
              : undefined
          }
          onClick={() => { if (!open) openPanel(); }}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveValue(null);
            if (!open) {
              measure();
              setOpen(true);
            }
          }}
          onKeyDown={onInputKeyDown}
          // Border colour and the open ring are NOT inline: an inline
          // declaration outranks every stylesheet rule, so the shared field
          // hover could never reach them. `aria-expanded` above already states
          // "open" in the DOM, so the stylesheet reads the open border off that
          // rather than needing a second flag. Everything the hover does not
          // touch stays inline.
          className="cf-field cf-field-expandable"
          style={{
            width: "100%",
            boxSizing: "border-box",
            padding: showClear ? "11px 66px 11px 14px" : "11px 38px 11px 14px",
            fontFamily: "var(--font-body)",
            fontSize: "var(--fs-control)",
            color: "var(--text-heading)",
            background: disabled ? "var(--color-surface-muted)" : "var(--color-surface)",
            borderWidth: 1,
            borderStyle: "solid",
            borderRadius: "var(--radius-md)",
            outline: "none",
            cursor: disabled ? "not-allowed" : "text",
          }}
        />
        {showClear ? (
          <button
            type="button"
            aria-label="Clear selection"
            title="Clear selection"
            onClick={clear}
            className="cf-field-affordance cf-combobox-clear"
            style={{
              position: "absolute",
              right: 34,
              top: "50%",
              transform: "translateY(-50%)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 22,
              height: 22,
              padding: 0,
              border: "none",
              borderRadius: "var(--radius-sm)",
              cursor: "pointer",
            }}
          >
            <Glyph name="close" size={14} strokeWidth={1.9} />
          </button>
        ) : null}
        <span
          onClick={() => {
            if (disabled) return;
            if (open) closePanel();
            else openPanel();
          }}
          style={{
            position: "absolute",
            right: 12,
            top: "50%",
            transform: "translateY(-50%)" + (open ? " rotate(180deg)" : ""),
            display: "inline-flex",
            color: "var(--text-muted)",
            cursor: disabled ? "not-allowed" : "pointer",
          }}
        >
          <ChevronDownIcon size={16} strokeWidth={1.7} />
        </span>
      </div>
      {open && coords
        ? createPortal(
            <div
              ref={listRef}
              style={{
                position: "fixed",
                top: coords.top,
                left: coords.left,
                width: coords.width,
                zIndex: 1000,
                // A modal Radix Dialog sets `pointer-events: none` on everything
                // outside its content; this portal lives in <body>, outside it —
                // re-enable interaction explicitly or every option click falls through.
                pointerEvents: "auto",
                background: "var(--color-surface)",
                border: "1px solid var(--border-default)",
                borderRadius: "var(--radius-md)",
                boxShadow: "var(--shadow-lg)",
                padding: 4,
                maxHeight: 320,
                overflowY: "auto",
              }}
            >
              <div id={listboxId} role="listbox" {...listNameProps}>
                {rows}
              </div>
              {/* The "nothing matched" line sits OUTSIDE the listbox: it is not a
                  row anyone can choose, and a listbox may not own a bare text
                  div. An empty listbox is legal. */}
              {rows.length === 0 ? (
                <div
                  style={{
                    padding: "14px 12px",
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--fs-cell)",
                    color: "var(--text-muted)",
                  }}
                >
                  {emptyText + (q ? ' “' + query + "”" : "")}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

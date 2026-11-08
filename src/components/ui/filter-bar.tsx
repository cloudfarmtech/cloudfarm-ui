"use client";

import * as React from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import type { SectionState as SectionReadState } from "@/lib/async-state";

// FilterBar — universal faceted filter input. Committed filters render as
// removable `label: value` chips; the trailing input opens a two-step popover
// (pick a field, then a value — enum fields list their values, `freeText` fields
// commit whatever you type with Enter). Tokens on one field are OR'd, different
// fields AND'd (the consumer applies the semantics). Styled with the design
// tokens; focus uses the focus tokens (--border-focus / --color-focus-ring).

export interface FilterFieldOption {
  value: string;
  label: React.ReactNode;
}

export interface FilterField {
  key: string;
  label: string;
  options?: FilterFieldOption[];
  freeText?: boolean;
  /**
   * The facet's own state — for a facet whose options are answered by ANOTHER
   * SERVICE rather than by the rows already on the page.
   *
   * `loading` renders the value list as a skeleton while the field itself stays
   * selectable; `error` renders whatever fallback `options` the page has, under
   * `note`, with `onRetry`. Never danger ink: the filter still works and the
   * fallback is a real answer, just not a complete one. The bar's OTHER facets
   * are unaffected either way — a degraded facet never disables the bar.
   */
  state?: SectionReadState;
  /**
   * `state="error"` — one muted sentence saying what the fallback list is and
   * that it may be incomplete. Shown under the value list, and again under the
   * whole bar while a committed token belongs to this facet.
   */
  note?: React.ReactNode;
  /** Replaces the field row's right-hand hint while `state` is not ready. */
  stateHint?: React.ReactNode;
  /** `state="error"` — re-ask the service. */
  onRetry?: () => void;
}

export interface FilterToken {
  field: string;
  value: string;
  fieldLabel: string;
  valueLabel?: React.ReactNode;
}

export interface FilterBarProps {
  fields: FilterField[];
  value?: FilterToken[];
  onChange?: (tokens: FilterToken[]) => void;
  placeholder?: string;
  emptyText?: string;
  compact?: boolean;
  style?: React.CSSProperties;
}

interface PanelRow {
  kind: "field" | "value";
  key?: string;
  value?: string;
  label: React.ReactNode;
  hint?: string;
  free?: boolean;
}

export function FilterBar({
  fields = [],
  value = [],
  onChange,
  placeholder = "Filter…",
  emptyText = "No matches",
  compact = false,
  style = {},
}: FilterBarProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [draft, setDraft] = React.useState<string | null>(null);
  const [coords, setCoords] = React.useState<{
    left: number;
    top: number;
    width: number;
  } | null>(null);
  const [active, setActive] = React.useState(0);
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const baseId = React.useId();
  const listboxId = baseId + "-listbox";
  const optionId = (i: number) => baseId + "-opt-" + i;

  const tokens = value || [];
  const fieldOf = (k: string | null) =>
    (k && fields.find((f) => f.key === k)) || null;
  const draftField = fieldOf(draft);

  const commit = (next: FilterToken[]) => onChange?.(next);
  const reset = () => {
    setQuery("");
    setDraft(null);
    setActive(0);
  };
  const addToken = (t: FilterToken) => {
    if (
      tokens.some(
        (x) => x.field === t.field && String(x.value) === String(t.value),
      )
    ) {
      reset();
      return;
    }
    commit(tokens.concat([t]));
    reset();
  };
  const removeAt = (i: number) =>
    commit(tokens.filter((_, idx) => idx !== i));

  const measure = () => {
    const el = wrapRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setCoords({ left: r.left, top: r.bottom + 6, width: r.width });
    }
  };
  const openPanel = () => {
    measure();
    setOpen(true);
  };
  const closePanel = () => {
    setOpen(false);
    reset();
  };

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (
        wrapRef.current &&
        !wrapRef.current.contains(target) &&
        !target.closest?.("[data-cf-filter-panel]")
      )
        closePanel();
    };
    const onScroll = () => measure();
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const q = query.trim().toLowerCase();

  let rows: PanelRow[] = [];
  if (!draftField) {
    rows = fields
      .filter((f) => !q || String(f.label).toLowerCase().indexOf(q) !== -1)
      .map((f) => ({
        kind: "field",
        key: f.key,
        label: f.label,
        hint:
          f.state && f.state !== "ready"
            ? // The field stays pickable; the hint is what warns that the list
              // behind it is not the whole answer.
              (typeof f.stateHint === "string" ? f.stateHint : "partial list")
            : f.freeText
              ? "contains"
              : // A bare count, not "3 values". The column already says what the
                // field is; the hint's only job is how many choices sit behind
                // it, and a noun would need a plural that is wrong at one.
                String((f.options || []).length),
      }));
  } else if (draftField.freeText) {
    rows = q
      ? [{ kind: "value", value: query.trim(), label: query.trim(), free: true }]
      : [];
  } else if (draftField.state === "loading") {
    // No rows: the value list is a skeleton until the service answers. The
    // field is already chosen, so the bar stays usable and every other facet
    // is unaffected.
    rows = [];
  } else {
    rows = (draftField.options || [])
      .filter(
        (o) =>
          !q ||
          String(o.label).toLowerCase().indexOf(q) !== -1 ||
          String(o.value).toLowerCase().indexOf(q) !== -1,
      )
      .filter(
        (o) =>
          !tokens.some(
            (t) =>
              t.field === draftField.key && String(t.value) === String(o.value),
          ),
      )
      .map((o) => ({ kind: "value", value: o.value, label: o.label }));
  }
  const clampActive = Math.min(active, Math.max(0, rows.length - 1));

  // One note per degraded facet that a committed token actually belongs to —
  // not one per token, or a facet filtered on twice would say it twice.
  const degradedNotes = fields
    .filter((f) => f.state === "error" && f.note && tokens.some((t) => t.field === f.key))
    .map((f) => ({ key: f.key, note: f.note }));

  const choose = (row: PanelRow) => {
    if (!row) return;
    if (row.kind === "field") {
      setDraft(row.key ?? null);
      setQuery("");
      setActive(0);
      inputRef.current?.focus();
      return;
    }
    if (!draftField) return;
    addToken({
      field: draftField.key,
      value: String(row.value),
      fieldLabel: draftField.label,
      valueLabel: row.label,
    });
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (rows.length) choose(rows[clampActive]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (draftField) reset();
      else closePanel();
    } else if (e.key === "Backspace" && query === "") {
      if (draftField) setDraft(null);
      else if (tokens.length) removeAt(tokens.length - 1);
    }
  };

  const stroke = "var(--text-muted)";

  return (
    <div
      ref={wrapRef}
      onClick={() => {
        inputRef.current?.focus();
        if (!open) openPanel();
      }}
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        minHeight: compact ? 34 : 40,
        padding: compact ? "3px 9px" : "5px 10px",
        cursor: "text",
        background: "var(--color-surface)",
        border:
          "1px solid " + (open ? "var(--border-focus)" : "var(--border-subtle)"),
        borderRadius: "var(--radius-md)",
        boxShadow: open ? "var(--shadow-focus-ring)" : "none",
        transition:
          "border-color var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard)",
        ...style,
      }}
    >
      <span
        style={{
          display: "inline-flex",
          flexShrink: 0,
          color: stroke,
          marginLeft: 2,
        }}
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3.75 6h16.5M6.75 12h10.5m-7.5 6h4.5" />
        </svg>
      </span>

      {tokens.map((t, i) => (
        <Tag
          key={t.field + ":" + t.value + ":" + i}
          onClick={(e) => e.stopPropagation()}
          onRemove={() => removeAt(i)}
          removeLabel={"Remove " + t.fieldLabel + " filter"}
          style={{ whiteSpace: "nowrap" }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                color: "var(--text-muted)",
                fontWeight: "var(--fw-medium)" as React.CSSProperties["fontWeight"],
              }}
            >
              {t.fieldLabel}:
            </span>
            <span
              style={{
                fontWeight:
                  "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
              }}
            >
              {t.valueLabel != null ? t.valueLabel : t.value}
            </span>
          </span>
        </Tag>
      ))}

      {draftField ? (
        <span
          onClick={(e) => e.stopPropagation()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontFamily: "var(--font-body)",
            fontSize: "0.8125rem",
            color: "var(--text-muted)",
          }}
        >
          <span
            style={{
              fontWeight:
                "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
              color: "var(--text-heading)",
            }}
          >
            {draftField.label}:
          </span>
        </span>
      ) : null}

      <input
        ref={inputRef}
        type="text"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open && rows.length > 0 ? listboxId : undefined}
        aria-activedescendant={
          open && rows.length > 0 ? optionId(clampActive) : undefined
        }
        aria-label={draftField ? "Filter value" : "Filter field"}
        value={query}
        placeholder={tokens.length || draftField ? "" : placeholder}
        onFocus={openPanel}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          if (!open) openPanel();
        }}
        onKeyDown={onKeyDown}
        style={{
          flex: "1 1 80px",
          minWidth: 80,
          border: "none",
          outline: "none",
          background: "transparent",
          fontFamily: "var(--font-body)",
          fontSize: "var(--fs-sm)",
          color: "var(--text-heading)",
          padding: "4px 2px",
        }}
      />

      {tokens.length > 0 ? (
        <button
          type="button"
          aria-label="Clear all filters"
          onClick={(e) => {
            e.stopPropagation();
            commit([]);
            reset();
          }}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 22,
            height: 22,
            marginRight: 2,
            padding: 0,
            border: "none",
            borderRadius: "var(--radius-full)",
            background: "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      ) : null}

      {open && coords ? (
        <div
          data-cf-filter-panel="true"
          onMouseDown={(e) => e.preventDefault()}
          style={{
            position: "fixed",
            top: coords.top,
            left: coords.left,
            width: coords.width,
            zIndex: 1000,
            background: "var(--color-surface)",
            border: "1px solid var(--border-default)",
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-lg)",
            padding: 4,
            maxHeight: 320,
            overflowY: "auto",
          }}
        >
          <div
            style={{
              padding: "7px 12px 6px",
              fontFamily: "var(--font-heading)",
              fontWeight: 600,
              fontSize: 11,
              letterSpacing: "var(--ls-wide)",
              textTransform: "uppercase",
              color: "var(--text-muted)",
            }}
          >
            {draftField
              ? draftField.freeText
                ? "Type a value, then Enter"
                : "Value · " + draftField.label
              : "Filter by field"}
          </div>
          {draftField?.state === "loading" ? (
            <div
              style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}
              aria-busy="true"
            >
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-[13px] w-full rounded-[var(--radius-sm)]" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div
              style={{
                padding: "12px",
                fontFamily: "var(--font-body)",
                fontSize: "var(--fs-cell)",
                color: "var(--text-muted)",
              }}
            >
              {draftField && draftField.freeText
                ? "Start typing to filter " +
                  draftField.label.toLowerCase() +
                  "…"
                : emptyText + (q ? " “" + query + "”" : "")}
            </div>
          ) : (
            <div
              id={listboxId}
              role="listbox"
              aria-label={draftField ? "Filter value" : "Filter field"}
            >
            {rows.map((row, i) => {
              const isActive = i === clampActive;
              return (
                <button
                  key={row.kind + ":" + (row.key || row.value) + i}
                  type="button"
                  role="option"
                  id={optionId(i)}
                  aria-selected={isActive}
                  onMouseEnter={() => setActive(i)}
                  onClick={(e) => {
                    e.stopPropagation();
                    choose(row);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    width: "100%",
                    textAlign: "left",
                    padding: "8px 12px",
                    border: "none",
                    borderRadius: "var(--radius-sm)",
                    background: isActive ? "var(--color-info-tint)" : "transparent",
                    cursor: "pointer",
                    fontFamily: "var(--font-body)",
                  }}
                >
                  <span
                    style={{
                      flex: 1,
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontWeight:
                          "var(--fw-semibold)" as React.CSSProperties["fontWeight"],
                        fontSize: "var(--fs-cell)",
                        color: "var(--text-heading)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {row.free ? (
                        <span>
                          <span
                            style={{
                              color: "var(--text-muted)",
                              fontWeight:
                                "var(--fw-medium)" as React.CSSProperties["fontWeight"],
                            }}
                          >
                            contains{" "}
                          </span>
                          {"“" + String(row.label) + "”"}
                        </span>
                      ) : (
                        row.label
                      )}
                    </span>
                    {row.hint ? (
                      <span
                        style={{
                          fontSize: 12,
                          color: "var(--text-muted)",
                          flexShrink: 0,
                        }}
                      >
                        {row.hint}
                      </span>
                    ) : null}
                    {row.kind === "field" ? (
                      <span
                        style={{
                          marginLeft: "auto",
                          display: "inline-flex",
                          color: "var(--text-muted)",
                          flexShrink: 0,
                        }}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="m9 6 6 6-6 6" />
                        </svg>
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
            </div>
          )}
          {/* A degraded facet says so under its own list — MUTED, never danger:
              the filter still works, and the fallback list is a real answer,
              just not a complete one. */}
          {draftField?.state === "error" && draftField.note ? (
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "9px 12px 11px",
                borderTop: "1px solid var(--border-subtle)",
                fontFamily: "var(--font-body)",
                fontSize: "var(--fs-cell-meta)",
                lineHeight: 1.45,
                color: "var(--text-muted)",
              }}
            >
              <span style={{ flex: 1, minWidth: 0 }}>{draftField.note}</span>
              {draftField.onRetry ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    draftField.onRetry?.();
                  }}
                  style={{
                    flexShrink: 0,
                    background: "none",
                    border: "none",
                    padding: 0,
                    cursor: "pointer",
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--fs-cell-meta)",
                    color: "var(--text-link)",
                    textDecoration: "underline",
                  }}
                >
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {/* The same sentence repeats under the whole bar while a COMMITTED token
          belongs to a degraded facet: by then the panel is closed, and the
          result on screen is being filtered by a list that may be incomplete. */}
      {degradedNotes.map(({ key, note }) => (
        <div
          key={key}
          style={{
            marginTop: 6,
            fontFamily: "var(--font-body)",
            fontSize: "var(--fs-cell-meta)",
            lineHeight: 1.45,
            color: "var(--text-muted)",
          }}
        >
          {note}
        </div>
      ))}
    </div>
  );
}

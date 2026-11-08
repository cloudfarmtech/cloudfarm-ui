"use client";

/**
 * cross-link-dialogs.tsx — the list-side wiring for the two resources that have
 * NO detail route anywhere in the product but do have a real detail surface: a
 * flavor and a key pair. Both open the very dialog their own list opens
 * (`ViewFlavorDialog`, `ViewKeyPairDialog`), so a flavor looks the same whether
 * it is reached from `/flavors`, from an instance's detail page, or from the
 * Flavor column of a list.
 *
 * Why a hook per resource rather than a cell that fetches: a `cell:` renderer
 * runs once per ROW, so a per-name read there would be a hook in a loop. Each
 * hook here does ONE collection read for the whole screen — the same query key
 * the resource's own list screen uses, so the two share a cache entry — builds
 * the name→row index the cells look up, and owns the single dialog instance the
 * whole table opens. The shape mirrors `FlavorListView`: the state lives in the
 * view component and the config is rebuilt around it, so no column ever closes
 * over a stale row.
 *
 * A flavor or a key pair can be deleted while the instances built from it keep
 * running, so an unresolved name is ORDINARY: the cell renders plain text, never
 * an affordance that would open an empty dialog.
 */

import * as React from "react";
import { useRouter } from "next/navigation";

import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";
import { useFlavorList } from "@/hooks/use-flavors";
import { useKeypairDetail, useKeypairList } from "@/hooks/use-keypairs";

import { MonoCell } from "./cells";
import styles from "./cross-link-cells.module.css";
import { canLaunchFlavor } from "./_lib/flavor-format";
import { ViewFlavorDialog } from "./ViewFlavorDialog";
import { ViewKeyPairDialog } from "./ViewKeyPairDialog";
import type { FlavorRow } from "./flavor-config";
import type { KeypairRow } from "./keypair-config";

/* --------------------------------- flavor --------------------------------- */

export interface FlavorCellLink {
  /** The catalogue row for a flavor NAME, or null when it no longer exists. */
  flavorFor: (name?: string | null) => FlavorRow | null;
  /** Opens the shared View dialog on that row. */
  openFlavor: (row: FlavorRow) => void;
  /** Mount once per screen, beside the list's own dialogs. */
  flavorDialog: React.ReactNode;
}

/**
 * Resolve flavors BY NAME, not by id: Nova's embedded server flavor carries no
 * id at our microversion (see `useFlavorRowByName`), and a Trove instance's
 * flavor id is a Nova id whose NAME is what the row already shows. One
 * `GET /flavors/detail` per screen, shared with `/flavors` through the cache.
 */
export function useFlavorCellLink(): FlavorCellLink {
  const router = useRouter();
  const { rows, taxonomyAbsent } = useFlavorList();
  const [view, setView] = React.useState<FlavorRow | null>(null);

  const byName = React.useMemo(
    () => new Map(rows.map((r) => [r.name, r] as const)),
    [rows],
  );

  const flavorFor = React.useCallback(
    (name?: string | null) => {
      const trimmed = name?.trim();
      return trimmed ? (byName.get(trimmed) ?? null) : null;
    },
    [byName],
  );

  const flavorDialog = (
    <ViewFlavorDialog
      open={view != null}
      onClose={() => setView(null)}
      flavor={view}
      taxonomyAbsent={taxonomyAbsent}
      // The same Launch deep-link the Flavors list and the instance detail page
      // use — a disabled flavor never launches.
      onLaunch={(f) => {
        if (!canLaunchFlavor(f)) return;
        router.push(`/servers/new?flavor=${encodeURIComponent(f.id)}`);
      }}
    />
  );

  return { flavorFor, openFlavor: setView, flavorDialog };
}

/**
 * A mono VALUE in a list cell whose detail surface is a dialog. A table column
 * stays MONO even when it is clickable — the Sans value-tier link belongs to a
 * detail page's value slot, not to a cell — and it clips with the same reveal
 * every other cell uses.
 */
function MonoDialogLink({ label, onClick }: { label: string; onClick: () => void }) {
  const [ref, clipped] = useClipped<HTMLButtonElement>(label);
  return (
    <ClipTooltip text={label} clipped={clipped}>
      <button
        ref={ref}
        type="button"
        className={`cf-resource-link ${styles.monoLinkButton}`}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        {label}
      </button>
    </ClipTooltip>
  );
}

/** The Flavor cell: the flavor's own name, operable while the catalogue holds
 *  it and plain text once it does not — one column, one size, one face. */
export function FlavorCell({ name, onView }: { name: string; onView?: () => void }) {
  if (!onView) return <MonoCell value={name} />;
  return <MonoDialogLink label={name} onClick={onView} />;
}

/* -------------------------------- key pair -------------------------------- */

export interface KeyPairCellLink {
  /** True when the project still holds a key pair by that name. */
  hasKeyPair: (name?: string | null) => boolean;
  openKeyPair: (name: string) => void;
  keyPairDialog: React.ReactNode;
}

/**
 * Existence comes from the LIST read (`GET /os-keypairs`, one call for the
 * screen, shared with `/key-pairs`); the dialog's contents come from the
 * per-name `GET /os-keypairs/{name}` the moment one is opened, because only that
 * read carries `created_at` (see `useKeypairDetail`). Until it settles the
 * dialog renders the list row, whose Created row honestly shows the em-dash
 * rather than a fabricated date.
 */
export function useKeyPairCellLink(): KeyPairCellLink {
  const { rows } = useKeypairList();
  const [open, setOpen] = React.useState<string | null>(null);

  const names = React.useMemo(() => new Set(rows.map((r) => r.name)), [rows]);
  const detail = useKeypairDetail(open);
  const listRow = React.useMemo<KeypairRow | null>(
    () => (open ? (rows.find((r) => r.name === open) ?? null) : null),
    [rows, open],
  );
  const row = detail.row ?? listRow;

  const hasKeyPair = React.useCallback(
    (name?: string | null) => {
      const trimmed = name?.trim();
      return !!trimmed && names.has(trimmed);
    },
    [names],
  );

  const keyPairDialog = (
    <ViewKeyPairDialog
      open={open != null && row != null}
      onClose={() => setOpen(null)}
      keypair={row}
    />
  );

  return { hasKeyPair, openKeyPair: setOpen, keyPairDialog };
}

/** The Key Pair cell — same tier and same rule as `FlavorCell`. */
export function KeyPairCell({ name, onView }: { name: string; onView?: () => void }) {
  if (!onView) return <MonoCell value={name} muted />;
  return <MonoDialogLink label={name} onClick={onView} />;
}

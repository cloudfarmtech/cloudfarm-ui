"use client";

/**
 * use-database-configuration-actions.ts — every write on
 * `/database-configurations/[id]`, as a TRACKED sonner operation.
 *
 * Transport: DIRECT to Trove via the proxy + X-Auth-Token (`troveBase()`).
 * API facts: see `replaceConfiguration`, `TroveConfigurationValues` and
 * `getConfiguration` in src/lib/openstack/trove.ts.
 *
 * ── Which verb, and why ──────────────────────────────────────────────────────
 *
 * `PUT` is a FULL REPLACE (`update()` calls `remove_all_items()` then re-saves
 * from the body; a body without `values` yields `[]`). `PATCH` merges. That one
 * fact decides every call below:
 *
 *   set / change a parameter → PATCH. Touches only the named key, so no
 *     unfetched and no masked value is ever at risk. This is the common path.
 *   remove a parameter      → PUT with the remaining map. PATCH cannot delete a
 *     key, so there is no safer option.
 *   rename / edit description → PUT re-sending the COMPLETE current values map.
 *     Omitting it would wipe every parameter in the group.
 *
 * ── The masking hazard ───────────────────────────────────────────────────────
 *
 * `GET /configurations/{id}` masks values through `strutils.mask_dict_password`.
 * A masked value is NOT the stored value, so any PUT built from a read that
 * contains one would persist the mask literal and destroy the real setting.
 * There is no read that returns it unmasked.
 *
 * So the two PUT paths are GATED on `hasMaskedValue`, not merely warned about:
 * `canReplace` is false whenever the group holds a masked value, and the screen
 * disables rename and parameter-removal with `replaceBlockedReason`. PATCH is
 * unaffected and stays available, which is why setting a parameter still works
 * on such a group. Silently writing the mask back would be the one failure mode
 * here that loses data with no error to surface.
 *
 * ── Settle model ─────────────────────────────────────────────────────────────
 *
 * Every write is accept-and-return. `PUT` returns 202 with an EMPTY body,
 * `PATCH` returns 200 with an empty body, and `DELETE` is a soft delete with no
 * `DELETING` state to poll — so no response body is ever parsed here, only
 * refetched. Nothing in any response confirms completion, so operations end at
 * acceptance and the invalidation carries the refresh.
 *
 * The re-apply is NOT fast and NOT atomic. `_refresh_on_all_instances` is a
 * synchronous guest RPC with a 180s agent timeout PER attached instance, so a
 * write against several attached databases can block for minutes; and the group
 * is committed BEFORE the re-apply runs, so a failure leaves the group already
 * changed. That is why nothing here is optimistic and why every failure path
 * refetches rather than assuming a rollback.
 */

import { useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import type { QueryKey } from "@tanstack/react-query";

import * as trove from "@/lib/openstack/trove";
import { useTrackedMutation, opTitle, stateReportTitle, VERBS } from "@/lib/notifications";
import { parseOpenStackError } from "@/lib/openstack/errors";
import {
  coerceParameterValue,
  floatParameterNames,
  integerParameterNames,
} from "@/app/[type]/new/_lib/database-configuration-validate";
import type { DatabaseConfigurationDetailView } from "@/app/[type]/[id]/_components/database-configuration-detail-view";
import { qk } from "@/lib/query-keys";

const TYPE = "database-configurations";

function invalidateKeys(id: string): QueryKey[] {
  return [
    qk.databaseConfigurationDetail.all,
    [...qk.databaseConfigurationDetail.all, id],
    // The collection carries `name`, `description` and `updated`, all of which
    // a rename changes.
    qk.databases.configurationsAll,
  ];
}

/**
 * Rebuild the group's complete `values` map from the view, ready for a full
 * `PUT`. `omit` drops one parameter — the remove path.
 *
 * Values are coerced back to the catalogue's declared type rather than sent as
 * the strings the form holds, so an unchanged boolean round-trips as `true` and
 * not `"true"`. An integer is carried as its digits and emitted unquoted by the
 * transport — it must NOT pass through `Number()` here, or removing one
 * parameter would quietly rewrite an unrelated wide one.
 *
 * CALLERS MUST CHECK `hasMaskedValue` AND `hasUnsafeInteger` FIRST. This
 * function filters neither: dropping such entries would silently delete real
 * parameters, which is worse than the write it would be papering over.
 */
export function buildFullValues(
  view: DatabaseConfigurationDetailView,
  omit?: string,
): trove.TroveConfigurationValues {
  const values: trove.TroveConfigurationValues = {};
  for (const p of view.parameters) {
    if (omit != null && p.name === omit) continue;
    // The parameter NAME is re-sent verbatim, never re-cased. Trove validates
    // case-insensitively but stores and re-reads exactly what was sent, and a
    // stored key that no longer matches a rule makes
    // `does_configuration_need_restart` raise — which 404s every subsequent
    // write on the group once it is attached.
    values[p.name] = coerceParameterValue(p.value, p.type ? { name: p.name, type: p.type } : null);
  }
  return values;
}

export function hasMaskedValue(view: DatabaseConfigurationDetailView): boolean {
  return view.parameters.some((p) => p.masked);
}

/**
 * Does the group hold an integer this client cannot read back faithfully?
 *
 * The write path preserves every digit the USER types, but a value already
 * stored beyond 2^53 — set through the CLI, or by another client — is corrupted
 * on the way IN, by `JSON.parse`, before any code here sees it. The displayed
 * digits are then not the stored ones, and a full PUT built from them would
 * write the corruption back and silently change a parameter nobody edited.
 *
 * So the two PUT paths are gated exactly as they are for a masked value: refuse
 * and explain, rather than rewrite. PATCH is unaffected — it carries only the
 * key being changed — so setting and editing parameters still work.
 */
export function hasUnsafeInteger(view: DatabaseConfigurationDetailView): boolean {
  return view.parameters.some(
    (p) =>
      p.type === "integer" &&
      /^-?\d+$/.test(p.value) &&
      (BigInt(p.value) > BigInt(Number.MAX_SAFE_INTEGER) ||
        BigInt(p.value) < -BigInt(Number.MAX_SAFE_INTEGER)),
  );
}

export interface EditDetailsValues {
  name: string;
  description: string;
}

/**
 * Per-call hooks for the DIALOG, not for the toast — the operation toaster owns
 * the user-facing reporting either way.
 *
 * `onSuccess` exists so a dialog can close when the write is ACCEPTED rather
 * than when it is submitted. Closing on submit would discard the user's input on
 * every rejection: a 422 on a parameter value would drop both the typed value and
 * the parameter chosen from a long picker, and Trove's attached-group 400 would
 * drop a typed-out confirmation name.
 */
export interface WriteOptions {
  onSuccess?: () => void;
}

export interface SetParameterOptions extends WriteOptions {
  /** The group did not hold this parameter — report it as "set", not "edited". */
  isNew?: boolean;
}

/** True while each write is in flight — feeds the dialogs' `pending`, which is
 *  what keeps them open across the round trip. */
export interface DatabaseConfigurationPending {
  setParameter: boolean;
  removeParameter: boolean;
  editDetails: boolean;
  deleteGroup: boolean;
}

export interface UseDatabaseConfigurationActionsResult {
  /** PATCH — set or change one parameter. Always available. */
  setParameter: (
    name: string,
    value: string | number | boolean,
    opts?: SetParameterOptions,
  ) => void;
  /** PUT — remove one parameter. Gated on `canReplace`. */
  removeParameter: (name: string, opts?: WriteOptions) => void;
  /** PUT — rename / re-describe, re-sending every value. Gated on `canReplace`. */
  editDetails: (v: EditDetailsValues, opts?: WriteOptions) => void;
  deleteGroup: () => void;
  pending: DatabaseConfigurationPending;
  /** False when a full PUT would persist a mask literal over a real value. */
  canReplace: boolean;
  /**
   * Why the two PUT paths are disabled ("" when they are not).
   *
   * Kept to one action-bar line, like the note it sits beside
   * (`DatabasesDetailClient`'s "Configuration changes apply on the next
   * restart"). The header's `actions` slot is laid out for buttons plus a short
   * tail; a paragraph there wraps into the title row and breaks the `<h1>`'s
   * middle-truncation. The full explanation is the disabled controls' own
   * `title`, where it is read at the moment it matters.
   */
  replaceBlockedReason: string;
  /** The long form — a control `title`, never the action bar. */
  replaceBlockedDetail: string;
  /** Two or three words for a dropdown item's muted tail, where neither of the
   *  above fits. "" when nothing blocks. */
  replaceBlockedHint: string;
}

export function useDatabaseConfigurationActions(
  view: DatabaseConfigurationDetailView,
  catalogue: readonly trove.TroveVersionParameter[] = [],
): UseDatabaseConfigurationActionsResult {
  const router = useRouter();
  const id = view.id;
  const name = view.name;
  const keys = useMemo(() => invalidateKeys(id), [id]);

  const masked = hasMaskedValue(view);
  const unsafeInteger = hasUnsafeInteger(view);
  // `JSON.stringify` gets BOTH numeric ends wrong: it renders an integral float
  // as an integer, which Trove rejects for a float-typed parameter, and it
  // cannot hold a wide integer at all. The transport needs to know which keys
  // are which; only the catalogue knows.
  const hints = useMemo<trove.ParameterSerializeHints>(
    () => ({ float: floatParameterNames(catalogue), integer: integerParameterNames(catalogue) }),
    [catalogue],
  );

  // One API call, two user actions. `PATCH` is an upsert, so setting a new
  // parameter and changing an existing one are the same request — but the user
  // pressed either "Set parameter" or "Save" on a row, and the notification has
  // to name what THEY did. Reporting both as "edited" would tell someone who had
  // just added a parameter that it was edited.
  const patchMut = useTrackedMutation<
    void,
    { param: string; value: string | number | boolean; isNew?: boolean }
  >({
    mutationFn: (v) => trove.patchConfiguration(id, { [v.param]: v.value }, hints),
    messages: {
      pending: (v) =>
        opTitle("pending", { verb: v.isNew ? VERBS.set : VERBS.edit, type: "parameter", name: v.param }),
      success: (_d, v) =>
        stateReportTitle(v.isNew ? VERBS.set : VERBS.edit, { type: "parameter", name: v.param }),
      failure: (_e, v) =>
        opTitle("error", { verb: v.isNew ? VERBS.set : VERBS.edit, type: "parameter", name: v.param }),
      error: (err) => parseOpenStackError(err).message,
    },
    terminal: "accepted",
    resource: { type: TYPE, id, name },
    invalidateKeys: keys,
  });

  const removeMut = useTrackedMutation<void, { param: string }>({
    mutationFn: (v) => trove.replaceConfiguration(id, {
      name: view.name,
      // OMITTED when blank — the schema rejects "" and null, so a group with no
      // description simply carries no key and keeps its (absent) value.
      description: view.description || undefined,
      values: buildFullValues(view, v.param),
    }, hints),
    messages: {
      pending: (v) => opTitle("pending", { verb: VERBS.remove, type: "parameter", name: v.param }),
      success: (_d, v) => stateReportTitle(VERBS.remove, { type: "parameter", name: v.param }),
      failure: (_e, v) => opTitle("error", { verb: VERBS.remove, type: "parameter", name: v.param }),
      error: (err) => parseOpenStackError(err).message,
    },
    terminal: "accepted",
    resource: { type: TYPE, id, name },
    invalidateKeys: keys,
  });

  const editMut = useTrackedMutation<void, EditDetailsValues>({
    mutationFn: (v) => trove.replaceConfiguration(id, {
      name: v.name.trim(),
      // A cleared description cannot be written: "" and null are both 400, and
      // omitting the key leaves the stored value untouched. The dialog says so
      // rather than letting the user believe a clear took effect.
      description: v.description.trim() || undefined,
      values: buildFullValues(view),
    }, hints),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.edit, type: TYPE, name }),
      success: (_d, v) => stateReportTitle(VERBS.edit, { type: TYPE, name: v.name.trim() || name }),
      failure: () => opTitle("error", { verb: VERBS.edit, type: TYPE, name }),
      error: (err) => parseOpenStackError(err).message,
    },
    terminal: "accepted",
    resource: { type: TYPE, id, name },
    invalidateKeys: keys,
  });

  const deleteMut = useTrackedMutation<void, void>({
    mutationFn: () => trove.deleteConfiguration(id),
    messages: {
      pending: () => opTitle("pending", { verb: VERBS.delete, type: TYPE, name }),
      success: () => stateReportTitle(VERBS.delete, { type: TYPE, name }),
      failure: () => opTitle("error", { verb: VERBS.delete, type: TYPE, name }),
      // Trove's 400 while the group is still attached already names the remedy
      // ("Detach the configuration group from all non-terminated instances…"),
      // so it is surfaced verbatim rather than reworded. The action is NEVER
      // pre-gated on the client-side attachment count: that count is get-one
      // only and can be stale, and the API is the authority.
      error: (err) => parseOpenStackError(err).message,
    },
    terminal: "accepted",
    resource: { type: TYPE, id, name },
    invalidateKeys: [qk.databases.configurationsAll],
  });

  const deleteGroup = useCallback(() => {
    deleteMut.mutate(undefined, {
      // Only leave the page once Trove has ACCEPTED the delete. Navigating
      // optimistically would hide the attached-group 400 behind a list route
      // that still shows the group.
      onSuccess: () => router.push("/database-configurations"),
    });
  }, [deleteMut, router]);

  return {
    setParameter: (param, value, opts) =>
      patchMut.mutate({ param, value, isNew: opts?.isNew }, { onSuccess: opts?.onSuccess }),
    removeParameter: (param, opts) => removeMut.mutate({ param }, { onSuccess: opts?.onSuccess }),
    editDetails: (v, opts) => editMut.mutate(v, { onSuccess: opts?.onSuccess }),
    deleteGroup,
    pending: {
      setParameter: patchMut.isPending,
      removeParameter: removeMut.isPending,
      editDetails: editMut.isPending,
      deleteGroup: deleteMut.isPending,
    },
    canReplace: !masked && !unsafeInteger,
    // Masking is reported first: it is the older hazard and the likelier one.
    replaceBlockedReason: masked
      ? "A hidden value prevents renaming or removing parameters."
      : unsafeInteger
        ? "A very large value prevents renaming or removing parameters."
        : "",
    replaceBlockedDetail: masked
      ? "This group contains a value the database service doesn’t disclose. Renaming the group or removing a parameter rewrites every value and would overwrite it. Change the hidden parameter first, or use the OpenStack CLI."
      : unsafeInteger
        ? "This group contains a whole number too large for this page to read back exactly. Renaming the group or removing a parameter rewrites every value and would round it. Change that parameter to a smaller value first, or use the OpenStack CLI."
        : "",
    replaceBlockedHint: masked ? "hidden value" : unsafeInteger ? "very large value" : "",
  };
}

/**
 * trove-limits.ts — Trove limits the console carries because no read call
 * returns them. A plain module with no imports, so a validator, a hint and the
 * backup rules can all name the same number.
 */

/**
 * The largest volume, in GB, that Trove accepts for a create, a restore or a
 * resize. It is Trove's `max_accepted_volume_size` option; the refusal for a
 * larger size is a 400 that names the number (upstream:
 * trove/instance/models.py). The volume fields, their hints and the backup
 * restore rules all read it from here.
 */
export const TROVE_MAX_VOLUME_GB = 100;

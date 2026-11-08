/**
 * upload-conflicts.ts — what happens when an upload would land on a name that
 * is already taken.
 *
 * The store has no "don't overwrite" flag: a `PUT` replaces silently. So the
 * check has to happen here, before anything is sent, and the operator has to be
 * asked. Three outcomes, which is why it is a decision rather than a confirm.
 */

export type ConflictResolution = "replace" | "keep" | "skip";

/**
 * The name a "keep both" upload will ACTUALLY get.
 *
 * The suffix goes before the extension rather than after it, because a name
 * ending `.png-1` stops being a PNG to every tool that reads the extension.
 *
 * The number climbs until it finds a free name, so a third copy does not
 * silently overwrite the second. The dialog states the result, because the
 * suffix is the console's invention — the operator has to be able to recognise
 * it in the listing afterwards.
 */
export function keepBothName(name: string, taken: readonly string[]): string {
  const dot = name.lastIndexOf(".");
  // A leading dot is the whole name of a dotfile, not an extension boundary.
  const hasExtension = dot > 0;
  const stem = hasExtension ? name.slice(0, dot) : name;
  const extension = hasExtension ? name.slice(dot) : "";

  const used = new Set(taken);
  for (let n = 1; ; n += 1) {
    const candidate = `${stem}-${n}${extension}`;
    if (!used.has(candidate)) return candidate;
  }
}

export interface UploadCandidate {
  /** Path relative to the destination prefix, as picked or dropped. */
  relativePath: string;
  size: number;
}

export interface ResolvedUpload {
  candidate: UploadCandidate;
  /** The key to write, relative to the prefix. Absent when skipped. */
  targetPath?: string;
}

/**
 * Apply one decision to a whole set.
 *
 * `taken` grows as names are assigned, so two incoming files with the same name
 * do not both resolve to `report-1.txt` and quietly become one object.
 */
export function applyResolution(
  candidates: readonly UploadCandidate[],
  conflicts: ReadonlySet<string>,
  resolution: ConflictResolution,
  existing: readonly string[],
): ResolvedUpload[] {
  const taken = [...existing];
  const out: ResolvedUpload[] = [];

  for (const candidate of candidates) {
    if (!conflicts.has(candidate.relativePath)) {
      out.push({ candidate, targetPath: candidate.relativePath });
      taken.push(candidate.relativePath);
      continue;
    }

    if (resolution === "skip") {
      out.push({ candidate });
      continue;
    }
    if (resolution === "replace") {
      out.push({ candidate, targetPath: candidate.relativePath });
      continue;
    }

    const renamed = keepBothName(candidate.relativePath, taken);
    taken.push(renamed);
    out.push({ candidate, targetPath: renamed });
  }

  return out;
}

/** The consequence sentence for each outcome — stated before it is chosen. */
export const RESOLUTION_NOTE: Record<ConflictResolution, string> = {
  replace:
    "The object in this folder is overwritten. The version there now can’t be recovered.",
  keep: "Both objects stay in this folder. The incoming one is renamed.",
  skip: "This file is not uploaded. Nothing in the folder changes.",
};

"use client";

/**
 * use-bucket-uploads.ts — the object browser's upload inputs: the object name a
 * file takes and the reading of dropped or picked files. The runner that sends
 * them is `use-s3-uploads`; progress lives in the app-root transfer tray
 * (`use-transfers`), which outlives the route.
 *
 * There is deliberately NO per-row progress in the listing — a file that is
 * still uploading has no object in the listing to draw a row against.
 */

/* --------------------------------- types ----------------------------------- */

/** A file chosen for upload, with the object name it will take. */
export interface PendingUpload {
  file: File;
  /** Path relative to the destination folder — `hero.png`, or `images/hero.png`
   *  when a directory was dropped and its structure is being preserved. */
  relativePath: string;
}

/* -------------------------------- naming ----------------------------------- */

/**
 * The full object name a dropped file takes: destination prefix + its path
 * relative to the drop.
 *
 * Leading slashes are stripped and `..` segments dropped. A directory entry
 * name is browser-supplied, and a name that escaped the destination prefix
 * would write outside the folder the overlay just promised to write into.
 */
export function uploadObjectName(prefix: string, relativePath: string): string {
  const cleaned = relativePath
    .split("/")
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..")
    .join("/");
  return `${prefix}${cleaned}`;
}

/**
 * The files behind a drop, with directory structure preserved.
 *
 * `DataTransferItem.webkitGetAsEntry()` is the only way to see INSIDE a dropped
 * folder — `dataTransfer.files` reports a directory as a single zero-byte entry
 * that would upload as a broken object. Where the entry API is unavailable the
 * flat list of files is used.
 */
export async function readDroppedFiles(transfer: DataTransfer): Promise<PendingUpload[]> {
  const items = Array.from(transfer.items ?? []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => entry != null);

  if (entries.length === 0) {
    return Array.from(transfer.files ?? []).map((file) => ({
      file,
      relativePath: file.name,
    }));
  }

  const out: PendingUpload[] = [];
  for (const entry of entries) await walkEntry(entry, "", out);
  return out;
}

async function walkEntry(entry: FileSystemEntry, base: string, out: PendingUpload[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File | null>((resolve) => {
      (entry as FileSystemFileEntry).file(resolve, () => resolve(null));
    });
    if (file) out.push({ file, relativePath: `${base}${entry.name}` });
    return;
  }
  if (!entry.isDirectory) return;

  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries returns at most 100 per call and signals the end with an empty
  // batch, so a folder of 250 files needs three reads, not one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) => {
      reader.readEntries(resolve, () => resolve([]));
    });
    if (batch.length === 0) return;
    for (const child of batch) await walkEntry(child, `${base}${entry.name}/`, out);
  }
}

/**
 * Files chosen through the dialog's file picker.
 *
 * `webkitRelativePath` is populated when the browser handed over a directory;
 * honouring it is what keeps "folders upload with their structure intact" true
 * on the picker path as well as the drop path.
 */
export function readPickedFiles(list: FileList | null): PendingUpload[] {
  return Array.from(list ?? []).map((file) => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }));
}

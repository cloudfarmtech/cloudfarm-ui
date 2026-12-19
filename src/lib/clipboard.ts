/**
 * Clipboard write that reports whether it landed. Resolves `false`, never
 * rejects, when the clipboard is unavailable (non-secure context, jsdom) or
 * the write is refused (denied permission), so a caller shows "Copied" only
 * for a value that is really on the clipboard.
 */
export async function copyToClipboard(value: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

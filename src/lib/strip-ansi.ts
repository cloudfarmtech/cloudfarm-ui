// Strips ANSI/terminal control (CSI/OSC) escape sequences from raw text, e.g.
// the SGR color/style codes emitted by systemd/getty/cloud-init boot logs
// surfaced via `os-getConsoleOutput` (Nova). Without this, the codes render as
// garbage and can visually split a service name across the invisible bytes.
//
// Nova's plaintext `output` is not guaranteed UTF-8, and the ESC (0x1b) byte can
// be lost earlier in decode — leaving bare `[0;1;39m` remnants with no leading
// ESC. Stripping only the ESC-prefixed form would leave those bare SGR codes on
// screen. We strip three grammars:
//
//   1. ESC-prefixed CSI (ECMA-48 5.4): `ESC [ params intermediate final` — any
//      params (0x30-0x3F), intermediates (0x20-0x2F), one final (0x40-0x7E).
//      Covers SGR (`m`), cursor moves, erase-line/-display alike. Unambiguous
//      because the ESC anchors it.
//   2. OSC (operating system command): `ESC ] … (BEL | ESC \)` — e.g. a
//      window-title set some getty banners emit.
//   3. BARE SGR (ESC already lost): `[ <digits/semicolons> m`. Deliberately
//      NARROW — SGR-shaped only, ≥1 numeric parameter — so ordinary bracketed
//      log tokens (`[info]`, `foo[0]`, `[  OK  ]`) are NOT eaten. A broader
//      "orphaned CSI" pattern would over-strip legit text.
const CSI_WITH_ESC = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OSC = /\x1b\][\s\S]*?(?:\x07|\x1b\\)/g;
const BARE_SGR = /\[[0-9;]+m/g;
// U+FFFD replacement chars: irrecoverable lossy bytes Nova may already have
// returned. We remove them cosmetically — we do NOT claim to recover them.
const REPLACEMENT_CHAR = /�/g;

/** Removes ANSI CSI/OSC escape sequences (and cosmetic U+FFFD), leaving text intact. */
export function stripAnsi(input: string): string {
  if (!input) return input;
  return input
    .replace(OSC, "")
    .replace(CSI_WITH_ESC, "")
    .replace(BARE_SGR, "")
    .replace(REPLACEMENT_CHAR, "");
}

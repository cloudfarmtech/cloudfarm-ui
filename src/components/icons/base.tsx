import * as React from "react";
import {
  MonitorCog,
} from "lucide-react";

// Heroicons (outline), 1.5px stroke. Decorative by default (aria-hidden); pass a
// `title`/`aria-label` upstream where meaning is carried by the icon alone.
export interface IconProps extends React.SVGProps<SVGSVGElement> {
  size?: number;
}

// Lucide glyphs for resource entities. Rendered at strokeWidth 1.5 to match the
// Heroicons weight; size/strokeWidth/className/aria pass through.
export function LucideEntity({
  glyph: Glyph,
  size = 24,
  strokeWidth = 1.5,
  ...props
}: IconProps & { glyph: typeof MonitorCog }) {
  return (
    <Glyph
      size={size}
      strokeWidth={strokeWidth}
      aria-hidden="true"
      focusable="false"
      {...props}
    />
  );
}

// One element of a glyph mark: a `d` string rendered as a `<path>`, or a
// non-path SVG primitive spelled `{ t, a }`. Only `<rect>` is needed today: the
// Lucide `archive` lid is a `<rect rx="1">`, and flattening it into a path would
// lose the rounded lid.
export type GlyphMark =
  | string
  | { readonly t: "rect"; readonly a: React.SVGProps<SVGRectElement> };

export function renderMark(mark: GlyphMark, key: number) {
  return typeof mark === "string" ? (
    <path key={key} d={mark} />
  ) : (
    <rect key={key} {...mark.a} />
  );
}

export function Icon({
  size = 24,
  strokeWidth = 1.5,
  children,
  ...props
}: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

// ---- Shared inline path-glyph wrapper ---------------------------------------
// The `<svg>` wrapper shared by the per-resource glyph maps: viewBox "0 0 24 24",
// size=16, sw=1.7, fill none / stroke currentColor / round caps+joins,
// aria-hidden. Each caller keeps its own local `PATH`/`d` string constants; only
// the wrapper lives here. Distinct from the name-keyed `Glyph` in server-detail-glyphs.tsx.
/**
 * The one stroked-glyph renderer: a 24-viewBox `svg` carrying one path or
 * several, at the house stroke defaults.
 *
 * The per-resource names (`FlGlyph`, `FipGlyph`, `IGlyph`, `KpGlyph`, `SgGlyph`,
 * `SnapGlyph`) are aliases of this component. `d` takes a single string (one
 * `<path>`) or a list.
 */
export function PathGlyph({
  d,
  size = 16,
  sw = 1.7,
}: {
  d: string | readonly string[];
  size?: number;
  sw?: number;
}) {
  const paths = Array.isArray(d) ? d : [d as string];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}

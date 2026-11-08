import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BackupIcon, BK_PATH, BkGlyph, VolumeGlyph } from "@/components/icons";

/**
 * Pins that the volumes Backup concept draws the plain `archive` entity mark, and
 * that `archive-restore` is exclusively the Restore action.
 *
 * If `VOL_LUCIDE.backup` pointed at `ArchiveRestore`, the volumes "Create backup"
 * action would render the mark that means "restore". Geometry equality is the
 * only thing that detects that — a name-level check would pass.
 */

/** The shape signature of an SVG: each child element's tag plus its geometry attributes. */
function marks(container: HTMLElement): string[] {
  const svg = container.querySelector("svg");
  expect(svg).not.toBeNull();
  return Array.from(svg!.children).map((el) => {
    const geometry = Array.from(el.attributes)
      .filter((a) => a.name !== "class")
      .map((a) => `${a.name}=${a.value}`)
      .sort()
      .join(" ");
    return `${el.tagName}[${geometry}]`;
  });
}

describe("Backup glyph", () => {
  it("draws the same mark on the volumes Backup sites as the Backup entity icon", () => {
    const volumesBackup = marks(render(<VolumeGlyph icon="backup" />).container);
    const backupEntity = marks(render(<BackupIcon />).container);

    expect(volumesBackup).toEqual(backupEntity);
  });

  it("does not draw the Restore mark", () => {
    const volumesBackup = marks(render(<VolumeGlyph icon="backup" />).container);
    const restore = marks(render(<BkGlyph d={BK_PATH.restore} />).container);

    expect(volumesBackup).not.toEqual(restore);
  });
});

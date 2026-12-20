import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  GlyphMark,
  GlyphName,
  IconProps,
  ImgGlyphName,
  LbGlyphName,
  NetGlyphName,
  RouterGlyphName,
  SecurityGroupGlyphName,
  SettingsSectionName,
  VolumeGlyphName,
} from "@/components/icons";

const VALUE_EXPORTS = [
  "BACKUP_ARCHIVE_PATH",
  "BK_PATH",
  "BackupIcon",
  "BkGlyph",
  "BucketIcon",
  "BuildingClockIcon",
  "CalendarIcon",
  "CertificateIcon",
  "CheckIcon",
  "ChevronDownIcon",
  "ChevronRightIcon",
  "CopyIcon",
  "DatabaseIcon",
  "DbConfigIcon",
  "ETHERNET_PORT_PATH",
  "EyeIcon",
  "EyeOffIcon",
  "FIP_PATH",
  "FL_PATH",
  "FeedbackIcon",
  "FilterFunnelIcon",
  "FipGlyph",
  "FirewallIcon",
  "FlGlyph",
  "FlavorIcon",
  "FolderIcon",
  "GLOBE_PATH",
  "GearIcon",
  "GlobeIcon",
  "Glyph",
  "IGlyph",
  "IMG_PATH",
  "ImageIcon",
  "ImgGlyph",
  "InstanceSnapshotIcon",
  "InviteIcon",
  "KP_PATH",
  "KeyManagerIcon",
  "KeyPairIcon",
  "KpGlyph",
  "KubernetesIcon",
  "LbGlyph",
  "LoadBalancerIcon",
  "NetGlyph",
  "NetworkIcon",
  "PanelLeftIcon",
  "PathGlyph",
  "PlusIcon",
  "PortIcon",
  "PublicIpIcon",
  "RefreshIcon",
  "RouterGlyph",
  "RouterIcon",
  "RouterListEmptyIcon",
  "SG_PATH",
  "SHIELD_CHECK_PATH",
  "SNAP_PATH",
  "SearchIcon",
  "SecretContainerIcon",
  "SecurityGroupGlyph",
  "SelectorIcon",
  "ServerGroupIcon",
  "SettingsSectionGlyph",
  "SgGlyph",
  "SignOutIcon",
  "SingleBucketIcon",
  "SnapGlyph",
  "SnapshotIcon",
  "UserIcon",
  "VOL_PATH",
  "VmDenseIcon",
  "VmIcon",
  "VolumeDenseIcon",
  "VolumeGlyph",
  "VolumeIcon",
  "WaypointsIcon",
];

describe("icons public surface", () => {
  it("exports exactly the documented value names", async () => {
    const mod = await import("@/components/icons");
    const names = Object.keys(mod).sort();
    expect(names).toHaveLength(76);
    expect(names).toEqual([...VALUE_EXPORTS].sort());
  });

  // The type-only import above is the guard: a dropped type name fails `pnpm typecheck`.
  it("exports the documented types", () => {
    expectTypeOf<GlyphMark>().not.toBeAny();
    expectTypeOf<GlyphName>().not.toBeAny();
    expectTypeOf<IconProps>().not.toBeAny();
    expectTypeOf<ImgGlyphName>().not.toBeAny();
    expectTypeOf<LbGlyphName>().not.toBeAny();
    expectTypeOf<NetGlyphName>().not.toBeAny();
    expectTypeOf<RouterGlyphName>().not.toBeAny();
    expectTypeOf<SecurityGroupGlyphName>().not.toBeAny();
    expectTypeOf<SettingsSectionName>().not.toBeAny();
    expectTypeOf<VolumeGlyphName>().not.toBeAny();
  });
});

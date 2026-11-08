import { SettingsSectionGlyph } from "@/components/icons";
import type { SettingsNavItem } from "@/components/patterns/SettingsNav";

/**
 * Canonical /settings sections — labels, per-tab routes, and rail glyphs. Profile
 * lives at the tree root (`/settings`); the other three get their own
 * deep-linkable route.
 */
interface SettingsSection {
  id: "profile" | "password" | "application-credentials" | "ec2";
  label: string;
  route: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "profile", label: "Profile", route: "/settings" },
  { id: "password", label: "Password", route: "/settings/password" },
  {
    id: "application-credentials",
    label: "Application Credentials",
    route: "/settings/application-credentials",
  },
  // Title Case, matching its sibling above: the NAV LABEL and the section
  // HEADING name the collection as a proper surface, while running prose about
  // it stays sentence case ("EC2 credentials for accessing Object Storage…").
  { id: "ec2", label: "EC2 Credentials", route: "/settings/ec2" },
];

export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = SETTINGS_SECTIONS.map(
  (s) => ({
    id: s.id,
    label: s.label,
    icon: <SettingsSectionGlyph name={s.id} size={18} />,
  }),
);

/** Deep-link href for a section id (Profile → the tree root). */
export function settingsHref(id: string): string {
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.route ?? "/settings";
}

/** Which section a pathname selects (defaults to Profile at the root). */
export function activeFromPathname(pathname: string): string {
  const match = SETTINGS_SECTIONS.find(
    (s) => s.route !== "/settings" && pathname.startsWith(s.route),
  );
  return match?.id ?? "profile";
}

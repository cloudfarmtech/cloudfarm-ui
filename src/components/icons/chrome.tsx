import {
  Bug as BugGlyph,
} from "lucide-react";
import { Icon, LucideEntity, type IconProps } from "./base";

/* ---- Chrome / action glyphs ----------------------------------------------- */

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
  </Icon>
);

/**
 * Feedback — the one glyph for "tell us something": the lucide bug. Reporting a
 * bug is what the button is reached for; a speech bubble would read as chat
 * or support.
 */
export const FeedbackIcon = (p: IconProps) => <LucideEntity glyph={BugGlyph} {...p} />;

export const FolderIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z" />
  </Icon>
);

export const SelectorIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8.25 15 12 18.75 15.75 15m-7.5-6L12 5.25 15.75 9" />
  </Icon>
);

export const PanelLeftIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 6.75A2.25 2.25 0 0 1 6 4.5h12a2.25 2.25 0 0 1 2.25 2.25v10.5A2.25 2.25 0 0 1 18 19.5H6a2.25 2.25 0 0 1-2.25-2.25V6.75Z" />
    <path d="M9.75 4.5v15" />
  </Icon>
);

export const PlusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 4.5v15m7.5-7.5h-15" />
  </Icon>
);

export const UserIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" />
    <path d="M4.5 20.1a7.5 7.5 0 0 1 15 0" />
  </Icon>
);

export const GearIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a6.759 6.759 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.02-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.759 6.759 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.281Z" />
    <path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
  </Icon>
);

export const SignOutIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 21H5.25A1.25 1.25 0 0 1 4 19.75V4.25A1.25 1.25 0 0 1 5.25 3H9" />
    <path d="M16 17l5-5-5-5" />
    <path d="M21 12H9" />
  </Icon>
);

export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m4.5 12.75 6 6 9-13.5" />
  </Icon>
);

export const CopyIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 8V5.25A2.25 2.25 0 0 1 10.25 3h9.5A2.25 2.25 0 0 1 22 5.25v9.5A2.25 2.25 0 0 1 19.75 17H17M4.25 21h9.5A2.25 2.25 0 0 0 16 18.75v-9.5A2.25 2.25 0 0 0 13.75 7h-9.5A2.25 2.25 0 0 0 2 9.25v9.5A2.25 2.25 0 0 0 4.25 21Z" />
  </Icon>
);

// Reveal-at-rest eye toggle (SecretField): EyeIcon = "Reveal", EyeOffIcon =
// "Hide". Lucide geometry, transcribed verbatim. One glyph per concept — the
// single home for the reveal/hide eye. Default 1.7 stroke to match the field buttons.
export const EyeIcon = (p: IconProps) => (
  <Icon strokeWidth={1.7} {...p}>
    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
    <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
  </Icon>
);

export const EyeOffIcon = (p: IconProps) => (
  <Icon strokeWidth={1.7} {...p}>
    <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
    <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
    <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
    <path d="m2 2 20 20" />
  </Icon>
);

export const ChevronRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m9 18 6-6-6-6" />
  </Icon>
);

export const ChevronDownIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="m6 9 6 6 6-6" />
  </Icon>
);

// "Open a floating date picker" — distinct from `clock` (server-detail-glyphs.tsx,
// `SERVER_DETAIL_PATHS.clock`), which means "this value is a moment in time."
// `clock` labels the Expiration/Expires value itself elsewhere in the console;
// this is the trigger affordance that opens the picker for it. Lucide
// `calendar`, transcribed geometry (one glyph per concept, hand-authored into
// the `Icon` wrapper in base.tsx like every other hand-authored glyph, never a raw lucide-react
// import for a decorative mark).
export const CalendarIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </Icon>
);

// ---- Settings section glyphs (SettingsNav rail) ----------------------------
// The leading nav glyph for each /settings section, one glyph per concept per
// the settings-tab-shell convention: Profile → user, Password → lock,
// Application Credentials → key-round, EC2 credentials → wallet-cards. Paths are
// Lucide geometry, transcribed verbatim. Rendered at 18px / 1.7 stroke by the
// rail items.
const SETTINGS_SECTION_GLYPHS = {
  profile: (
    <>
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx={12} cy={7} r={4} />
    </>
  ),
  password: (
    <>
      <rect x={3} y={11} width={18} height={11} rx={2} />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>
  ),
  "application-credentials": (
    <>
      <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
      <circle cx={16.5} cy={7.5} r={0.6} fill="currentColor" />
    </>
  ),
  ec2: (
    <>
      <rect x={3} y={3} width={18} height={18} rx={2} />
      <path d="M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2" />
      <path d="M3 11h3c.8 0 1.6.3 2.1.9l1.1.9c1.6 1.6 4.1 1.6 5.7 0l1.1-.9c.5-.6 1.3-.9 2.1-.9H21" />
    </>
  ),
} as const;

export type SettingsSectionName = keyof typeof SETTINGS_SECTION_GLYPHS;

export function SettingsSectionGlyph({
  name,
  size = 18,
  strokeWidth = 1.7,
  className,
}: {
  name: SettingsSectionName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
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
      className={className}
      aria-hidden="true"
    >
      {SETTINGS_SECTION_GLYPHS[name]}
    </svg>
  );
}

export const RefreshIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M2.985 14.652A8.25 8.25 0 0 1 16.788 5.79l3.182 3.183m0-4.99v4.99" />
  </Icon>
);

export const InviteIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15 19.5v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 3 18v1.5M19 8v6m3-3h-6M11.5 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
  </Icon>
);

/**
 * The filtered-empty funnel — `ListStateCard`'s `tone: 'filtered'` glyph.
 * Rendered above "No <resource> match your filters" on every list.
 *
 * Authored here rather than imported from `lucide-react` for the same reason as
 * `DbConfigIcon` (entities.tsx): a library that redraws the mark would change the funnel
 * on every list route.
 */
export const FilterFunnelIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" />
  </Icon>
);

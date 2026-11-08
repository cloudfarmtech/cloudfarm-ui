import type { ReactNode } from "react";

import { SettingsShell } from "./_components/SettingsShell";

// The /settings route tree renders inside the account-zone shell (ConsoleShell
// chrome + SettingsNav rail). Each per-tab page supplies only its section body,
// mounted into the nav's content pane; the shell + rail persist across tab
// navigation so client-side switching stays instant.
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <SettingsShell>{children}</SettingsShell>;
}

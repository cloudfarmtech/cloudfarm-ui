"use client";

import { useState, type ReactNode } from "react";

import type { StoredSession } from "@/lib/auth";
import { useSessionRenewal } from "@/hooks/use-session-renewal";
import { FeedbackDialog } from "./FeedbackDialog";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import styles from "./console.module.css";

interface ConsoleShellProps {
  session: StoredSession;
  /** Active resource type slug, when a resource section owns the page. */
  active?: string;
  children: ReactNode;
}

// Shared app chrome for every console page: sidebar (logo + project switcher +
// grouped resource nav) and topbar (feedback action + account menu). Pages
// render their body as children inside the scrolling main region.
export function ConsoleShell({
  session,
  active,
  children,
}: ConsoleShellProps) {
  // Every authenticated page renders inside this shell, so it is the one place
  // that can hold the session open: skyline's `session` cookie expires sixty
  // minutes after sign-in, and without a periodic profile read the operator is
  // signed out mid-task.
  useSessionRenewal();

  // The feedback dialog is app-wide, so the shell owns its open state.
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  return (
    <div className={styles.shell}>
      <Sidebar session={session} active={active} />
      <div className={styles.main}>
        <Topbar session={session} onFeedback={() => setFeedbackOpen(true)} />
        <main className={styles.content}>{children}</main>
      </div>
      <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
    </div>
  );
}

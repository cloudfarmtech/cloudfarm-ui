"use client";

import { useCallback, useRef, useState } from "react";

import { CheckIcon, FolderIcon, PlusIcon, SelectorIcon } from "@/components/icons";
import { isAdminRoles, persistSession, type Project, type StoredSession } from "@/lib/auth";
import { useSwitchProjectMutation } from "@/hooks/use-login";
import { useDismiss } from "./use-dismiss";
import styles from "./console.module.css";

interface ProjectSwitcherProps {
  session: StoredSession;
  collapsed: boolean;
}

// Project picker in the sidebar. Selecting a project re-scopes the session via
// the single auth module (`switchProject`); we persist the new snapshot and
// reload so every scoped query (keyed by project id) re-fetches under the new
// project.
export function ProjectSwitcher({ session, collapsed }: ProjectSwitcherProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, ref, close);

  const switchMutation = useSwitchProjectMutation();
  const active = session.project;
  const projects: Project[] = session.projects;

  const selectProject = (projectId: string) => {
    setOpen(false);
    if (projectId === active.id || switchMutation.isPending) return;
    switchMutation.mutate(projectId, {
      onSuccess: (profile) => {
        persistSession(profile);
        // Full reload re-reads the session snapshot and re-runs every scoped
        // query under the new project (counts/quotas/attention/activity).
        // `useRouter().push()` is a client navigation: it would keep the TanStack
        // Query cache alive and leave the previous project's data on screen.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- deliberate full reload, see above
        window.location.assign("/");
      },
    });
  };

  return (
    <div ref={ref} className={styles.switcher}>
      {collapsed ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title={`${active.name} — switch project`}
          aria-haspopup="menu"
          aria-expanded={open}
          className={`${styles.switcherTrigger} ${styles.switcherTriggerCollapsed}`}
        >
          <span className={styles.switcherIcon}>
            <FolderIcon size={18} />
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          className={styles.switcherTrigger}
        >
          <span className={styles.switcherIcon}>
            <FolderIcon size={18} />
          </span>
          <span className={styles.switcherText}>
            <span className={styles.switcherName}>{active.name}</span>
            <span className={styles.switcherMeta}>Current project</span>
          </span>
          <span className={styles.switcherIcon}>
            <SelectorIcon size={16} />
          </span>
        </button>
      )}

      {open && (
        <div role="menu" className={`${styles.menu} ${styles.switcherMenu}`}>
          <div className={styles.menuScroll}>
            {projects.map((project) => {
              const isActive = project.id === active.id;
              return (
                <button
                  key={project.id}
                  type="button"
                  role="menuitem"
                  onClick={() => selectProject(project.id)}
                  disabled={switchMutation.isPending}
                  className={styles.menuRow}
                >
                  <span className={styles.menuRowText}>
                    <span className={styles.menuRowName}>{project.name}</span>
                    <span className={styles.menuRowMeta}>
                      {project.description ?? "Project"}
                    </span>
                  </span>
                  <span className={styles.menuRowCheck}>
                    {isActive ? <CheckIcon size={15} strokeWidth={2.2} /> : null}
                  </span>
                </button>
              );
            })}
          </div>
          {isAdminRoles(session.roles) ? (
            <div className={styles.menuFooter}>
              <button
                type="button"
                role="menuitem"
                onClick={close}
                className={styles.menuFooterRow}
              >
                <span className={styles.menuIcon}>
                  <PlusIcon size={15} />
                </span>
                New project
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

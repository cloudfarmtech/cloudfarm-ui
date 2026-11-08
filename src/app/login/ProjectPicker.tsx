"use client";

import { useState, type FormEvent } from "react";
import type { Project } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { FolderIcon } from "@/components/icons";
import styles from "./login.module.css";

interface ProjectPickerProps {
  projects: Project[];
  onSelect: (project: Project) => void;
  disabled?: boolean;
}

/**
 * Multi-project sign-in step. Presentational only — local state in
 * LoginClient decides when to show it and runs the re-scope call on submit.
 * Nothing is preselected: the chosen project scopes the whole session, so the
 * user names it explicitly before Continue is offered.
 */
export function ProjectPicker({
  projects,
  onSelect,
  disabled = false,
}: ProjectPickerProps) {
  const [projectId, setProjectId] = useState("");
  const chosen = projects.find((project) => project.id === projectId);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (chosen && !disabled) onSelect(chosen);
  }

  return (
    <div>
      <div className={styles.head}>
        <h1 className={styles.title}>Choose a project</h1>
      </div>
      <p className={styles.pickerIntro}>
        Your account has access to more than one project. Select the one you want
        to work in.
      </p>
      <form onSubmit={handleSubmit} noValidate>
        <div className={styles.field}>
          <Label htmlFor="project">Project</Label>
          <Select
            id="project"
            name="project"
            placeholder="Select a project"
            icon={<FolderIcon size={16} />}
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            disabled={disabled}
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>
        </div>
        <Button
          variant="primary"
          fullWidth
          type="submit"
          disabled={disabled || !chosen}
          className="mt-[var(--space-1)]"
        >
          {disabled && <span className={styles.spinner} aria-hidden="true" />}
          {disabled ? "Opening project…" : "Continue"}
        </Button>
      </form>
    </div>
  );
}

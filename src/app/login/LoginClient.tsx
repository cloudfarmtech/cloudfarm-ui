"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import {
  needsProjectSelection,
  projectList,
  type Credentials,
  type Profile,
  type Project,
} from "@/lib/auth";
import { establishSession } from "@/lib/session-lifecycle";
import { useLoginMutation, useSwitchProjectMutation } from "@/hooks/use-login";
import { useRegions } from "@/hooks/use-regions";
import { ApiError } from "@/lib/api";
import { EXPIRED_PARAM } from "@/lib/session-expiry";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Glyph } from "@/components/icons";
import { ProjectPicker } from "./ProjectPicker";
import { requiredError } from "@/lib/validation/field-rules";
import styles from "./login.module.css";

interface FieldErrors {
  username?: string;
  password?: string;
}

function messageForError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "auth") return "The username or password is incorrect.";
    if (error.code === "unavailable")
      return "Sign-in is temporarily unavailable. Try again in a moment.";
  }
  return "We couldn’t sign you in. Check your details and try again.";
}

export function LoginClient() {
  const router = useRouter();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [domain, setDomain] = useState("Default");
  const [region, setRegion] = useState<string>("");

  const regionQuery = useRegions();
  const regions = regionQuery.data;
  const regionsLoading = regionQuery.isPending;
  const regionsError = regionQuery.isError;
  const hasRegions = !!regions && regions.length > 0;
  const selectedRegion = hasRegions ? region || regions[0].value : "";

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [refocusUsername, setRefocusUsername] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);

  const usernameRef = useRef<HTMLInputElement>(null);

  // Surface a gentle "session expired" notice when we were bounced here by an
  // expired token (api.ts → session-expiry redirects to /login?expired=1), then
  // strip the flag from the URL so a refresh doesn't keep showing it.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get(EXPIRED_PARAM)) {
      setSessionExpired(true);
      params.delete(EXPIRED_PARAM);
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}`,
      );
    }
  }, []);

  const loginMutation = useLoginMutation();
  const switchProjectMutation = useSwitchProjectMutation();
  const submitting = loginMutation.isPending || switchProjectMutation.isPending;

  useEffect(() => {
    if (refocusUsername && !submitting) {
      usernameRef.current?.focus();
      setRefocusUsername(false);
    }
  }, [refocusUsername, submitting]);

  useEffect(() => {
    if (hasRegions && !region) {
      setRegion(regions[0].value);
    }
  }, [hasRegions, regions, region]);

  function credentials(): Credentials {
    return { username, password, domain, region: selectedRegion };
  }

  function completeSession(session: Profile) {
    if (needsProjectSelection(session)) {
      setProjects(projectList(session));
      return;
    }
    // A tab that was never signed out can still receive a different user —
    // query keys carry project and region but not user, so the previous
    // identity's rows would answer the new one's keys until each refetch
    // lands. establishSession() resets the client cache before persisting the
    // new identity, in that order.
    establishSession(session);
    router.push("/");
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!hasRegions) return;

    const nextErrors: FieldErrors = {};
    const usernameError = requiredError(username, "Username");
    if (usernameError) nextErrors.username = usernameError;
    const passwordError = requiredError(password, "Password");
    if (passwordError) nextErrors.password = passwordError;
    setFieldErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      usernameRef.current?.focus();
      return;
    }

    setFormError(null);
    try {
      const session = await loginMutation.mutateAsync(credentials());
      completeSession(session);
    } catch (error) {
      setFormError(messageForError(error));
      setPassword("");
      if (error instanceof ApiError && error.code === "auth") {
        setRefocusUsername(true);
      }
    }
  }

  async function handleSelectProject(project: Project) {
    setFormError(null);
    try {
      const session = await switchProjectMutation.mutateAsync(project.id);
      // Same reset-before-persist reasoning as completeSession() above: this
      // is the other point that lands a new scoped profile in the tab.
      establishSession(session);
      router.push("/");
    } catch (error) {
      setFormError(messageForError(error));
      setProjects(null);
    }
  }

  return (
    <div className={styles.stage}>
      <div className={styles.card}>
        {projects ? (
          <ProjectPicker
            projects={projects}
            onSelect={handleSelectProject}
            disabled={submitting}
          />
        ) : (
          <>
            <div className={styles.head}>
              <Image
                className={styles.logo}
                src="/cloudfarm-logo-dark.png"
                alt="CloudFarm"
                width={178}
                height={30}
                priority
              />
              <h1 className={styles.title}>Sign in to your Private Cloud</h1>
            </div>

            {sessionExpired && !formError && (
              <div className={styles.notice} role="status">
                <span>Your session expired. Please sign in again.</span>
              </div>
            )}

            <div aria-live="polite">
              {formError && (
                <div className={styles.alert} role="alert">
                  <Glyph
                    name="alertState"
                    size={18}
                    strokeWidth={1.5}
                    className={styles.alertIcon}
                  />
                  <span>{formError}</span>
                </div>
              )}
            </div>

            <form onSubmit={handleSubmit} noValidate>
              <div className={styles.field}>
                <Label htmlFor="username">Username</Label>
                <Input
                  ref={usernameRef}
                  id="username"
                  name="username"
                  type="text"
                  placeholder="john"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={submitting}
                  aria-invalid={fieldErrors.username ? true : undefined}
                  aria-describedby={
                    fieldErrors.username ? "username-error" : undefined
                  }
                />
                {fieldErrors.username && (
                  <span className={styles.fieldError} id="username-error">
                    {fieldErrors.username}
                  </span>
                )}
              </div>

              <div className={styles.field}>
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  placeholder="••••••••••••"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  aria-invalid={fieldErrors.password ? true : undefined}
                  aria-describedby={
                    fieldErrors.password ? "password-error" : undefined
                  }
                />
                {fieldErrors.password && (
                  <span className={styles.fieldError} id="password-error">
                    {fieldErrors.password}
                  </span>
                )}
              </div>

              <div className={styles.row}>
                <div className={`${styles.field} ${styles.rowItem}`}>
                  <Label htmlFor="domain">Domain</Label>
                  <Input
                    id="domain"
                    name="domain"
                    type="text"
                    autoComplete="organization"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    disabled={submitting}
                  />
                </div>
                <div className={`${styles.field} ${styles.rowItem}`}>
                  <Label htmlFor="region">Region</Label>
                  <Select
                    id="region"
                    name="region"
                    value={selectedRegion}
                    onChange={(e) => setRegion(e.target.value)}
                    disabled={submitting || !hasRegions}
                    aria-describedby={
                      regionsError ? "region-status" : undefined
                    }
                  >
                    {regionsLoading ? (
                      <option value="">Loading regions…</option>
                    ) : regionsError ? (
                      <option value="">We couldn’t load regions</option>
                    ) : !hasRegions ? (
                      <option value="">No regions available</option>
                    ) : (
                      regions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))
                    )}
                  </Select>
                  {regionsError && (
                    <span className={styles.fieldError} id="region-status">
                      We couldn’t load regions. Refresh the page to try again.
                    </span>
                  )}
                </div>
              </div>

              {/* No explicit size: the button renders at the shared default
                  ("md", 34px). */}
              <Button
                variant="primary"
                fullWidth
                type="submit"
                disabled={submitting || !hasRegions}
                className="mt-[var(--space-1)]"
              >
                {submitting && (
                  <span className={styles.spinner} aria-hidden="true" />
                )}
                {submitting ? "Signing in…" : "Sign in"}
              </Button>
            </form>

            <p className={styles.foot}>
              Need access? Contact your administrator.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

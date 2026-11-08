"use client";

/**
 * KeyManagerDetailClient.tsx — Barbican secret detail, `/key-manager/[id]`.
 *
 * COMPOSABLE surface: every element is an approved pattern (`DetailHeader`,
 * `SectionState`, `SubResourceTable`, `ValueCell`, `DetailField`,
 * `ConfirmDialog`), laid out on the shared `resource-detail.module.css` shell,
 * in the section idiom `DatabaseConfigurationsDetailClient` established.
 * Nothing here invents a bespoke layout or a new stylesheet.
 *
 * API semantics: see `getSecret` and `BarbicanSecret.expiration` in
 * src/lib/openstack/barbican.ts.
 *
 * NO EDIT AFFORDANCE, for the same API reason the list has none: a Barbican
 * secret is immutable after creation — no `PATCH`, and the one `PUT` this
 * console never reaches. Delete is the only write, so the action bar is a
 * single destructive button, not a `Dropdown` — there is nothing else to put
 * behind a "More" menu.
 *
 * STATUS CHIP IS SHOWN, unlike `DatabaseConfigurationsDetailClient` (which has
 * none — a configuration group has no status field at all). A secret DOES
 * carry one; it only ever reads ACTIVE on this console (`use-secrets.ts`), but
 * an unmapped value is a real signal and `SecretStatusCell`'s raw-render
 * contract stays intact by rendering the chip here too. No poll either way —
 * nothing moves this field on its own.
 *
 * THE HEADER BADGE SLOT CARRIES EXPIRY, AND NOTHING ELSE. Type and Algorithm are NOT badged in the
 * header — both are plain Overview-grid fields, and neither is a risk or a state (a certificate is
 * not more urgent than a passphrase). Expiry is the one fact on this page that changes without
 * anyone acting, so it is what earns the slot: absent while the secret is healthy or never expires,
 * `Expires soon` (warning, within `EXPIRY_WARNING_DAYS`) or `Expired` (danger) otherwise. The
 * Expiration field itself takes the same tier's ink — two halves of one signal (header states WHAT,
 * the field states WHEN), never the same sentence twice. See `secretExpiryTier`.
 *
 * DELETE NAVIGATES BACK TO `/key-manager` ON SUCCESS rather than staying on
 * this route. `useSecretActions.removeSecrets` invalidates the LIST's query
 * root (`qk.keyManager.all`), which this page's own read (`qk.keyManagerDetail`)
 * does not share — but staying here after a successful delete would just
 * re-render the same view-model over an id that now 404s, one frame before
 * the confirm dialog closes. Leaving immediately is simpler than adding a
 * transitional state for a delete that always succeeds or reports its own
 * error inline.
 *
 * Two-function split (the shape the other detail screens use): a pure presentational screen fed a
 * plain view-model, plus a client wrapper owning routing, session and hooks.
 */

import * as React from "react";
import { useParams, useRouter } from "next/navigation";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useSecretDetail } from "@/hooks/use-secret-detail";
import { useSecretActions } from "@/hooks/use-secret-actions";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { ResourceLink } from "@/components/patterns/cells";
import { DetailHeader } from "@/components/patterns/DetailHeader";
import { SectionState } from "@/components/patterns/SectionState";
import { SubResourceTable, type SubColumn } from "@/components/patterns/SubResourceTable";
import { ValueCell, MissDash } from "@/components/patterns/ValueCell";
import { Glyph, KeyManagerIcon, SecretContainerIcon } from "@/components/icons";
import { VERBS } from "@/lib/notifications";
import { readyMeta } from "@/lib/async-state";
import type { SectionStateMap, PageState } from "@/lib/async-state";
import { formatDateTime, shortId } from "@/lib/format";

import { DetailField } from "./detail-field";
import { SecretPayloadSection } from "./SecretPayloadSection";
import { DetailBackLink, DetailSkeleton, DetailNotFound, DetailLoadError, DetailSections } from "./detail-chrome";
import {
  emptySecretDetailView,
  secretExpiryTier,
  type ConsumerRow,
  type ContainerUsageRow,
  type SecretDetailView,
} from "./key-manager-detail-view";
import {
  STATUS_KIND,
  STATUS_LABEL,
  SECRET_TYPE_LABEL,
  SecretTypeBadge,
} from "@/app/[type]/_components/key-manager-cells";
import { CONTAINER_TYPE_LABEL } from "@/app/[type]/_components/secret-container-cells";
import { DELETE_CONSEQUENCE } from "@/app/[type]/_components/key-manager-list-controller";
import {
  KEY_MANAGER_CATALOG_MISSING_MESSAGE,
  KEY_MANAGER_CATALOG_MISSING_TITLE,
} from "@/app/[type]/_components/key-manager-config";
import styles from "../resource-detail.module.css";

/** How far ahead "Expires soon" reaches. Deliberately NOT `CertificatePicker`'s
 *  30-day `RENEWAL_WINDOW_DAYS` for the same underlying value; the two windows
 *  differ. */
const EXPIRY_WARNING_DAYS = 7;

/** Warning ahead of time, danger once it has passed — two tiers, not one:
 *  "act this week" and "already broken" must not read identically, or the
 *  earlier warning buys the operator nothing. */
const EXPIRY_TIER_META = {
  soon: { tone: "warning" as const, label: "Expires soon", glyphName: "clock" as const, ink: "var(--color-warning-fg)" },
  expired: { tone: "danger" as const, label: "Expired", glyphName: "alert" as const, ink: "var(--color-danger-fg)" },
};

/** What the confirm dialog and the delete toast call this secret — mirrors
 *  `secretLabel` in `key-manager-list-controller.tsx` exactly (a nameless
 *  secret falls back to its short id), kept as its own copy here rather than
 *  imported because that one takes a `SecretRow`, not this screen's own
 *  `SecretDetailView`. */
function detailSecretLabel(view: SecretDetailView): string {
  return view.name || shortId(view.id);
}

type OpenDialog = { kind: "delete" } | null;

/* -------------------------------- screen ----------------------------------- */

function KeyManagerDetailScreen({
  view,
  pageState,
  sectionStates,
  onRetry,
  onBack,
  onDelete,
}: {
  view: SecretDetailView;
  pageState: PageState;
  sectionStates: SectionStateMap;
  onRetry: () => void;
  onBack: () => void;
  onDelete: () => void;
}) {
  // Payload is OPEN by default like every other section, and costs nothing to
  // be: the section renders its own rest state and fetches nothing until the
  // reveal is clicked. Collapsing it by default would reproduce the exact
  // failure it exists to fix — an operator who never finds out the material is
  // reachable goes on reading the Overview's labels as the secret.
  const [openSections, setOpenSections] = React.useState<string[]>([
    "overview",
    "payload",
    "containers",
    "consumers",
  ]);
  const [dialog, setDialog] = React.useState<OpenDialog>(null);

  const backLink = <DetailBackLink label="Back to Secrets" onClick={onBack} />;

  if (pageState === "loading") {
    return (
      <div className={styles.container}>
        {backLink}
        {/* 10 fields over 3 tracks — the real Overview grid's field count. */}
        <DetailSkeleton specRows={10} columns={3} sections={1} />
      </div>
    );
  }
  if (pageState === "not-found") {
    return (
      <div className={styles.container}>
        {backLink}
        <DetailNotFound
          title="Secret not found"
          // Two real causes, not one: an expired secret 404s its own route
          // exactly like a deleted one (see `BarbicanSecret.expiration` in
          // src/lib/openstack/barbican.ts) — the copy must not imply deletion is
          // the only explanation.
          body="No secret with this ID exists in the current project. It may have been deleted, it may have expired, or you may be in the wrong project or region."
          backLabel="Back to Secrets"
          onBack={onBack}
        />
      </div>
    );
  }
  if (pageState === "error") {
    return (
      <div className={styles.container}>
        {backLink}
        <DetailLoadError
          title="Couldn’t load this secret"
          body="The key manager service did not answer. Nothing was changed — retry, and if it keeps failing check the service status."
          backLabel="Back to Secrets"
          onRetry={onRetry}
          onBack={onBack}
        />
      </div>
    );
  }

  const actionBar = (
    <div className={styles.actionBar}>
      <div className={styles.actionRow}>
        <Button
          variant="danger"
          size="sm"
          iconLeft={<Glyph name="trash" size={16} strokeWidth={1.8} />}
          onClick={() => setDialog({ kind: "delete" })}
        >
          Delete
        </Button>
      </div>
    </div>
  );

  // Derived from the clock, not from Barbican — see `secretExpiryTier`. Also
  // reachable for a secret this page fetched a while ago and never re-read
  // (no polling), which is why this is computed on every render rather than
  // once when the view-model was assembled.
  const expiryTier = secretExpiryTier(view.expiration, EXPIRY_WARNING_DAYS);
  const expiryMeta = expiryTier ? EXPIRY_TIER_META[expiryTier] : null;

  /* -------------------------------- overview ------------------------------- */
  // FIELD ORDER (a deliberate divergence from "same field, same slot" on the
  // other detail screens): row 1 is what the secret IS,
  // row 2 is its lifespan (Created/Updated/Expiration read as one sequence,
  // Expiration last because it's the one an operator acts on), row 3 pairs
  // the two identifiers plus Bit Length, row 4 is Mode alone — the field most
  // often absent (a certificate carries no cipher mode), so a lone trailing
  // dash costs the least there.
  const overview = (
    <SectionState state="ready" label="overview" onRetry={onRetry}>
      <div className={styles.overviewGrid}>
        <DetailField label="Type">
          <SecretTypeBadge value={view.secretType} />
        </DetailField>
        <DetailField label="Algorithm">
          <ValueCell type="mono" value={view.algorithm} />
        </DetailField>
        <DetailField label="Payload Format">
          {view.payloadFormat ? <ValueCell value={view.payloadFormat} /> : <MissDash />}
        </DetailField>
        <DetailField label="Created">
          <ValueCell type="datetime" value={view.created} />
        </DetailField>
        <DetailField label="Updated">
          <ValueCell type="datetime" value={view.updated} />
        </DetailField>
        <DetailField label="Expiration">
          {/* No badge here — the status word lives in the header's badge
              slot. This field carries the fact (the date, or "Never") and
              takes the tier's ink, the one place an Overview value is
              coloured: a chip never enters the grid, and ink on plain text is
              not a chip.
              `ValueCell` has no colour override, deliberately — it is the
              shared per-data-type rendering across all detail pages, and
              adding an escape hatch there for one screen's one field would
              undermine the "identical everywhere" contract it exists to
              keep. So the tiered case renders the date locally instead of
              through `ValueCell type="datetime"`, using the same
              `formatDateTime` the shared component itself calls — same
              text, same tabular figures, only the ink differs. */}
          {view.expiration ? (
            expiryMeta ? (
              <span
                className="text-[length:var(--fs-value)] tabular-nums"
                style={{ color: expiryMeta.ink }}
              >
                <time dateTime={view.expiration}>{formatDateTime(view.expiration, "")}</time>
              </span>
            ) : (
              <ValueCell type="datetime" value={view.expiration} />
            )
          ) : (
            <span
              title="The key manager removes this secret when it expires"
              className="text-[length:var(--fs-value)] text-[var(--text-muted)]"
            >
              Never
            </span>
          )}
        </DetailField>
        <DetailField label="Secret Reference">
          {/* The literal an Octavia listener carries in
              `default_tls_container_ref` — never fetched or linked, just
              copied. `clip="middle"` keeps the uuid tail on screen next to a
              long internal hostname. */}
          <ValueCell
            type="id"
            value={view.secretRef}
            clip="middle"
            copyLabel="Copy secret reference"
          />
        </DetailField>
        <DetailField label="Created By">
          <ValueCell type="id" value={view.creatorId} copyLabel="Copy user ID" />
        </DetailField>
        <DetailField label="Bit Length">
          <ValueCell type="mono" value={view.bitLength ?? undefined} />
        </DetailField>
        <DetailField label="Mode">
          <ValueCell type="mono" value={view.mode} />
        </DetailField>
      </div>
    </SectionState>
  );

  /* -------------------------------- containers ------------------------------ */
  const containerColumns: SubColumn<ContainerUsageRow>[] = [
    {
      key: "name",
      header: "Container",
      preset: "primaryName",
      // No detail route exists for `/secret-containers`, so this is the
      // same no-href branch `ResourceLink` already renders for an unroutable
      // reference — present-but-unroutable, never muted.
      cell: (r) => <ResourceLink name={r.name || r.id} />,
    },
    {
      key: "type",
      header: "Container Type",
      preset: "text",
      maxWidth: 180,
      // CONTAINER_TYPE_LABEL, not SECRET_TYPE_LABEL. A container's type is
      // `generic` / `rsa` / `certificate`; a secret's is `opaque` /
      // `passphrase` / `certificate` / `private` / `public` / `symmetric`.
      // The two overlap on exactly one word (`certificate`), so the wrong map
      // would resolve that one and leave the other two as the raw lowercase
      // enum.
      cell: (r) => (r.type ? CONTAINER_TYPE_LABEL[r.type] ?? r.type : "—"),
    },
    {
      key: "role",
      // "Reference Name", not "Role In Container": `role` is a Keystone term in
      // this product, and the container surfaces use the service's own word.
      // One vocabulary across both directions of the join.
      header: "Reference Name",
      preset: "text",
      cell: (r) => r.role || "—",
    },
  ];

  const containersSectionState = sectionStates.containers ?? "ready";
  const containers = (
    <SectionState
      state={containersSectionState}
      label="secret containers"
      onRetry={onRetry}
      columns={containerColumns}
    >
      <SubResourceTable
        tableId="key-manager:containers"
        columns={containerColumns}
        rows={view.containers}
        empty="Not referenced by any container in this project."
      />
    </SectionState>
  );

  /* -------------------------------- consumers ------------------------------- */
  const consumerColumns: SubColumn<ConsumerRow>[] = [
    { key: "service", header: "Service", preset: "text", cell: (r) => r.service || "—" },
    {
      key: "resourceType",
      header: "Resource Type",
      preset: "text",
      maxWidth: 160,
      cell: (r) => r.resourceType || "—",
    },
    {
      key: "resourceId",
      header: "Resource",
      preset: "id",
      cell: (r) => r.resourceId || "—",
    },
  ];

  // RENDERED ONLY WHEN NON-EMPTY, and never while the read is still loading
  // or has failed — an empty result proves nothing (`barbican.ts`), so
  // showing a zero-row table or a section that might still turn out empty
  // would both read as "nothing consumes this secret", which this read
  // cannot claim either way.
  const showConsumers = (sectionStates.consumers ?? "ready") === "ready" && view.consumers.length > 0;
  const consumersSection = showConsumers ? (
    <SectionState state="ready" label="consumers" onRetry={onRetry} columns={consumerColumns}>
      <SubResourceTable
        tableId="key-manager:consumers"
        columns={consumerColumns}
        rows={view.consumers}
        empty=""
      />
    </SectionState>
  ) : null;

  const sections = [
    {
      id: "overview",
      label: "Overview",
      icon: <Glyph name="grid" size={18} strokeWidth={1.6} />,
      body: overview,
      meta: (SECRET_TYPE_LABEL[view.secretType] ?? view.secretType) || undefined,
    },
    {
      id: "payload",
      label: "Payload",
      icon: <KeyManagerIcon size={18} strokeWidth={1.6} />,
      body: (
        <SecretPayloadSection secretId={view.id} contentType={view.payloadContentType} />
      ),
      // No `meta`. Every other section's meta is a COUNT of something already
      // read; this one would have to name either the format (already the
      // Overview's Payload Format field) or the reveal state, and echoing the
      // reveal state into the accordion header would announce, in collapsed
      // form, that someone has the material on screen.
    },
    {
      id: "containers",
      label: "Secret Containers",
      icon: <SecretContainerIcon size={18} strokeWidth={1.6} />,
      body: containers,
      // Absent, never "0", while the cross-reference read has not settled —
      // a fabricated zero would read as "safe to delete" before it is known.
      meta:
        containersSectionState === "ready" ? readyMeta("ready", view.containers.length) : undefined,
    },
    ...(showConsumers
      ? [
          {
            id: "consumers",
            label: "Consumers",
            icon: <Glyph name="link" size={18} strokeWidth={1.6} />,
            body: consumersSection,
            meta: String(view.consumers.length),
          },
        ]
      : []),
  ];

  const target = [{ id: view.id, name: detailSecretLabel(view) }];

  return (
    <div className={styles.container}>
      {backLink}
      <DetailHeader
        icon={<KeyManagerIcon size={26} strokeWidth={1.6} />}
        // A nameless secret falls back to its SHORT id — the same string the
        // list's `SecretNameCell` and the delete confirm's gate already show
        // — never the full uuid `DetailHeader`'s own truncation would draw.
        title={view.name || shortId(view.id)}
        // The ID line directly beneath already copies this exact string when
        // there is no name, so a second copy button for the same value would
        // be noise.
        showNameCopy={!!view.name}
        id={view.id}
        idNoun="secret"
        statusKind={STATUS_KIND[view.statusBucket]}
        statusLabel={view.statusBucket === "unknown" ? view.status : STATUS_LABEL[view.statusBucket]}
        badges={
          expiryMeta ? (
            <Badge tone={expiryMeta.tone} size="sm" icon={<Glyph name={expiryMeta.glyphName} size={13} strokeWidth={1.8} />}>
              {expiryMeta.label}
            </Badge>
          ) : undefined
        }
        actions={actionBar}
      />
      <DetailSections sections={sections} open={openSections} onOpenChange={setOpenSections} />

      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="key-manager"
        targets={target}
        gate
        consequence={DELETE_CONSEQUENCE}
        consequenceTone="warning"
        onConfirm={() => {
          setDialog(null);
          onDelete();
        }}
      />
    </div>
  );
}

/* --------------------------------- client ---------------------------------- */

export function KeyManagerDetailClient() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";
  const { session, resolved } = useAuthenticatedSession();
  const { view, available, pageState, sectionStates, refetch } = useSecretDetail(id);
  const { removeSecrets } = useSecretActions();
  const activeView = view ?? emptySecretDetailView(id);

  const goToList = React.useCallback(() => router.push("/key-manager"), [router]);

  if (!resolved || !session) return null;

  if (!available) {
    return (
      <ConsoleShell session={session} active="key-manager">
        <div className={styles.container}>
          <DetailBackLink label="Back to Secrets" onClick={goToList} />
          <DetailNotFound
            title={KEY_MANAGER_CATALOG_MISSING_TITLE}
            body={KEY_MANAGER_CATALOG_MISSING_MESSAGE}
            backLabel="Back to Secrets"
            onBack={goToList}
          />
        </div>
      </ConsoleShell>
    );
  }

  return (
    <ConsoleShell session={session} active="key-manager">
      <KeyManagerDetailScreen
        view={activeView}
        pageState={pageState}
        sectionStates={sectionStates}
        onRetry={refetch}
        onBack={goToList}
        onDelete={() => {
          void removeSecrets([
            { id: activeView.id, label: detailSecretLabel(activeView) },
          ]).then(goToList);
        }}
      />
    </ConsoleShell>
  );
}

"use client";

/**
 * CertificatesListView — data container for the Security ▸ Certificates list
 * (`/certificates`). Follows `KeyManagerListView`'s shape: a dedicated wrapper
 * owning its own query, deliberately NOT registered in `RESOURCE_CONFIGS`
 * so a future edit here can never silently fall through to the placeholder
 * landing pad.
 *
 * Owns the two pieces of state the generic config can't: the View dialog's
 * open row (`ViewCertificateDialog`, shared by the Common-name column and the
 * row kebab, same reason `FlavorListView`'s header explains) and the Import
 * dialog's open state.
 *
 * IMPORT ROLE: `ImportCertificateDialog` is one dialog with two entry points
 * (this header CTA and a listener/pool field's inline import) and no `entry`
 * mode of any kind: the act, the modes, the preview and the five local failures
 * are identical from either entry.
 *
 * This header CTA passes NO `role`. The section lists authority and
 * revocation-list rows as well as server bundles, so pinning `"server"` would
 * leave it with no way to create the other kinds. A listener or pool field pins
 * the role because the field knows what it needs; a section listing every kind
 * does not, so the dialog asks. One CTA either way — the question belongs inside
 * the errand, not beside it as a second button.
 *
 * "NEW CERTIFICATE" opens `NewCertificateDialog` in `mode="request"` — the
 * dialog is named for the errand, not for one exit, because the signing method is a field inside
 * it: an authority signs the certificate, or the console does. Its authority
 * exit is finished later from the row kebab's "Complete signing"
 * (`certificate-list-controller.tsx`), which opens the same dialog in
 * `mode="complete"` from a `pending` row.
 *
 * Barbican absent from the service catalog renders the non-retryable
 * `unavailable` state, the same probe `KeyManagerListView` uses
 * — Certificates reads the identical `GET /v1/secrets` collection.
 */

import { useState } from "react";
import * as React from "react";

import { hasService } from "@/lib/openstack/catalog";
import { CertificateIcon, Glyph } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";

import { useCertificateList, type CertificateListRow } from "@/hooks/use-certificate-list";
import { useCertificateActions } from "@/hooks/use-certificate-actions";
import { ImportCertificateDialog } from "./ImportCertificateDialog";
import { NewCertificateDialog } from "./NewCertificateDialog";
import { ViewCertificateDialog } from "./ViewCertificateDialog";
import { ResourceListClient } from "./ResourceListClient";
import { ListEmpty, ListUnavailable } from "./states";
import { CERTIFICATES_LOADING } from "./list-loading-columns";
import { buildCertificateListController } from "./certificate-list-controller";
import {
  buildCertificateNameColumn,
  certificateBodyColumns,
  certificateFilterFields,
  CERTIFICATES_CATALOG_MISSING_MESSAGE,
  CERTIFICATES_CATALOG_MISSING_TITLE,
  CERTIFICATES_EMPTY_FILTERED_TEXT,
  CERTIFICATES_EMPTY_MESSAGE,
  CERTIFICATES_EMPTY_TITLE,
  CERTIFICATES_ERROR_SERVICE_LABEL,
  CERTIFICATES_FILTER_PLACEHOLDER,
  CERTIFICATES_ICON,
  CERTIFICATES_INSECURE_MESSAGE,
  CERTIFICATES_INSECURE_TITLE,
  CERTIFICATES_NUMERIC_SORT_KEYS,
  CERTIFICATES_SUBTITLE,
  CERTIFICATES_TITLE,
  defaultCertificateSort,
} from "./certificate-config";
import { ListLoading } from "./states";
import type { GenericResourceConfig } from "./_lib/list-adapter";

export function CertificatesListView() {
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, isInsecureContext, refetch, dataUpdatedAt } = useCertificateList(autoRefreshMs);
  const { removeCertificates } = useCertificateActions();

  const [view, setView] = React.useState<CertificateListRow | null>(null);
  const [del, setDel] = React.useState<ConfirmTarget[] | null>(null);
  const [importOpen, setImportOpen] = React.useState(false);
  const openImport = React.useCallback(() => setImportOpen(true), []);
  const [csr, setCsr] = React.useState<CertificateListRow | "new" | null>(null);
  const openGenerate = React.useCallback(() => setCsr("new"), []);
  const openComplete = React.useCallback((row: CertificateListRow) => setCsr(row), []);

  const available = hasService("barbican");

  const byId = React.useMemo(
    () => Object.fromEntries(rows.map((r) => [r.id, r])),
    [rows],
  );

  const config = React.useMemo<GenericResourceConfig<CertificateListRow>>(() => {
    const newCertificateButton = (
      <Button
        variant="outline"
        // The canonical create glyph, not `scroll` (the CSR document mark): the
        // dialog behind this button issues a certificate as readily as it
        // requests one, so a mark naming only one of its two exits would
        // misdescribe it. The row kebab's "Complete signing" uses `scroll`:
        // that IS a signing-request act.
        iconLeft={<Glyph name="plus" size={18} strokeWidth={1.8} />}
        onClick={openGenerate}
      >
        New certificate
      </Button>
    );

    const importButton = (
      <Button
        variant="primary"
        // `import` — the import action's glyph, distinct from a generic
        // `plus`/`upload`: import is not upload.
        iconLeft={<Glyph name="import" size={16} strokeWidth={1.9} />}
        onClick={openImport}
      >
        Import certificate
      </Button>
    );
    const base: GenericResourceConfig<CertificateListRow> = {
      type: "certificates",
      apiResource: "secrets",
      apiPath: "/secrets",
      title: CERTIFICATES_TITLE,
      subtitle: CERTIFICATES_SUBTITLE,
      icon: CERTIFICATES_ICON,
      createLabel: "",
      filterPlaceholder: CERTIFICATES_FILTER_PLACEHOLDER,
      filterFields: certificateFilterFields,
      columns: [buildCertificateNameColumn(setView), ...certificateBodyColumns],
      placeholderRows: [],
      numericSortKeys: CERTIFICATES_NUMERIC_SORT_KEYS,
      defaultSort: defaultCertificateSort,
      storageKey: "cf-certificates-colvis",
      colvisTitleId: "cf-cert-colvis-title",
      columnStorageKey: "cf-certificates-cols",
      density: "compact",
      refreshMessage: "Showing the latest certificates.",
      // Nothing is selectable in the insecure state — there are no rows, and
      // the bulk-delete gate a selection arms would be a write this origin
      // must not offer either.
      selectable: !isInsecureContext,
      errorServiceLabel: CERTIFICATES_ERROR_SERVICE_LABEL,
      errorLabel: "certificates",
      emptyTitle: CERTIFICATES_EMPTY_TITLE,
      emptyMessage: CERTIFICATES_EMPTY_MESSAGE,
      emptyFilteredText: CERTIFICATES_EMPTY_FILTERED_TEXT,
      renderLoading: () => <ListLoading {...CERTIFICATES_LOADING} />,
      // Both header CTAs open a dialog that cannot do its job on an insecure
      // origin, so neither is offered there. They are ABSENT rather than
      // disabled: a disabled control invites a hunt for what would enable it,
      // and the state block below already names the one thing that would.
      headerActions: isInsecureContext
        ? undefined
        : () => (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {newCertificateButton}
              {importButton}
            </div>
          ),
      renderEmpty: () => (
        <ListEmpty
          icon={<CertificateIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
          title={CERTIFICATES_EMPTY_TITLE}
          message={CERTIFICATES_EMPTY_MESSAGE}
          action={
            <div style={{ display: "flex", gap: 10 }}>
              {importButton}
              {newCertificateButton}
            </div>
          }
        />
      ),
      useController: () =>
        buildCertificateListController({
          byId,
          del,
          setDel,
          onView: setView,
          removeCertificates,
          onCompleteSigning: openComplete,
        }),
    };
    // Checked BEFORE the catalog: an insecure origin gates the surface whether
    // or not Barbican is deployed, and it is the one of the two an operator
    // can fix from where they are standing. It lands on `renderEmpty`, not
    // `renderError`, because the hook disables its query rather than failing
    // it — there are no rows and no failure, which is exactly the empty
    // branch. The state block itself is the same non-retryable
    // `ListUnavailable` the catalog-missing case uses: retrying an
    // unencrypted page only reloads an unencrypted page.
    if (isInsecureContext) {
      return {
        ...base,
        renderEmpty: () => (
          <ListUnavailable
            title={CERTIFICATES_INSECURE_TITLE}
            message={CERTIFICATES_INSECURE_MESSAGE}
          />
        ),
      };
    }
    if (available) return base;
    return {
      ...base,
      renderError: () => (
        <ListUnavailable
          title={CERTIFICATES_CATALOG_MISSING_TITLE}
          message={CERTIFICATES_CATALOG_MISSING_MESSAGE}
        />
      ),
    };
  }, [
    available,
    isInsecureContext,
    byId,
    del,
    removeCertificates,
    openImport,
    openGenerate,
    openComplete,
  ]);

  return (
    <>
      <ResourceListClient
        config={config}
        rows={rows}
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        onRefresh={refetch}
        onAutoRefreshChange={setAutoRefreshMs}
        lastUpdatedAt={dataUpdatedAt}
      />
      <ImportCertificateDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => setImportOpen(false)}
      />
      <ViewCertificateDialog
        open={view != null}
        onClose={() => setView(null)}
        row={view}
        onCompleteSigning={
          view
            ? () => {
                openComplete(view);
                setView(null);
              }
            : undefined
        }
      />
      <NewCertificateDialog
        open={csr != null}
        mode={csr === "new" ? "request" : "complete"}
        pending={
          csr && csr !== "new" && csr.kind === "pending"
            ? {
                containerId: csr.id,
                containerRef: csr.secretRef,
                name: csr.secretName,
                commonName: csr.commonName,
                csrPem: csr.csrPem,
              }
            : null
        }
        onClose={() => setCsr(null)}
        onCompleted={() => setCsr(null)}
      />
    </>
  );
}


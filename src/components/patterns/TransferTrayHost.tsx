"use client";

/**
 * TransferTrayHost — the app-root mount for the transfer tray and the Transfers
 * dialog it opens.
 *
 * Mounted once beside the toaster, for the same reason: it belongs to the
 * SESSION rather than to any page. An upload started in one bucket has to stay
 * visible after the operator clicks into another, and a tray owned by the
 * browser screen would unmount with it.
 */

import * as React from "react";

import { formatSize } from "@/lib/format";
import { transfersStore } from "@/lib/transfers-store";
import { useTransfers } from "@/hooks/use-transfers";
import { TransfersDialog } from "@/app/[type]/[id]/_components/buckets-detail-dialogs";

import { TransferTray } from "./TransferTray";

export function TransferTrayHost() {
  const summary = useTransfers();
  const [open, setOpen] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(false);

  // A new transfer un-dismisses the tray: the operator asked for this one, so
  // an earlier dismissal should not hide it.
  const count = summary.transfers.length;
  React.useEffect(() => {
    if (count > 0) setDismissed(false);
  }, [count]);

  if (summary.state == null || dismissed) return null;

  const inFlight = summary.inFlight.length;
  const failed = summary.failed.length;

  return (
    <>
      <TransferTray
        state={summary.state}
        title={
          inFlight > 0
            ? `Uploading ${inFlight} ${inFlight === 1 ? "file" : "files"}`
            : `${summary.transfers.length} ${summary.transfers.length === 1 ? "transfer" : "transfers"}`
        }
        detail={summary.inFlight[0]?.name ?? summary.transfers[0]?.destination}
        percent={summary.percent}
        meta={`${formatSize(summary.loaded, "B") ?? "—"} of ${formatSize(summary.total, "B") ?? "—"}`}
        // Named in words, because a rail alone lets a failed upload pass for a
        // finished one. Present ⇒ the tray does not clear itself.
        failedNote={
          failed > 0
            ? `${failed} ${failed === 1 ? "file didn’t" : "files didn’t"} upload.`
            : undefined
        }
        onView={() => setOpen(true)}
        onCancelAll={() => transfersStore.cancelAll()}
        onDismiss={() => setDismissed(true)}
      />

      <TransfersDialog
        open={open}
        transfers={summary.transfers}
        onClose={() => setOpen(false)}
        onCancel={(id) => transfersStore.cancel(id)}
        onRetry={(id) => transfersStore.retry(id)}
        onCancelAll={() => transfersStore.cancelAll()}
        onClearFinished={() => transfersStore.clearFinished()}
      />
    </>
  );
}

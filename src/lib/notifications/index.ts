/**
 * notifications — public surface of the global operation-notification system.
 *
 * Layers, top down:
 *  - Runners — `trackOperation`, `trackBulkOperation`, `runBulkDelete` /
 *    `runConfirmedBulkDelete`, and `useTrackedMutation` over TanStack mutations.
 *  - `settleOperation` — the shared run-to-terminal sequence the runners and
 *    the optimistic hooks drive.
 *  - The Zustand store (`useOperationsStore`) — the low-level escape hatch.
 *
 * Alongside them, `pollUntilReady` is the shared polling loop, and `copy`
 * holds the verbs and title builders for every toast and dialog.
 *
 * Presentation is owned by `<OperationToaster/>` + the branded `<Toaster/>`;
 * consumers never import sonner directly.
 */

export {
  useTrackedMutation,
  type UseTrackedMutationOptions,
  type UseTrackedMutationResult,
  type TrackedMessages,
} from "./use-tracked-mutation";

export {
  useOperationsStore,
  useOperations,
  type Operation,
  type OperationStatus,
  type OperationsState,
  type StartInput,
} from "./operations-store";

export { OperationToaster } from "./operation-toaster";

export {
  pollUntilReady,
  TerminalFailureError,
  type PollUntilReadyOptions,
} from "./poll";

export {
  trackOperation,
  type TrackStore,
  type TrackOperationConfig,
  type TrackedOperationHandle,
} from "./track-operation";

export {
  settleOperation,
  extractOperationFault,
  buildSuccessPatch,
  buildErrorPatch,
  type ErrorOverride,
  type SettleConfig,
} from "./settle";

export {
  trackBulkOperation,
  type BulkTerminal,
  type TrackBulkConfig,
} from "./track-bulk-operation";

export {
  runBulkDelete,
  runConfirmedBulkDelete,
  type BulkDeleteTarget,
  type BulkDeleteConfig,
  type ConfirmedBulkDeleteConfig,
} from "./bulk-delete";

export {
  VERBS,
  typeLabel,
  pluralize,
  opTitle,
  propertyTitle,
  bulkTitle,
  stateReportTitle,
  propertyStateReportTitle,
  bulkStateReportTitle,
  beingDeletedTitle,
  bulkBeingDeletedTitle,
  confirmTitle,
  formDialogTitle,
  confirmVerbLabel,
  isDeletionVerb,
  lowerKeepingAcronyms,
  sentenceTypeLabel,
  submitVerbLabel,
  confirmGate,
  createErrorBody,
  SKIP_CAP,
  FACTS_CAP,
  LOCK_REASON,
  type OpState,
  type Verb,
  type VerbKey,
  type Connector,
  type OpTitleParts,
  type PropertyTitleParts,
  type BulkTitleParts,
  type LockReasonKey,
} from "./copy";

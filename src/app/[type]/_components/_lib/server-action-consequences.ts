/**
 * The instance lifecycle actions that ask before they run, and the one
 * consequence clause each confirm shows.
 *
 * These six interrupt whatever the instance is doing — they stop it, restart
 * it, freeze it or take it off its host — so each one is confirmed wherever it
 * is offered: the list's row menu, the list's bulk selection bar, and the
 * instance detail's action bar. Their inverses (Start, Unpause, Resume,
 * Unshelve) and the metadata actions (Lock, Unlock, Add tag) run straight away:
 * they bring an instance back or change a label, and asking about those is
 * noise.
 *
 * The copy lives HERE, in one home, because the same action is reachable from
 * three screens and an operator must not read a different consequence
 * depending on which one they came from. Clauses are keyed by the DETAIL
 * page's `LifecycleAction` vocabulary (`reboot` / `hardReboot`); the list's
 * own keys (`softreboot` / `hardreboot`) map onto it via `CONFIRMED_ACTION` in
 * `vm-actions.tsx`.
 *
 * Every clause is rendered in the warning tone: one or two short sentences,
 * naming what the action costs and — where it is the reassuring half — what
 * survives or how the instance comes back. Edit it here and all three surfaces
 * follow.
 */

/** A lifecycle action that runs only behind a confirm. */
export type ConfirmedServerAction =
  | "stop"
  | "reboot"
  | "hardReboot"
  | "pause"
  | "suspend"
  | "shelve";

export const SERVER_ACTION_CONSEQUENCE: Record<ConfirmedServerAction, string> = {
  stop:
    "Stops the instance. Disks and network addresses are preserved, but in-memory state is lost.",
  // "Gracefully" is what separates this from the hard reboot below — the menu
  // offers both, and the dialog title reads "Reboot Instance" for the soft one.
  reboot: "Gracefully restarts the guest OS. Disk data is preserved.",
  hardReboot:
    "Forcefully restarts the instance. Unsaved in-memory state is lost. Use soft reboot when possible.",
  pause: "Freezes the instance in memory. Unpause continues from the same state.",
  // Suspend writes the guest's memory to disk and stops the virtual machine;
  // the resume path has to read it back.
  suspend:
    "Saves the instance state to disk and stops it. Resume restores the saved state.",
  // Shelve powers the instance off and releases its compute resources; the
  // boot volume and the ports survive. Unshelve schedules it again — possibly
  // onto a different host.
  shelve:
    "Stops the instance and releases compute resources. Unshelving reschedules the instance.",
};

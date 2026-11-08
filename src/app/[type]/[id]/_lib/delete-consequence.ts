/**
 * The Delete confirm's consequence, built from THIS instance rather than
 * asserted as a constant.
 *
 * "Its boot disk is deleted permanently" is false whenever the boot volume
 * carries `delete_on_termination: false`, and it would contradict the Volumes
 * section on the same page, which shows that volume as `Keep`.
 *
 * The floating-IP sentence exists because deleting an instance does NOT
 * release its address — the address stays allocated to the project after the
 * server, its port and its boot volume are gone, so the dialog names it.
 *
 * That sentence has THREE states, not two, for the same reason the boot disk
 * does. The floating IP is read from Neutron, and a read that is still in
 * flight or has failed produces no address — which is indistinguishable, at
 * this call site, from an instance that genuinely has none. Treating that as
 * "no floating IP" is the one outcome this warning exists to prevent: the
 * operator deletes believing nothing was left behind. So an unknown read says
 * the address survives and where to check, without claiming one exists.
 */
export interface DeleteConsequenceInput {
  /** Boot volume's `delete_on_termination`, or undefined when unknown. */
  bootVolumeDeleted: boolean | undefined;
  /** True when the instance has at least one non-boot volume attached. */
  hasDataVolumes: boolean;
  /** The instance's floating IP, when it has one. */
  floatingIp: string | null;
  /**
   * False while the floating-IP read is loading or has failed. A `null`
   * `floatingIp` then means "not known", not "has none" — see the note above.
   */
  floatingIpKnown: boolean;
}

export function buildDeleteConsequence({
  bootVolumeDeleted,
  hasDataVolumes,
  floatingIp,
  floatingIpKnown,
}: DeleteConsequenceInput): string {
  const parts: string[] = [];

  if (bootVolumeDeleted === true) {
    parts.push("Its boot disk is deleted permanently.");
  } else if (bootVolumeDeleted === false) {
    parts.push("Its boot disk is set to keep and is preserved.");
  }

  if (hasDataVolumes) {
    parts.push(`Attached data volumes set to "keep" are preserved.`);
  }

  if (!floatingIpKnown) {
    parts.push(
      "Any floating IP it has stays allocated to the project — check Floating IPs.",
    );
  } else if (floatingIp) {
    parts.push(
      `Its floating IP ${floatingIp} stays allocated to the project — release it from Floating IPs.`,
    );
  }

  parts.push("This action cannot be undone.");
  return parts.join(" ");
}

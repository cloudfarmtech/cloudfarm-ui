/**
 * fold-networks-into-ports.ts — the Assign-floating-IP target-port picker's
 * real dependency set.
 *
 * The picker lists this instance's own ports, but it also FILTERS them by the
 * fixed IPs that already carry a floating IP (`associatedFixedIpsFromNetworks`)
 * so it never offers a target Neutron 409s on
 * (`FloatingIPPortAlreadyAssociated`). That filter's input comes from the
 * Networks SECTION's read, which is a different query with its own lifecycle:
 * while it is loading or has failed, "nothing is taken" and "we can't tell what
 * is taken" are indistinguishable, and an unfiltered list would quietly offer
 * an unusable port.
 *
 * So the picker's own state is the union of both reads. Fail-safe by design:
 * the dialog blocks rather than dispatching against a list it can't trust. The
 * block reason is the target-port field's `errorReason`, which names the fact
 * neither read can establish instead of blaming the port list for the Networks
 * section's failure.
 */

/** The subset of a picker/section state this fold reads and writes. */
interface ReadState {
  isLoading: boolean;
  isError: boolean;
}

export function foldNetworksIntoPortPicker<T extends ReadState>(
  serverPorts: T,
  networks: ReadState,
): T {
  return {
    ...serverPorts,
    isLoading: serverPorts.isLoading || networks.isLoading,
    isError: serverPorts.isError || networks.isError,
  };
}

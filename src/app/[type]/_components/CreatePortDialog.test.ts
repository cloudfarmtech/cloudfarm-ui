/**
 * @vitest-environment node
 */
/**
 * CreatePortDialog — security-group preflight.
 *
 * Neutron rejects a port create that carries `security_groups` while
 * `port_security_enabled=false` ("Port security must be enabled and port must
 * have an IP address in order to use security groups", HTTP 400). The submitted
 * set MUST therefore be empty when port security is off, regardless of what the
 * operator had selected in the picker.
 */

import { describe, it, expect } from "vitest";

import { submittedSecurityGroups } from "./CreatePortDialog";

const sgs = [{ id: "sg-a" }, { id: "sg-b" }, { id: "sg-c" }];
const sel = { "sg-a": true, "sg-c": true };

describe("submittedSecurityGroups", () => {
  it("returns the selected groups when port security is ON", () => {
    expect(submittedSecurityGroups(true, sgs, sel)).toEqual(["sg-a", "sg-c"]);
  });

  it("returns [] when port security is OFF even with groups selected (no Neutron 400)", () => {
    expect(submittedSecurityGroups(false, sgs, sel)).toEqual([]);
  });
});

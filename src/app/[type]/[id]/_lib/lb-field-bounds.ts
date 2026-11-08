/**
 * lb-field-bounds.ts — the numeric and format limits Octavia enforces on load
 * balancer children, as pure predicates.
 *
 * Every bound here is quoted from an Octavia rejection, not from a reading of
 * the API reference. Checking the upper end on the client keeps a typo from
 * becoming a round-trip that comes back 400.
 *
 *   protocol_port 65536  → "Invalid input for field/attribute protocol_port.
 *                           Value: '65536'. Value should be lower or equal to 65535"
 *   weight 257           → "Invalid input for field/attribute weight.
 *                           Value: '257'. Value should be lower or equal to 256"
 *   max_retries 11       → "Invalid input for field/attribute max_retries.
 *                           Value: '11'. Value should be lower or equal to 10"
 *   url_path "health"    → "Invalid input for field/attribute url_path.
 *                           Value: 'health'. Value must be a valid URL Path string"
 *   expected_codes "abc" → "Invalid input for field/attribute expected_codes.
 *                           Value: 'abc'. Value should match the pattern
 *                           ^(\d{3}(\s*,\s*\d{3})*)$|^(\d{3}-\d{3})$"
 *
 * A client rule STRICTER than the backend is its own defect class, so each
 * predicate mirrors Octavia exactly — notably `weight: 0` is legal (it drains a
 * member without removing it), and no client rule here constrains a health
 * monitor's `timeout` against its `delay`; the backend decides that.
 */

export const PORT_MIN = 1;
export const PORT_MAX = 65535;
export const WEIGHT_MIN = 0;
export const WEIGHT_MAX = 256;
export const MAX_RETRIES_MIN = 1;
export const MAX_RETRIES_MAX = 10;

function isWholeNumber(n: number): boolean {
  return Number.isFinite(n) && Number.isInteger(n);
}

/** A TCP/UDP port Octavia will accept for a listener or a member. */
export function isValidPort(port: number): boolean {
  return isWholeNumber(port) && port >= PORT_MIN && port <= PORT_MAX;
}

/** Member weight. `0` is valid and means "take no new connections". */
export function isValidWeight(weight: number): boolean {
  return isWholeNumber(weight) && weight >= WEIGHT_MIN && weight <= WEIGHT_MAX;
}

/** Health-monitor `max_retries` and `max_retries_down` share this range. */
export function isValidMaxRetries(retries: number): boolean {
  return isWholeNumber(retries) && retries >= MAX_RETRIES_MIN && retries <= MAX_RETRIES_MAX;
}

/** Octavia's own pattern for `expected_codes`: a single code, a comma-separated
 *  list, or one inclusive range. */
const EXPECTED_CODES = /^(\d{3}(\s*,\s*\d{3})*)$|^(\d{3}-\d{3})$/;

export function isValidExpectedCodes(codes: string): boolean {
  return EXPECTED_CODES.test(codes.trim());
}

/** `url_path` must be a URL path — which starts at the root. Octavia rejects a
 *  bare `health`; `/health`, `/`, and a path with a query are all fine. */
export function isValidUrlPath(path: string): boolean {
  const p = path.trim();
  return p.startsWith("/") && !/\s/.test(p);
}

/**
 * live-env.ts — environment accessors for the opt-in live-smoke specs.
 *
 * Every export here is safe to evaluate at module scope: Playwright imports
 * each spec during collection, before `test.skip()` is evaluated, so a throw at
 * module scope produces `Total: 0 tests in 0 files` and takes the whole suite
 * with it. `assertLiveCredentials()` is therefore a function the spec calls
 * from inside `liveLogin`, once a live test is actually running.
 */

/**
 * Fail with one readable sentence when a live run has no credentials or no
 * region, instead of submitting an empty password and timing out twenty seconds
 * later on `waitForURL`. `LIVE_REGION` has no default: it names the region the
 * login form must preselect on the target deployment. A spec that does not
 * assert the preselected region passes `{ region: false }`. Call it from
 * `liveLogin`, not from module scope.
 */
export function assertLiveCredentials({ region = true }: { region?: boolean } = {}): void {
  const required = region
    ? (["LIVE_REGION", "LIVE_USERNAME", "LIVE_PASSWORD"] as const)
    : (["LIVE_USERNAME", "LIVE_PASSWORD"] as const);
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    const example = missing.map((name) => `${name}=…`).join(" ");
    throw new Error(
      `live-smoke needs ${missing.join(" and ")} in the environment. ` +
        `Run it like: LIVE_SMOKE=1 ${example} pnpm exec playwright test <spec>`,
    );
  }
}

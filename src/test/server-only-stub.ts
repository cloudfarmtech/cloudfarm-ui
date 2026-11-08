/**
 * Stands in for the `server-only` package under Vitest.
 *
 * That package exists to make a client-side import fail at build time, and it
 * has no entry point Vite can resolve. Aliasing it here keeps the guard in the
 * source modules — where it does its job — without making them untestable.
 */
export {};

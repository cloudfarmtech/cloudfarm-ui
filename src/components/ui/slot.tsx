"use client";

/**
 * Slot — the primitive behind `asChild`.
 *
 * Radix's Slot merges the props it is given onto its single React element
 * child and composes refs, so a component can accept a parent's props and
 * hand them to whatever the caller rendered instead of to a wrapper of its
 * own. Every Radix `asChild` trigger in this product is built on it; this
 * file is here so a pattern that needs the same behaviour can compose the
 * primitive rather than reach past it into `radix-ui` (see the
 * `no-restricted-imports` rule in eslint.config.mjs).
 *
 * It throws — "Slot failed to slot onto its children" — for anything that is
 * not exactly one element child, so callers whose children may be text must
 * gate on `React.Children.count(children) === 1 && React.isValidElement(children)`
 * before rendering one.
 */

import { Slot as SlotPrimitive } from "radix-ui";

const Slot = SlotPrimitive.Slot;

export { Slot };

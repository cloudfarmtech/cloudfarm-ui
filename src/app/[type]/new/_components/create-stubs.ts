/**
 * create-stubs.ts — the shared PickerState type for the Instance create screen.
 *
 * Every picker reads its options from a TanStack Query hook
 * (use-create-pickers.ts / use-boot-sources.ts) and the submit runs the Nova
 * create + poll + Neutron FIP flow (use-create-server.ts). Boot volume types
 * come from Cinder GET /types via useVolumeTypes().
 *
 * `PickerState` — the loading / empty / error / ready contract every
 * PickerSurface consumes (each picker maps its live query status onto it).
 *
 * Key pair is the screen's only auth mode and requires selecting a real key
 * pair; a project with no key pairs is pointed at key-pair creation. A root
 * password is not offered: Nova answers 501 to `adminPass` when the hypervisor
 * driver cannot inject a password (upstream source; not observed).
 */

import type { PickerState } from "@/lib/async-state";
export type { PickerState };

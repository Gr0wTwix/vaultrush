// Feature flags from the admin site's Developer tools (admin step G part 3, migration 0031). A flag switches a piece of the site on for
// nobody, staff, named players or everyone, so unfinished work can ship hidden and be tried by a few people first. Loaded at start-up and
// again after sign-in or sign-out. Without a backend, or before 0031, every flag is off.
//
//   import { flag } from './flags.js';
//   if (flag('new_lobby')) { ... }
import { backendEnabled, call } from './backend.js';
import { fromBoot } from './boot.js';

const on = new Set<string>();

export const flag = (key: string): boolean => on.has(key);
export const flagsOn = (): string[] => [...on].sort();

/** Loads the flags for whoever is signed in now. Resolves true when the set changed. Never throws. */
export async function syncFlags(): Promise<boolean> {
  if (!backendEnabled()) return false;
  let keys: unknown;
  try { keys = (await fromBoot<string[]>('flags')) ?? await call<string[]>('my_flags'); } catch { return false; }
  if (!Array.isArray(keys)) return false;
  const next = keys.filter((k): k is string => typeof k === 'string');
  const changed = next.length !== on.size || next.some(k => !on.has(k));
  on.clear(); next.forEach(k => on.add(k));
  return changed;
}

// The start-up answers in one call (0034): published cases, reward settings, game settings, legal texts, feature flags and site status.
// Each part is handed out once, to the first sync that asks for it; every later ask (status every 30 seconds, flags after sign-in) goes to
// that part's own function. Without the database, or with one that has not run 0034, nothing is handed out and each sync asks on its own.
import { backendEnabled, call } from './backend.js';

export type BootPart = 'catalogue' | 'rewards' | 'game_settings' | 'legal' | 'flags' | 'site';
let first: Promise<Partial<Record<BootPart, unknown>> | null> | null = null;
const handedOut = new Set<BootPart>();

/** This part of the start-up answer, the first time it is asked for; undefined means "ask your own function". */
export function fromBoot<T>(part: BootPart): Promise<T | undefined> {
  if (!backendEnabled() || handedOut.has(part)) return Promise.resolve(undefined);
  handedOut.add(part);
  first ??= call<Partial<Record<BootPart, unknown>>>('boot_public').then(b => b ?? null, () => null);
  return first.then(b => (b && part in b ? (b[part] as T) : undefined));
}

/** Tests: forget what was handed out. */
export function resetBoot(): void { first = null; handedOut.clear(); }

// The account-sharing check (admin step F part 3, migration 0028). The browser keeps a random device marker in local storage
// ("vaultrush.device"); once per visit, while signed in to a cloud account, it is sent to the database, which stores only a salted one-way
// hash of it and of the connection's IP address, for up to 90 days (see the Privacy Policy, section 4, and the Cookie and Storage Policy).
// The marker is a random UUID: nothing about the player or the device is read to make it. Before migration 0028 the call fails quietly.
import { call } from './backend.js';

export const DEVICE_KEY = 'vaultrush.device';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function randomUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** This browser's marker, made on first use. Null when local storage is blocked (then only the address is checked). */
export function deviceId(): string | null {
  try {
    const have = localStorage.getItem(DEVICE_KEY);
    if (have && UUID.test(have)) return have;
    const id = randomUuid();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch { return null; }
}

let sentFor: string | null = null;
/** Once per page load and account. Never throws and never shows anything. */
export async function trackVisit(uid: string): Promise<void> {
  if (!uid || sentFor === uid) return;
  sentFor = uid;
  try { await call('track_visit', { p_device: deviceId() }); } catch { /* before 0028, or offline: nothing to do */ }
}

/** For tests. */
export function resetTrackVisit(): void { sentFor = null; }

// @vitest-environment node
// Closing a login after account deletion (Edge Function close-login). The login's metadata holds what the sign-in stored: for Steam the Steam id,
// name and picture; for Google the name, picture and e-mail; for an e-mail sign-up the chosen username. The auth server MERGES a metadata update
// into what is stored, and only removes a key that is sent as null, so "user_metadata: {}" cleared nothing. erasedMetadata() builds the update
// that really removes every key. (The function itself runs on Supabase and is not run here.)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { erasedMetadata } from '../supabase/functions/_shared/erase.js';

describe('erasedMetadata', () => {
  it('sends every stored key as null, which is what removes it', () => {
    const steam = { provider: 'steam', steam_id: '76561198000000000', steam_name: 'Nova', steam_avatar: 'https://avatars.steamstatic.com/x.jpg' };
    expect(erasedMetadata(steam)).toMatchObject({ provider: null, steam_id: null, steam_name: null, steam_avatar: null });
    const google = { name: 'N. Ova', full_name: 'N. Ova', picture: 'https://lh3.googleusercontent.com/a/x', avatar_url: 'https://lh3.googleusercontent.com/a/x', email: 'n@example.com', sub: '1', custom_claim: { a: 1 } };
    const out = erasedMetadata(google);
    for (const k of Object.keys(google)) expect(out[k], k).toBeNull();
  });
  it('also names the keys the sign-ins are known to write, in case the copy it was given is incomplete', () => {
    const out = erasedMetadata(undefined);
    for (const k of ['steam_id', 'steam_name', 'steam_avatar', 'display_name', 'name', 'full_name', 'picture', 'avatar_url', 'email']) expect(out[k], k).toBeNull();
    expect(Object.values(out).every(v => v === null)).toBe(true);
    expect(Object.keys(erasedMetadata(null)).length).toBeGreaterThan(0);
  });
  it('never returns an empty object (an empty update changes nothing)', () => {
    expect(Object.keys(erasedMetadata({})).length).toBeGreaterThan(0);
  });
});

describe('the close-login function', () => {
  const src = readFileSync(new URL('../supabase/functions/close-login/index.ts', import.meta.url), 'utf8');
  it('clears the metadata with erasedMetadata, not with an empty object', () => {
    expect(src).toMatch(/user_metadata:\s*erasedMetadata\(/);
    expect(src).not.toMatch(/user_metadata:\s*\{\s*\}/);
  });
  it('still refuses a login whose profile was not anonymised first, and still takes the user from the verified token', () => {
    expect(src).toMatch(/deleted_at/);
    expect(src).toMatch(/auth\.getUser\(token\)/);
  });
});

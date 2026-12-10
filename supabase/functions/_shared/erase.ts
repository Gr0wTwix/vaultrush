// What close-login sends as the login's new metadata when an account is deleted.
//
// The auth server merges a metadata update into what is stored and removes only the keys that arrive as null, so an empty object clears
// nothing: the Steam id, name and picture (or the Google name, picture and e-mail, or the username from an e-mail sign-up) would stay on the
// login for good. This returns every stored key, plus the keys our sign-ins are known to write, each set to null. No imports: also used by
// the unit test.

/** Keys the sign-ins write: steam-login (provider, steam_*), the e-mail sign-up form (display_name, terms_version, adult) and Google. */
const KNOWN_KEYS = ['provider', 'steam_id', 'steam_name', 'steam_avatar', 'display_name', 'terms_version', 'adult',
  'name', 'full_name', 'preferred_username', 'user_name', 'picture', 'avatar_url', 'email', 'email_verified', 'phone_verified', 'sub', 'iss', 'provider_id'];

export function erasedMetadata(stored: Record<string, unknown> | null | undefined): Record<string, null> {
  const out: Record<string, null> = {};
  for (const k of [...KNOWN_KEYS, ...Object.keys(stored ?? {})]) out[k] = null;
  return out;
}

// Edge Function: finishes account deletion. The database function delete_account() has already anonymised the profile and zeroed the
// wallet (it runs as the caller). This part needs the service role: it scrambles the login email, removes what the sign-in stored on the
// login (Steam id, name and picture; Google name, picture and e-mail; the sign-up username) and bans the login so it can never sign in
// again. The auth.users row is kept (not deleted) because bets and the ledger are financial records that reference the profile.
// Not cleared here: the copy of a Google profile that the auth server keeps in its own identities table.
// NOT TESTED against a live Supabase project.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { erasedMetadata } from '../_shared/erase.ts';

Deno.serve(async req => {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer /i, '');
  const url = Deno.env.get('SUPABASE_URL')!;
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return new Response('Unauthorized', { status: 401 });
  const profile = await admin.from('profiles').select('deleted_at').eq('id', data.user.id).maybeSingle();
  if (!profile.data?.deleted_at) return new Response('Run delete_account() first', { status: 409 });   // never close a login that was not anonymised
  // A metadata update is merged into what is stored; only a key sent as null is removed (see _shared/erase.ts).
  const r = await admin.auth.admin.updateUserById(data.user.id, {
    email: `deleted-${data.user.id}@deleted.vaultrush.invalid`, ban_duration: '876000h', user_metadata: erasedMetadata(data.user.user_metadata),
  });
  return r.error ? new Response('Failed', { status: 500 }) : new Response('ok');
});

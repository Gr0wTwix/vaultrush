-- Vaultrush 0029: admin step G, part 1: the legal pages editor, terms versions and privacy requests. Run after 0028. Running it again changes nothing.
--
--   * Legal pages (legal.edit): the ten legal and information pages are written in the code. Staff can publish a new text for any of them;
--     the newest published version is what the game site shows, and every earlier version is kept (restore one by publishing it again, or go
--     back to the text in the code). Each publish needs a note and is written to the audit log.
--   * Terms version (legal.edit): the version players accept. A new sign-up records the current one. Staff can publish a new version and
--     choose whether players who accepted an older one must accept again before they keep playing (the game site asks them after sign-in,
--     and the wallet refuses their stakes with terms_outdated until they do).
--   * Privacy requests (privacy.requests): signed-in players can ask staff about their data (a copy, a correction, deletion, restriction or an
--     objection). Downloading and deleting stay self-service on the Account page; the queue is for everything else. Staff close each request
--     with an answer the player sees; each decision is audited.

-- ============================ terms version ======================================================================================
create table if not exists public.legal_settings (
  id           integer primary key default 1 check (id = 1),
  terms_version text not null check (terms_version ~ '^[0-9A-Za-z._-]{1,20}$'),
  reaccept     boolean not null default false,
  updated_at   timestamptz not null default now(),
  updated_by   uuid
);
alter table public.legal_settings enable row level security;
revoke all on public.legal_settings from anon, authenticated;
insert into public.legal_settings (id, terms_version) values (1, '2026-11-21') on conflict (id) do nothing;

-- A new sign-up records the version in force, whatever the page sent (it only says the box was ticked).
create or replace function pg_temp.patch_fn(p_fn text, p_old text, p_new text) returns void language plpgsql as $$
declare fid oid; def text; n integer;
begin
  select p.oid into fid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = p_fn;
  if fid is null then raise exception 'patch_fn: % not found', p_fn; end if;
  def := replace(pg_get_functiondef(fid), E'\r', '');                     -- the live database stores functions pasted from Windows with CRLF
  if position(p_new in def) > 0 then return; end if;
  n := (char_length(def) - char_length(replace(def, p_old, ''))) / char_length(p_old);
  if n <> 1 then raise exception 'patch_fn: anchor found % times in %', n, p_fn; end if;
  execute replace(def, p_old, p_new);
end $$;
select pg_temp.patch_fn('complete_signup', 'values (uid, nm, now(), now(), trim(p_terms_version));',
                        'values (uid, nm, now(), now(), coalesce((select terms_version from public.legal_settings where id = 1), trim(p_terms_version)));');
-- While staff require the new terms to be accepted again, a player who has not done so cannot stake (leaving, cashing out and claims stay open).
select pg_temp.patch_fn('wallet_gate', 'raise exception ''age_not_confirmed''; end if;',
                        E'raise exception ''age_not_confirmed''; end if;\n  if exists (select 1 from public.legal_settings s where s.id = 1 and s.reaccept and s.terms_version is distinct from prof.terms_version) then raise exception ''terms_outdated''; end if;');

-- ============================ legal pages =========================================================================================
create table if not exists public.legal_docs (
  id           bigint generated always as identity primary key,
  key          text not null check (key in ('terms', 'privacy', 'cookies', 'refunds', 'aml', 'rules', 'ethics', 'disclaimer', 'about', 'contact')),
  version      integer not null,
  builtin      boolean not null default false,            -- true: "use the text in the code again" (title, intro and sections are null)
  title        text,
  intro        text,
  sections     jsonb,
  note         text not null,
  published_at timestamptz not null default now(),
  published_by uuid,
  unique (key, version)
);
alter table public.legal_docs enable row level security;
revoke all on public.legal_docs from anon, authenticated;

-- Sections are [[heading, [block, ...]], ...]; a block is a paragraph (text) or a bulleted list (an array of texts).
create or replace function public.legal_valid(p_title text, p_intro text, p_sections jsonb) returns boolean language plpgsql immutable as $$
declare s jsonb; b jsonb; i jsonb;
begin
  if p_title is null or char_length(trim(p_title)) not between 2 and 120 then return false; end if;
  if p_intro is null or char_length(p_intro) > 1000 then return false; end if;
  if p_sections is null or jsonb_typeof(p_sections) <> 'array' or jsonb_array_length(p_sections) not between 1 and 60 or char_length(p_sections::text) > 200000 then return false; end if;
  for s in select * from jsonb_array_elements(p_sections) loop
    if jsonb_typeof(s) <> 'array' or jsonb_array_length(s) <> 2 or jsonb_typeof(s -> 0) <> 'string' or char_length(trim(s ->> 0)) not between 1 and 200
       or jsonb_typeof(s -> 1) <> 'array' or jsonb_array_length(s -> 1) not between 1 and 60 then return false; end if;
    for b in select * from jsonb_array_elements(s -> 1) loop
      if jsonb_typeof(b) = 'string' then
        if char_length(trim(b #>> '{}')) not between 1 and 5000 then return false; end if;
      elsif jsonb_typeof(b) = 'array' and jsonb_array_length(b) between 1 and 50 then
        for i in select * from jsonb_array_elements(b) loop
          if jsonb_typeof(i) <> 'string' or char_length(trim(i #>> '{}')) not between 1 and 2000 then return false; end if;
        end loop;
      else return false;
      end if;
    end loop;
  end loop;
  return true;
end $$;

-- What the game site needs at start-up: the terms version and the newest published text of each page (pages left on the code's text are absent).
create or replace function public.legal_public() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'terms_version', (select terms_version from public.legal_settings where id = 1),
    'reaccept', (select reaccept from public.legal_settings where id = 1),
    'docs', coalesce((select jsonb_object_agg(d.key, jsonb_build_object('version', d.version, 'title', d.title, 'intro', d.intro, 'sections', d.sections, 'published_at', d.published_at))
                      from (select distinct on (key) * from public.legal_docs order by key, version desc) d where not d.builtin), '{}'::jsonb))
$$;

-- The signed-in player's terms: the version in force, whether it must be accepted again, and the one they accepted.
create or replace function public.my_terms() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); p public.profiles; s public.legal_settings;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into s from public.legal_settings where id = 1;
  select * into p from public.profiles where id = uid;
  return jsonb_build_object('current', s.terms_version, 'reaccept', s.reaccept, 'mine', p.terms_version, 'accepted_at', p.terms_accepted_at,
                            'must_accept', found and p.deleted_at is null and s.reaccept and p.terms_version is distinct from s.terms_version);
end $$;

create or replace function public.accept_terms(p_version text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.profiles where id = uid and deleted_at is null) then raise exception 'no_account'; end if;
  if p_version is distinct from (select terms_version from public.legal_settings where id = 1) then raise exception 'terms_outdated'; end if;
  update public.profiles set terms_version = p_version, terms_accepted_at = now() where id = uid;
  return public.my_terms();
end $$;

-- ============================ privacy requests ====================================================================================
create table if not exists public.privacy_requests (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  kind        text not null check (kind in ('access', 'correction', 'erasure', 'restriction', 'objection', 'other')),
  note        text not null default '' check (char_length(note) <= 1000),
  status      text not null default 'pending' check (status in ('pending', 'done', 'declined', 'withdrawn')),
  created_at  timestamptz not null default now(),
  handled_at  timestamptz,
  handled_by  uuid,
  response    text check (response is null or char_length(response) <= 1000)
);
create index if not exists privacy_requests_open on public.privacy_requests (status, created_at);
create index if not exists privacy_requests_user on public.privacy_requests (user_id, created_at desc);
alter table public.privacy_requests enable row level security;
revoke all on public.privacy_requests from anon, authenticated;

create or replace function public.my_privacy_requests() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'note', r.note, 'status', r.status, 'at', r.created_at, 'handled_at', r.handled_at, 'response', r.response)
                    order by r.id desc) from (select * from public.privacy_requests where user_id = uid order by id desc limit 20) r), '[]'::jsonb);
end $$;

create or replace function public.request_privacy(p_kind text, p_note text default '') returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); n text := trim(coalesce(p_note, ''));
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.profiles where id = uid and deleted_at is null) then raise exception 'no_account'; end if;
  if p_kind is null or p_kind not in ('access', 'correction', 'erasure', 'restriction', 'objection', 'other') then raise exception 'invalid_request'; end if;
  if char_length(n) > 1000 or (p_kind in ('correction', 'other') and char_length(n) < 3) then raise exception 'invalid_request'; end if;
  if exists (select 1 from public.privacy_requests where user_id = uid and kind = p_kind and status = 'pending') then raise exception 'request_pending'; end if;
  if (select count(*) from public.privacy_requests where user_id = uid and created_at > now() - interval '1 day') >= 5 then raise exception 'too_many_requests'; end if;
  insert into public.privacy_requests (user_id, kind, note) values (uid, p_kind, n);
  return public.my_privacy_requests();
end $$;

create or replace function public.withdraw_privacy_request(p_id bigint) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  update public.privacy_requests set status = 'withdrawn', handled_at = now() where id = p_id and user_id = uid and status = 'pending';
  if not found then raise exception 'request_closed'; end if;
  return public.my_privacy_requests();
end $$;

-- The player's own data download now includes their privacy requests.
select pg_temp.patch_fn('export_my_data', E'\'fingerprints\', (',
  E'\'privacy_requests\', (select coalesce(jsonb_agg(to_jsonb(q) - \'handled_by\' order by q.id), \'[]\'::jsonb) from public.privacy_requests q where q.user_id = uid),\n    \'fingerprints\', (');

-- ============================ the admin side ======================================================================================
create or replace function public.admin_legal() returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('legal.edit'); s public.legal_settings;
begin
  select * into s from public.legal_settings where id = 1;
  return jsonb_build_object(
    'terms', jsonb_build_object('version', s.terms_version, 'reaccept', s.reaccept, 'updated_at', s.updated_at, 'updated_by', (select display_name from public.profiles where id = s.updated_by)),
    -- which version the players with an open account accepted
    'accepted', coalesce((select jsonb_agg(jsonb_build_object('version', v, 'players', n) order by n desc)
                          from (select coalesce(terms_version, '') as v, count(*) as n from public.profiles where deleted_at is null group by 1) a), '[]'::jsonb),
    'docs', coalesce((select jsonb_object_agg(k.key, (select jsonb_agg(jsonb_build_object('version', d.version, 'builtin', d.builtin, 'title', d.title, 'note', d.note, 'at', d.published_at,
                                                          'by', (select display_name from public.profiles where id = d.published_by)) order by d.version desc)
                                                   from (select * from public.legal_docs x where x.key = k.key order by version desc limit 20) d))
                      from (select distinct key from public.legal_docs) k), '{}'::jsonb));
end $$;

create or replace function public.admin_legal_doc(p_key text, p_version integer) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('legal.edit'); d public.legal_docs;
begin
  select * into d from public.legal_docs where key = p_key and version = p_version;
  if not found then raise exception 'legal_not_found'; end if;
  return jsonb_build_object('key', d.key, 'version', d.version, 'builtin', d.builtin, 'title', d.title, 'intro', d.intro, 'sections', d.sections, 'note', d.note, 'at', d.published_at);
end $$;

-- Publish a new text for a page; with p_sections null, go back to the text in the code.
create or replace function public.admin_legal_publish(p_key text, p_title text, p_intro text, p_sections jsonb, p_note text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('legal.edit'); n text := public.admin_need_reason(p_note); v integer; back boolean := p_sections is null;
begin
  if p_key is null or p_key not in ('terms', 'privacy', 'cookies', 'refunds', 'aml', 'rules', 'ethics', 'disclaimer', 'about', 'contact') then raise exception 'invalid_key'; end if;
  if not back and not public.legal_valid(p_title, coalesce(p_intro, ''), p_sections) then raise exception 'invalid_legal'; end if;
  perform pg_advisory_xact_lock(hashtext('legal_docs:' || p_key));
  v := coalesce((select max(version) from public.legal_docs where key = p_key), 0) + 1;
  insert into public.legal_docs (key, version, builtin, title, intro, sections, note, published_by)
  values (p_key, v, back, case when back then null else trim(p_title) end, case when back then null else coalesce(p_intro, '') end, case when back then null else p_sections end, n, uid);
  perform public.admin_log('legal.publish', 'legal', p_key, null, jsonb_build_object('version', v, 'builtin', back, 'title', case when back then null else trim(p_title) end), n);
  return jsonb_build_object('key', p_key, 'version', v, 'builtin', back);
end $$;

create or replace function public.admin_terms_set(p_version text, p_reaccept boolean, p_reason text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('legal.edit'); r text := public.admin_need_reason(p_reason); old public.legal_settings; v text := trim(coalesce(p_version, ''));
begin
  if v !~ '^[0-9A-Za-z._-]{1,20}$' then raise exception 'invalid_version'; end if;
  select * into old from public.legal_settings where id = 1 for update;
  update public.legal_settings set terms_version = v, reaccept = coalesce(p_reaccept, false), updated_at = now(), updated_by = uid where id = 1;
  perform public.admin_log('legal.terms', 'legal', 'terms', jsonb_build_object('version', old.terms_version, 'reaccept', old.reaccept),
                           jsonb_build_object('version', v, 'reaccept', coalesce(p_reaccept, false)), r);
  return public.admin_legal() -> 'terms';
end $$;

create or replace function public.admin_privacy_requests(p_status text default 'pending') returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('privacy.requests');
begin
  return jsonb_build_object(
    'counts', (select jsonb_build_object('pending', count(*) filter (where status = 'pending'), 'done', count(*) filter (where status = 'done'),
                                         'declined', count(*) filter (where status = 'declined'), 'withdrawn', count(*) filter (where status = 'withdrawn')) from public.privacy_requests),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'user_id', r.user_id, 'name', p.display_name, 'closed', p.deleted_at is not null, 'joined', p.created_at,
                        'kind', r.kind, 'note', r.note, 'status', r.status, 'at', r.created_at, 'handled_at', r.handled_at, 'response', r.response,
                        'by', (select display_name from public.profiles where id = r.handled_by)) order by case when r.status = 'pending' then r.created_at end asc nulls last, r.id desc)
                      from (select * from public.privacy_requests where p_status is null or p_status = '' or status = p_status order by id desc limit 200) r
                      join public.profiles p on p.id = r.user_id), '[]'::jsonb));
end $$;

create or replace function public.admin_privacy_decide(p_id bigint, p_status text, p_response text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := public.admin_guard('privacy.requests'); r text := public.admin_need_reason(p_response); q public.privacy_requests;
begin
  if p_status is null or p_status not in ('done', 'declined') then raise exception 'invalid_request'; end if;
  if char_length(r) > 1000 then raise exception 'invalid_request'; end if;
  select * into q from public.privacy_requests where id = p_id for update;
  if not found then raise exception 'request_not_found'; end if;
  if q.status <> 'pending' then raise exception 'request_closed'; end if;
  update public.privacy_requests set status = p_status, response = r, handled_at = now(), handled_by = uid where id = p_id;
  perform public.admin_log('privacy.decide', 'player', q.user_id::text, jsonb_build_object('status', 'pending', 'kind', q.kind), jsonb_build_object('status', p_status, 'request', p_id), r);
  return jsonb_build_object('id', p_id, 'status', p_status);
end $$;

-- ============================ privileges ==========================================================================================
revoke execute on function public.legal_valid(text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.my_terms(), public.accept_terms(text), public.my_privacy_requests(), public.request_privacy(text, text), public.withdraw_privacy_request(bigint),
  public.admin_legal(), public.admin_legal_doc(text, integer), public.admin_legal_publish(text, text, text, jsonb, text), public.admin_terms_set(text, boolean, text),
  public.admin_privacy_requests(text), public.admin_privacy_decide(bigint, text, text) from public, anon;
grant execute on function public.legal_public() to anon, authenticated;
grant execute on function public.my_terms(), public.accept_terms(text), public.my_privacy_requests(), public.request_privacy(text, text), public.withdraw_privacy_request(bigint),
  public.admin_legal(), public.admin_legal_doc(text, integer), public.admin_legal_publish(text, text, text, jsonb, text), public.admin_terms_set(text, boolean, text),
  public.admin_privacy_requests(text), public.admin_privacy_decide(bigint, text, text) to authenticated;

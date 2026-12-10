// Live multiplayer client: shared lobbies for case battles and coinflip, realtime chat and the shared bet feed.
// It runs for a signed-in cloud player whose Supabase project has supabase/migrations/0002_live.sql applied, and, read-only, for a visitor who is not
// signed in once 0033_public_live.sql is applied: the visitor watches the same rounds, chat and lobbies through functions that leave out every account id,
// asked again every few seconds instead of a realtime feed. Everywhere else the site keeps its simulated opponents, so nothing here is required for the demo.
//
// Trust model (play money): the server seats players and draws the shared random result from a secret seed. Stakes are not held
// by the server: each browser takes its own stake and pays itself out, once per game (state.liveSettled remembers which).
import { explain, backendEnabled, call, getClient } from './backend.js';
import { emit, state, save, credit, isServerWallet } from './state.js';

export interface LiveSeat { uid: string | null; name: string; bot: boolean }
/** With the server wallet every call that moves coins answers with the new balance. */
export interface WithBalance { balance?: number }
export interface LiveBattle extends WithBalance {
  id: string; creator: string; case_ids: string[]; format: string; mode: string; seats: (LiveSeat | null)[]; player_ids: string[];
  status: 'waiting' | 'running' | 'cancelled'; server_hash: string; client_seed: string; created_at: string; started_at: string | null;
  outcome?: { winners: number[]; totals: number[]; pot: number; points?: number[] } | null;      // set by the server when the battle has run (it pays the winners at that moment)
  speed?: 'normal' | 'fast' | 'turbo';                                // the battle's pace, fixed by its creator (0036); Normal before that
  vr_spins?: boolean;                                                  // VaultRush Spins: special drops are revealed by a second spin (0037); on unless switched off
}
export interface LiveFlip extends WithBalance {
  id: number; creator: string; creator_name: string; side: 'bolt' | 'star'; amount: number; joiner: string | null; joiner_name: string | null; joiner_bot?: boolean;
  status: 'waiting' | 'done' | 'cancelled'; result: 'bolt' | 'star' | null; winner: string | null; server_hash: string; created_at: string; finished_at: string | null;
}

// ---- are live games switched on? -----------------------------------------------------------------------------------
let me = '';                                           // the signed-in player's user id ('' for a visitor)
let live = false;
export const liveMe = (): string => me;
/** True when this browser shows the real lobbies, rounds and chat instead of the simulated ones (a visitor only watches them). */
export const isLive = (): boolean => live;
/** True for a visitor who is not signed in but watches the real site (0033): everything is shown, nothing can be done. */
export const isWatching = (): boolean => live && !me;
let roundsAvailable = false;                            // migration 0005 (shared Crash and Double rounds) is applied
/** True when Crash and Double should use the server's shared rounds. */
export const roundsOn = (): boolean => live && roundsAvailable;

/** Called by the sign-in code with the player's id, or with '' for a visitor. Probes the server once; emits 'live' when the answer or the person changes
 *  so pages redraw. A visitor's probe fails until 0033 is applied, and the site stays simulated. */
let probing: Promise<void> | null = null, probedFor: string | null = null;
export function initLive(userId: string): Promise<void> {
  if (probing && probedFor === userId) return probing;          // sign-in events can arrive twice
  probedFor = userId;
  if (presence && presenceFor !== userId) dropPresence();     // a visitor who signs in (or the reverse) joins the shared channel again as who they are now
  const was = me;
  probing = (async () => {
    me = userId;
    let ok = false;
    if (backendEnabled()) { try { ok = (await call<boolean>('live_ready')) === true; } catch { ok = false; } }
    let rounds = false;
    if (ok) { try { rounds = (await call<boolean>('rounds_ready')) === true; } catch { rounds = false; } }
    if (probedFor !== userId) return;                           // signed in or out meanwhile: the newer probe decides
    const changed = ok !== live || rounds !== roundsAvailable || (ok && was !== userId);
    live = ok; roundsAvailable = rounds;
    if (changed) emit('live', ok);
    if (userId) void syncClaims().then(() => { if (claimsOn) emit('state', state); });
    if (ok) { void startPresence(); if (userId) await reconcileAll(); }
  })();
  return probing;
}
/** Signed out: forget the player and carry on as a visitor (who watches the real site when the database allows it). */
export function stopLive(): void {
  claimsOn = false;
  dropPresence();
  void initLive('');
}

// ---- settled games ------------------------------------------------------------------------------------------------
export const isSettled = (key: string): boolean => state.liveSettled.includes(key);
/** Remember a game as paid out / refunded. Returns false when it already was (so the caller must not pay again). */
export function settleOnce(key: string): boolean {
  if (isSettled(key)) return false;
  state.liveSettled.push(key);
  if (state.liveSettled.length > 300) state.liveSettled.splice(0, state.liveSettled.length - 300);
  save();
  return true;
}
/** Give a stake back exactly once. */
export function refundOnce(key: string, amount: number): boolean { if (!settleOnce(key)) return false; if (!isServerWallet()) credit(amount); return true; }       // with the server wallet the server already refunded it

// ---- free claims: the welcome crate (once per account) and the daily crate (once per 24 h), enforced by the server ------------------
// The browser alone cannot enforce "once per player": the same account on two browsers, or on localhost and the live site, has two
// separate storages. With a cloud account the server records each claim; browser-only accounts keep the local rule.
let claimsOn = false;
export type ClaimKind = 'welcome' | 'daily_case';
export const claimsEnabled = (): boolean => claimsOn;
interface ClaimAnswer { claimed: boolean; last: string | null; next: string | null }
const applyClaim = (kind: ClaimKind, last: string | null): void => {
  if (kind === 'welcome') { if (last) state.welcomeLeft = 0; }
  else if (last) state.lastDailyCase = Math.max(state.lastDailyCase, Date.parse(last) || 0);
};
/** After sign-in: learn what this account has already claimed anywhere, and switch server-side claims on if the database supports them. */
export async function syncClaims(): Promise<void> {
  if (!backendEnabled() || !me) { claimsOn = false; return; }
  try {
    const s = await call<{ welcome: string | null; daily_case: string | null }>('claim_status');
    claimsOn = true;
    applyClaim('welcome', s.welcome); applyClaim('daily_case', s.daily_case);
    save();
  } catch { claimsOn = false; }                       // migration 0004 not applied (or offline): keep the browser-only rule
}
/** Ask permission to open a free crate. 'ok' = go ahead, 'taken' = already opened (local state is updated), 'error' = could not ask. */
export async function takeFreeClaim(kind: ClaimKind): Promise<'ok' | 'taken' | 'error'> {
  if (!claimsOn) return 'ok';
  try {
    const r = await call<ClaimAnswer>('claim_free', { p_kind: kind });
    applyClaim(kind, r.last); save();
    return r.claimed ? 'ok' : 'taken';
  } catch { return 'error'; }
}

const reconcilers: (() => Promise<void>)[] = [];
/** Game modules register how to settle their own unfinished games after a reload or an offline spell. */
export const onReconcile = (fn: () => Promise<void>): void => { reconcilers.push(fn); };
export async function reconcileAll(): Promise<void> { for (const fn of reconcilers) { try { await fn(); } catch { /* retried at the next sign-in */ } } }

// ---- realtime helpers ---------------------------------------------------------------------------------------------
type Change<T> = (event: 'INSERT' | 'UPDATE' | 'DELETE', row: T) => void;
/** Subscribe to every change of a table (row-level security still decides what this player may see). */
export const watchTable = <T>(table: string, cb: Change<T>): Promise<() => void> => watch<T>(table, cb);

// ---- change signals (0034) -----------------------------------------------------------------------------------------------------
// The database sends an empty broadcast ('chat', 'bets' or 'lobbies') on the private topic 'public-signals' whenever those rows change. The
// page then asks right away instead of waiting for its clock, and while signals arrive the clock slows down to a safety net. The signal carries
// no data; what the page shows still comes only from the id-free public_* functions. Without 0034 the channel is refused and nothing changes.
// Visitors use it for everything they watch; signed-in players use it for the chat and for other players' round bets (0039), which they read
// through the same id-free functions.
export type SignalKind = 'chat' | 'bets' | 'lobbies';
const kickers: Record<SignalKind, Set<() => void>> = { chat: new Set(), bets: new Set(), lobbies: new Set() };
let signals: any = null, signalsOn = false;
/** While signals arrive, the page still asks this often, in case one is lost. */
export const SIGNAL_POLL_MS = 15_000;
const kickAll = (): void => { for (const set of Object.values(kickers)) set.forEach(f => f()); };
/** Ask now, without waiting for a signal: after this browser itself changed something of that kind. */
const nudge = (kind: SignalKind): void => kickers[kind].forEach(f => f());
function startSignals(): void {
  if (signals || !live) return;
  void getClient().then(c => {
    if (signals || !live) return;
    const ch = c.channel('public-signals', { config: { private: true } });
    for (const k of Object.keys(kickers) as SignalKind[]) ch.on('broadcast', { event: k }, () => kickers[k].forEach(f => f()));
    signals = ch;
    ch.subscribe((status: string) => {
      if (signals !== ch) return;
      const on = status === 'SUBSCRIBED';
      if (on !== signalsOn) { signalsOn = on; if (on) kickAll(); }      // just connected: catch up once
    });
  }).catch(() => { /* no signals: the pages keep asking on their own clock */ });
}
function stopSignals(): void {
  const ch = signals; signals = null; signalsOn = false;
  if (ch) void getClient().then(c => c.removeChannel(ch)).catch(() => {});
}
/** Tests: whether the signals are connected. */
export const signalsConnected = (): boolean => signalsOn;

/**
 * The stand-in for a realtime feed of rows that hold account ids: ask again every few seconds and report what is new or changed since the last answer. The first answer only
 * sets the starting point (the page has just loaded the same rows itself). `gone` decides whether a row that has disappeared is reported as deleted.
 * Nothing is asked while the tab is hidden; coming back asks at once. With a `kind`, a change signal asks at once (at most every 0.7 seconds) and,
 * while signals arrive, the clock slows to SIGNAL_POLL_MS.
 */
export function pollChanges<T>(load: () => Promise<T[]>, key: (r: T) => string | number, sig: (r: T) => string, cb: Change<T>, ms: number,
  gone?: (r: T) => boolean, kind?: SignalKind): () => void {
  let seen: Map<string | number, { s: string; r: T }> | null = null, stopped = false, t: ReturnType<typeof setTimeout> | undefined;
  let running = false, again = false, lastStart = 0;
  const wait = (): number => (kind && signalsOn ? Math.max(ms, SIGNAL_POLL_MS) : ms);
  const schedule = (d: number): void => { clearTimeout(t); if (!stopped) t = setTimeout(() => void step(), d); };
  const kick = (): void => { if (stopped) return; if (running) again = true; else schedule(Math.max(150, lastStart + 700 - Date.now())); };
  const onVisible = (): void => { if (typeof document !== 'undefined' && !document.hidden) kick(); };
  const step = async (): Promise<void> => {
    if (stopped) return;
    running = true; lastStart = Date.now();
    if (typeof document === 'undefined' || !document.hidden) {
      try {
        const rows = await load();
        if (stopped) return;
        const next = new Map(rows.map(r => [key(r), { s: sig(r), r }] as const));
        if (seen) {
          for (const [k, v] of next) { const old = seen.get(k); if (!old) cb('INSERT', v.r); else if (old.s !== v.s) cb('UPDATE', v.r); }
          if (gone) for (const [k, v] of seen) if (!next.has(k) && gone(v.r)) cb('DELETE', v.r);
        }
        seen = next;
      } catch { /* asked again next time */ }
    }
    running = false;
    if (again) { again = false; schedule(Math.max(150, lastStart + 700 - Date.now())); } else schedule(wait());
  };
  if (kind) kickers[kind].add(kick);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  void step();
  return () => {
    stopped = true; clearTimeout(t);
    if (kind) kickers[kind].delete(kick);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  };
}

// ---- what a visitor reads (0033): the same rows without account ids ---------------------------------------------------------
interface PublicLobbies { battles: LiveBattle[]; flips: LiveFlip[] }
const publicLobbies = (): Promise<PublicLobbies> => call<PublicLobbies>('public_lobbies').then(l => ({ battles: l?.battles ?? [], flips: l?.flips ?? [] }));
const LOBBY_POLL_MS = 2500;
const battleSig = (b: LiveBattle): string => `${b.status}|${JSON.stringify(b.seats)}|${b.outcome ? 1 : 0}`;
const flipSig = (f: LiveFlip): string => `${f.status}|${f.joiner_name ?? ''}|${f.result ?? ''}`;
async function watch<T>(table: string, cb: Change<T>): Promise<() => void> {
  const c = await getClient();
  const ch = c.channel(`live-${table}-${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table }, (p: any) => cb(p.eventType, (p.new && Object.keys(p.new).length ? p.new : p.old) as T))
    .subscribe();
  return () => { void c.removeChannel(ch); };
}

// ---- case battles -------------------------------------------------------------------------------------------------
const SINCE = (): string => new Date(Date.now() - 30 * 60_000).toISOString();
/** Tell the wallet the balance the server just answered with (only when the server wallet is on). */
export const tellBalance = <T extends WithBalance>(r: T): T => { if (isServerWallet() && typeof r?.balance === 'number') emit('wallet:balance', r.balance); return r; };
/** Creates a battle, then fixes its speed for everyone (0036). A database without 0036 keeps it at Normal. */
export async function createLiveBattle(cases: string[], format: string, mode: string, speed: 'normal' | 'fast' | 'turbo' = 'normal', vrSpins = true): Promise<LiveBattle> {
  const r = await call<LiveBattle>('create_live_battle', { p_cases: cases, p_format: format, p_mode: mode }).then(tellBalance);
  if (speed !== 'normal') { try { await call('set_battle_speed', { p_id: r.id, p_speed: speed }); r.speed = speed; } catch { /* before 0036: Normal */ } }
  if (!vrSpins) { try { await call('set_battle_spins', { p_id: r.id, p_on: false }); r.vr_spins = false; } catch { /* before 0037: on */ } }
  return r;
}
export const joinLiveBattle = (id: string, seat: number | null = null) => call<LiveBattle>('join_live_battle', { p_id: id, p_seat: seat });
export const callLiveBot = (id: string, seat: number, name: string) => call<LiveBattle>('call_live_bot', { p_id: id, p_seat: seat, p_name: name });
export const leaveLiveBattle = (id: string) => call<LiveBattle>('leave_live_battle', { p_id: id }).then(tellBalance);
export async function getLiveBattle(id: string): Promise<LiveBattle | null> {
  if (!me) return (await call<LiveBattle | null>('public_live_battle', { p_id: id })) ?? null;
  const { data } = await (await getClient()).from('live_battles').select('*').eq('id', id).maybeSingle();
  return (data as LiveBattle | null) ?? null;
}
export async function openLiveBattles(): Promise<LiveBattle[]> {
  if (!me) return (await publicLobbies()).battles.filter(b => b.status === 'waiting');
  const { data } = await (await getClient()).from('live_battles').select('*').eq('status', 'waiting').gt('created_at', SINCE()).order('created_at', { ascending: false }).limit(50);
  return (data as LiveBattle[] | null) ?? [];
}
/** Battles that have started in the last 30 minutes, running or finished, newest first: the lobby lists them to watch or replay. */
export async function watchableLiveBattles(): Promise<LiveBattle[]> {
  if (!me) return (await publicLobbies()).battles.filter(b => b.status === 'running').sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? '')).slice(0, 12);
  const { data } = await (await getClient()).from('live_battles').select('*').eq('status', 'running').gt('started_at', SINCE()).order('started_at', { ascending: false }).limit(12);
  return (data as LiveBattle[] | null) ?? [];
}
/** My battles that are not settled yet (waiting, running or cancelled in the last week). */
export async function myLiveBattles(): Promise<LiveBattle[]> {
  if (!me) return [];
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data } = await (await getClient()).from('live_battles').select('*').contains('player_ids', [me]).gt('created_at', since).order('created_at', { ascending: false }).limit(60);
  return (data as LiveBattle[] | null) ?? [];
}
export async function liveBattleSeed(id: string): Promise<string | null> {
  const { data } = await (await getClient()).from('live_battle_seeds').select('server_seed').eq('battle_id', id).maybeSingle();
  return (data as { server_seed?: string } | null)?.server_seed ?? null;
}
export const watchBattles = (cb: Change<LiveBattle>): Promise<() => void> =>
  me ? watch<LiveBattle>('live_battles', cb) : Promise.resolve(pollChanges(async () => (await publicLobbies()).battles, b => b.id, battleSig, cb, LOBBY_POLL_MS, undefined, 'lobbies'));

// ---- coinflip -----------------------------------------------------------------------------------------------------
export const createLiveFlip = (side: string, amount: number) => call<LiveFlip>('create_live_coinflip', { p_side: side, p_amount: amount }).then(tellBalance);
export const joinLiveFlip = (id: number) => call<LiveFlip>('join_live_coinflip', { p_id: id });
export const cancelLiveFlip = (id: number) => call<LiveFlip>('cancel_live_coinflip', { p_id: id }).then(tellBalance);
/** The creator fills the other seat with a house bot; if the bot's side wins, nobody is paid. */
export const callLiveFlipBot = (id: number, name: string) => call<LiveFlip>('call_live_coinflip_bot', { p_id: id, p_name: name });
export async function openLiveFlips(): Promise<LiveFlip[]> {
  if (!me) return (await publicLobbies()).flips.filter(f => f.status === 'waiting');
  const { data } = await (await getClient()).from('live_coinflips').select('*').eq('status', 'waiting').gt('created_at', SINCE()).order('created_at', { ascending: false }).limit(50);
  return (data as LiveFlip[] | null) ?? [];
}
export async function myLiveFlips(): Promise<LiveFlip[]> {
  if (!me) return [];
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data } = await (await getClient()).from('live_coinflips').select('*').or(`creator.eq.${me},joiner.eq.${me}`).gt('created_at', since).order('id', { ascending: false }).limit(60);
  return (data as LiveFlip[] | null) ?? [];
}
export async function liveFlipSeed(id: number): Promise<string | null> {
  const { data } = await (await getClient()).from('live_coinflip_seeds').select('server_seed').eq('flip_id', id).maybeSingle();
  return (data as { server_seed?: string } | null)?.server_seed ?? null;
}
export const watchFlips = (cb: Change<LiveFlip>): Promise<() => void> =>
  me ? watch<LiveFlip>('live_coinflips', cb) : Promise.resolve(pollChanges(async () => (await publicLobbies()).flips, f => f.id, flipSig, cb, LOBBY_POLL_MS, undefined, 'lobbies'));

// ---- chat ---------------------------------------------------------------------------------------------------------
/** is_staff and removed_at exist once migration 0021 has run; before that they are simply missing. */
/** kind (0035): a typed message, a rare drop announced by the database, or a battle shared to the chat; meta holds the card's details. */
/** Posts a battle card to the chat (0035). The chat's usual rules apply (mute, lock, slow mode, rate limit). */
export const shareBattleToChat = (id: string): Promise<number> => call<number>('share_battle', { p_battle: id });

export interface ChatRow { id: number; display_name: string; body: string; created_at: string; is_staff?: boolean; removed_at?: string | null; kind?: 'msg' | 'drop' | 'battle'; meta?: any }
/** The latest messages, oldest first. Players and visitors read the same id-free list: names and text, an empty body for a removed message
 *  (0033). The chat table itself shows a player only their own rows (0039). */
export async function recentChat(limit = 30): Promise<ChatRow[]> {
  if (!me) return (await call<ChatRow[]>('public_chat', { p_limit: limit })) ?? [];
  try { return (await call<ChatRow[]>('public_chat', { p_limit: limit })) ?? []; } catch { /* a database before 0033: read the table as before */ }
  const c = await getClient();
  const full = await c.from('chat_messages').select('id, display_name, body, created_at, is_staff, removed_at, kind, meta').order('id', { ascending: false }).limit(limit);
  if (!full.error) return ((full.data as ChatRow[] | null) ?? []).reverse();
  const first = await c.from('chat_messages').select('id, display_name, body, created_at, is_staff, removed_at').order('id', { ascending: false }).limit(limit);   // before 0035
  let data = first.data as ChatRow[] | null;
  if (first.error) data = (await c.from('chat_messages').select('id, display_name, body, created_at').order('id', { ascending: false }).limit(limit)).data as ChatRow[] | null;    // before 0021
  return (data ?? []).reverse();
}
/** The room's state: slow mode, locked, and the pinned message (null before migration 0021). */
export interface ChatStatus { slow_seconds: number; locked: boolean; links_allowed: boolean; pinned: { id: number; display_name: string; body: string; is_staff: boolean } | null }
export const chatStatus = (): Promise<ChatStatus | null> => call<ChatStatus>('chat_status').catch(() => null);
export async function reportChat(id: number, reason = ''): Promise<void> { await call('report_chat', { p_message: id, p_reason: reason }); }
export async function sendChat(body: string): Promise<void> {
  const { error } = await (await getClient()).from('chat_messages').insert({ body });
  if (error) throw new Error(explain(error));                           // e.g. chat_too_fast (0020) becomes a readable sentence
  nudge('chat');                                                        // show it now, like everyone else's: read back through public_chat
}
/** New messages, and changes to existing ones (a moderator removing a message). The same for players and visitors: a change signal (0034), or
 *  the clock, asks public_chat again. A row feed of the table would carry account ids, so it is not used (0039). */
export const CHAT_POLL_MS = 3000;
export const watchChat = async (cb: (m: ChatRow) => void, onChange?: (m: ChatRow) => void): Promise<() => void> =>
  pollChanges(() => call<ChatRow[]>('public_chat', { p_limit: 30 }).then(r => r ?? []), m => m.id, m => (m.removed_at ? 'removed' : ''),
    (ev, m) => { if (ev === 'INSERT') cb(m); else if (ev === 'UPDATE') onChange?.(m); }, CHAT_POLL_MS, undefined, 'chat');

// ---- shared bet / drop feed and who is online (Realtime broadcast + presence, no tables) -------------------------------
export interface FeedBet { user: string; game: string; amount: number; multi: number; payout: number }
export interface FeedDrop { user: string; itemId: string; source: string }
let presence: any = null;
let onBet: ((b: FeedBet) => void) | null = null, onDrop: ((d: FeedDrop) => void) | null = null;
const GAMES = new Set(['Crash', 'Mines', 'Upgrade', 'Cases', 'Battles', 'Double', 'Plinko', 'Coinflip']);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e9 ? v : 0);

/** Other players' bets and drops arrive here. Everything is validated: the sender is another browser, not a trusted server. */
export function listenFeed(bet: (b: FeedBet) => void, drop: (d: FeedDrop) => void): void { onBet = bet; onDrop = drop; }
export function shareBet(b: FeedBet): void { if (live && me && presence) void presence.send({ type: 'broadcast', event: 'bet', payload: b }); }
export function shareDrop(d: FeedDrop): void { if (live && me && presence) void presence.send({ type: 'broadcast', event: 'drop', payload: d }); }
const onlineListeners = new Set<(n: number) => void>();
let lastOnline: number | null = null;                                  // the count can arrive before the chat listens: an empty room sends it only once
export const onOnline = (fn: (n: number) => void): (() => void) => { onlineListeners.add(fn); if (lastOnline !== null) fn(lastOnline); return () => onlineListeners.delete(fn); };

let joining: Promise<void> | null = null, presenceFor: string | null = null;
/** Joins the shared channel once per page: two quick calls must not open it twice (a second copy would hear this page's own messages). */
function startPresence(): Promise<void> {
  startSignals();
  if (presence) return Promise.resolve();
  joining ??= joinPresence().finally(() => { joining = null; });
  return joining;
}
function dropPresence(): void {
  const ch = presence; presence = null; presenceFor = null; lastOnline = null;
  if (ch) void getClient().then(c => c.removeChannel(ch)).catch(() => {});
  stopSignals();
}
/** A player is counted as online; a visitor only listens (bets, drops and the online count) and is not counted. */
async function joinPresence(): Promise<void> {
  const c = await getClient();
  const who = me;
  if (presence || !live || probedFor !== who) return;                // joined meanwhile, or signed in or out while waiting
  presenceFor = who;
  const ch = c.channel('vaultrush-live', { config: { broadcast: { self: false }, presence: { key: who || `visitor-${Math.random().toString(36).slice(2, 10)}` } } })
    .on('broadcast', { event: 'bet' }, ({ payload }: any) => {
      const game = str(payload?.game, 20), user = str(payload?.user, 20);
      if (user && GAMES.has(game)) onBet?.({ user, game, amount: num(payload.amount), multi: num(payload.multi), payout: num(payload.payout) });
    })
    .on('broadcast', { event: 'drop' }, ({ payload }: any) => {
      const user = str(payload?.user, 20), itemId = str(payload?.itemId, 40);
      if (user && itemId) onDrop?.({ user, itemId, source: str(payload.source, 40) });
    })
    .on('presence', { event: 'sync' }, () => { if (presence !== ch) return; const n = Object.keys(ch.presenceState()).length; lastOnline = n; onlineListeners.forEach(f => f(n)); });
  presence = ch;
  ch.subscribe((status: string) => { if (status === 'SUBSCRIBED' && who && presence === ch) void ch.track({ at: Date.now() }); });
}

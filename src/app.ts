// Styles are bundled by Vite (order matters: base first, then page-specific layers). The fonts are served from the site itself.
import '@fontsource-variable/oxanium';
import '@fontsource-variable/inter';
import './css/app.css';
import './css/games.css';
import './css/home.css';
import './css/account.css';
import './css/battles2.css';
import './css/compliance.css';
import { state, save, on, credit, logTx, FREE_COINS, FREE_COINS_EVERY_MS } from './state.js';
import { initFair } from './fair.js';
import { startFeed, drops } from './feed.js';
import { RARITY, CASES, REWARD_CASES, CASE } from './data.js';
import { setNavigator, currentPath, legacyHashPath, go } from './nav.js';
import { initPlayerCards, syncPrivacy } from './player-card.js';
import { $, $$, esc, fmt, coin, icon, avatar, toast, h, itemArt, caseArt } from './ui.js';
import { sfx } from './sfx.js';
import { openAccount, applyUi } from './account.js';
import { initRg } from './rgui.js';
import { openAuth, initAuth, isSignedIn, localSignedIn, logout } from './auth.js';
import { hideSplash } from './splash.js';
import { syncCatalogue } from './catalogue-sync.js';
import { syncRewards } from './rewards-sync.js';
import { syncGameSettings } from './game-settings.js';
import { syncLegal } from './legal-sync.js';
import { initErrorReports } from './error-report.js';
import { syncFlags } from './flags.js';
import { renderFooter } from './footer.js';
import { initChat } from './chat.js';
import { initSite, gameOff, pausedPanel, GAME_OF_NAV } from './site.js';
import { serverWallet, claimFaucet, visibleInventoryCount } from './wallet.js';
import { initBarFx } from './barfx.js';
import { maybeShowTips, wireTipsLink } from './tips.js';
import * as home from './views/home.js';                             // the landing page stays in the main file; every other page loads when first opened
import { settlePastRace } from './race.js';
import { level } from './state.js';

const MAIN_NAV = ['home', 'cases', 'battles', 'crash'];
const NAV = [
  [null, 'Play'],
  ['/', 'home', 'Home'], ['/cases', 'cases', 'Cases'], ['/battles', 'battles', 'Battles'], ['/upgrade', 'upgrade', 'Upgrade'],
  [null, 'Originals'],
  ['/crash', 'crash', 'Crash'], ['/double', 'double', 'Double'], ['/plinko', 'plinko', 'Plinko'],
  ['/mines', 'mines', 'Mines'], ['/coinflip', 'coinflip', 'Coinflip'],
  [null, 'Rewards'],
  ['/rewards', 'gift', 'Rewards'], ['/leaderboard', 'race', 'Race'], ['/fair', 'fair', 'Fairness'],
];

type Render = (el: HTMLElement, ...args: string[]) => (() => void) | void;
type Route = [RegExp, () => Promise<Render>, string];
/** Each page's code is its own file, fetched the first time the page is opened (Vite splits on these imports). */
const ROUTES: Route[] = [
  [/^\/double$/, () => import('./views/double.js').then(m => m.render), 'double'],
  [/^\/plinko$/, () => import('./views/plinko.js').then(m => m.render), 'plinko'],
  [/^\/coinflip$/, () => import('./views/coinflip.js').then(m => m.render), 'coinflip'],
  [/^\/rewards$/, () => import('./views/rewards.js').then(m => m.render), 'gift'],
  [/^\/leaderboard$/, () => import('./views/leaderboard.js').then(m => m.render), 'race'],
  [/^\/profile$/, () => import('./views/profile.js').then(m => m.render), 'profile'],
  [/^\/$/, async () => home.render, 'home'],
  [/^\/cases$/, () => import('./views/cases.js').then(m => m.renderList), 'cases'],
  [/^\/case\/([\w-]+)$/, () => import('./views/cases.js').then(m => m.renderCase), 'cases'],
  [/^\/battles$/, () => import('./views/battles.js').then(m => m.renderList), 'battles'],
  [/^\/battles\/create$/, () => import('./views/battles.js').then(m => m.renderCreate), 'battles'],
  [/^\/battle\/([\w-]+)$/, () => import('./views/battles.js').then(m => m.renderBattle), 'battles'],
  [/^\/crash$/, () => import('./views/crash.js').then(m => m.render), 'crash'],
  [/^\/upgrade$/, () => import('./views/upgrade.js').then(m => m.render), 'upgrade'],
  [/^\/mines$/, () => import('./views/mines.js').then(m => m.render), 'mines'],
  [/^\/fair$/, () => import('./views/fair.js').then(m => m.render), 'fair'],
  [/^\/responsible$/, () => import('./views/responsible.js').then(m => m.render), 'fair'],
  [/^\/(terms|privacy|cookies|refunds|aml|rules|ethics|disclaimer|about|contact)$/, () => import('./views/legal.js').then(m => m.renderDoc), 'fair'],
  [/^\/rng$/, () => import('./views/rng.js').then(m => m.render), 'fair'],
  [/^\/inventory$/, () => import('./views/inventory.js').then(m => m.render), 'inventory'],
];

/** After a new deploy, an open tab may still ask for page files that no longer exist: reload once to get the new ones (not in a loop). */
const RELOADED = 'vaultrush.chunk-reload';
function reloadForNewVersion(): boolean {
  try { if (sessionStorage.getItem(RELOADED)) return false; sessionStorage.setItem(RELOADED, '1'); } catch { return false; }
  location.reload();
  return true;
}

function renderSidebar() {
  $('#sidebar').innerHTML = `
    <a class="logo" href="/" aria-label="Vaultrush home"><img class="logo-img" src="/brand/logo-dark.svg" alt="" width="170" height="32"></a>
    <div class="nav">${NAV.map(([href, ic, label]) => (href === null ? `<div class="nav-group">${ic}</div>` : `<a class="nav-link" href="${href}" data-nav="${ic}"${MAIN_NAV.includes(ic) ? ' data-main' : ''}>${icon(ic)}<span>${label}</span></a>`)).join('')}
      <button type="button" class="nav-link nav-more" id="navMore" aria-expanded="false" aria-controls="navSheet">${icon('menu')}<span>More</span></button></div>
    <div class="nav-sheet" id="navSheet" hidden>${NAV.map(([href, ic, label]) => (href === null ? `<div class="nav-group">${ic}</div>` : `<a class="nav-link" href="${href}" data-nav="${ic}">${icon(ic)}<span>${label}</span></a>`)).join('')}</div>
    <div class="side-foot"><span class="pill-demo">PLAY MONEY</span></div>`;
  // Phones: the bottom bar shows the four main pages and a More button that opens the full list.
  const more = $('#navMore'), sheet = $('#navSheet');
  const setSheet = (open: boolean): void => { sheet.hidden = !open; more.setAttribute('aria-expanded', String(open)); };
  more.onclick = () => setSheet(sheet.hidden);
  sheet.onclick = e => { if ((e.target as Element).closest('a')) setSheet(false); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) { setSheet(false); more.focus(); } });
  document.addEventListener('click', e => { if (!sheet.hidden && !(e.target as Element).closest('#navSheet, #navMore')) setSheet(false); });
  window.addEventListener('vr-route', () => setSheet(false));
}

// Avatar menu: every entry opens the Account window on the matching tab.
const ME_MENU = [
  ['account', 'Account', 'user'],
  ['options', 'Settings', 'gear'],
  ['tx', 'Transactions', 'clock'],
  ['history', 'Game History', 'list'],
];

/** Floating chat button (like the reference sites): hides or shows the chat column, with an unread badge while it is closed. */
function initChatDock() {
  const dock = h(`<button class="chat-dock" id="chatDock" aria-label="Toggle chat">${icon('chat')}<i class="chat-dock-badge" hidden></i></button>`);
  document.body.append(dock);
  const badge = dock.querySelector('.chat-dock-badge');
  const small = () => matchMedia('(max-width: 1200px)').matches;     // chat is a slide-over panel here
  const isOpen = () => (small() ? document.body.classList.contains('chat-open') : state.ui.chat);
  let unread = 0;
  const draw = () => {
    const open = isOpen();
    if (open) unread = 0;
    dock.classList.toggle('on', open);
    dock.title = open ? 'Hide chat' : 'Show chat';
    badge.hidden = !unread; badge.textContent = unread > 9 ? '9+' : String(unread);
    const top = document.getElementById('chatBtn');                  // phones: the floating button is hidden, the top-bar button carries the count
    if (top) top.dataset.unread = unread ? badge.textContent : '';
  };
  dock.onclick = () => {
    sfx.click();
    if (small()) document.body.classList.toggle('chat-open');
    else { state.ui.chat = !state.ui.chat; save(); applyUi(); }
    draw();
  };
  on('chatmsg', user => { if (user !== state.name && !isOpen()) { unread++; draw(); } });
  new MutationObserver(draw).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  addEventListener('resize', draw);
  draw();
}

function renderTopbar() {
  $('#topbar').innerHTML = `
    <a class="logo logo-mobile" href="/" aria-label="Vaultrush home"><img src="/brand/mark.svg" alt="" width="30" height="30"></a><span class="pill-demo pill-mobile">PLAY MONEY</span>
    <div class="top-spacer"></div>
    <button class="btn btn-ghost free-btn" id="freeBtn">${icon('gift')}<span id="freeLabel">Free coins</span></button>
    <a class="balance" href="/inventory" title="Balance and inventory">${coin()}<span id="bal">${fmt(state.balance)}</span><span class="inv-count" id="invCount">${icon('bag')}<b>${state.inv.length}</b></span></a>
    <button class="icon-btn" id="muteBtn" aria-label="Toggle sound">${icon(state.muted ? 'mute' : 'sound')}</button>
    <button class="icon-btn chat-toggle" id="chatBtn" aria-label="Toggle chat">${icon('chat')}</button>
    <div class="me-wrap">
      <button class="me" id="meBtn" aria-expanded="false" aria-controls="meMenu" aria-label="Account menu" title="Account">${avatar(state.name, 32)}<span class="me-lvl" id="meLvl">${level()}</span></button>
      <div class="me-menu" id="meMenu" hidden>
        ${ME_MENU.map(([tab, label, ic, cls]) => `<button data-tab="${tab}" class="${cls || ''}">${icon(ic)}<span>${label}</span></button>`).join('')}<span id="meLogout"></span>
      </div>
    </div>`;
  on('levelup', lvl => {
    $('#meLvl').textContent = lvl;
    if (!state.ui.levelPopup) return;
    sfx.big();
    toast(lvl % 10 === 0 ? `Level ${lvl}! A free level case is waiting in Rewards.` : `Level up! You're now level ${lvl}`, 'win');
  });

  const meBtn = $('#meBtn'), meMenu = $('#meMenu');
  const setMenu = open => {
    if (open) $('#meLogout').innerHTML = (isSignedIn() || localSignedIn()) ? `<button data-tab="logout" class="danger">${icon('logout')}<span>Log out</span></button>` : '';
    meMenu.hidden = !open; meBtn.setAttribute('aria-expanded', String(open));
    if (open) (meMenu.querySelector('button') as HTMLElement | null)?.focus();
  };
  $('.me-wrap').addEventListener('focusout', (e: FocusEvent) => { if (!meMenu.hidden && !(e.relatedTarget && $('.me-wrap').contains(e.relatedTarget as Node))) setMenu(false); });
  meBtn.onclick = e => { e.stopPropagation(); sfx.click(); setMenu(meMenu.hidden); };
  meMenu.onclick = e => { const b = e.target.closest('[data-tab]'); if (!b) return; setMenu(false); meBtn.focus(); sfx.click(); if (b.dataset.tab === 'logout') void logout(); else openAccount(b.dataset.tab); };   // focus the menu button first, so closing the window returns focus there (the menu item is hidden by then)
  document.addEventListener('click', e => { if (!meMenu.hidden && !(e.target as Element).closest('.me-wrap')) setMenu(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !meMenu.hidden) { setMenu(false); meBtn.focus(); } });
  $('#muteBtn').onclick = () => { state.muted = !state.muted; save(); $('#muteBtn').innerHTML = icon(state.muted ? 'mute' : 'sound'); };
  $('#chatBtn').onclick = () => document.body.classList.toggle('chat-open');
  $('#freeBtn').onclick = async () => {
    const wait = state.lastClaim + FREE_COINS_EVERY_MS - Date.now();
    if (wait > 0) return toast(`Next free coins in ${Math.ceil(wait / 60000)} min`, 'error');
    if (serverWallet()) {                      // the database decides whether it is time, and pays
      try {
        const r = await claimFaucet();
        if (r.claimed) { sfx.win(); toast(`+${fmt(r.amount ?? FREE_COINS)} free coins claimed`, 'win'); }
        else toast(`Next free coins in ${Math.max(1, Math.ceil((r.next_at - Date.now()) / 60000))} min`, 'error');
      } catch (e) { toast(e instanceof Error ? e.message : 'Could not claim free coins', 'error'); }
      return;
    }
    state.lastClaim = Date.now();
    credit(FREE_COINS); logTx('Free coins', FREE_COINS); sfx.win();
    toast(`+${fmt(FREE_COINS)} free coins claimed`, 'win');
  };
  const tickFree = () => {
    const wait = state.lastClaim + FREE_COINS_EVERY_MS - Date.now();
    const lbl = $('#freeLabel'); if (!lbl) return;
    if (wait <= 0) { lbl.textContent = `Claim ${FREE_COINS} free`; $('#freeBtn').classList.add('ready'); }
    else { const m = Math.floor(wait / 60000), s = Math.floor((wait % 60000) / 1000); lbl.textContent = `${m}:${String(s).padStart(2, '0')}`; $('#freeBtn').classList.remove('ready'); }
  };
  tickFree(); setInterval(tickFree, 1000);

  initBarFx(document, visibleInventoryCount);      // the balance and inventory chip (green glow only for gains) and the level badge
}

const CASE_BY_NAME = new Map([...CASES, ...REWARD_CASES].map(c => [c.name, c]));
const REWARD_NAMES = new Set(REWARD_CASES.map(c => c.name));
/** Where clicking a drop should go: the case it came from, or the mode that produced it. */
const dropHref = src => CASE_BY_NAME.has(src) ? (REWARD_NAMES.has(src) ? '/rewards' : `/case/${CASE_BY_NAME.get(src).id}`) : src === 'Battle' ? '/battles' : src === 'Upgrade' ? '/upgrade' : '';

/** A live drop: the item up front; on hover it flips to the case it came from, and the whole chip links to that case. */
function dropChip(d) {
  const c = RARITY[d.item.rarity].color, href = dropHref(d.source), cs = CASE_BY_NAME.get(d.source);
  const tip = `${d.user} got ${d.item.weapon} | ${d.item.skin} from ${d.source}`;
  const back = cs
    ? `<span class="drop-case">${caseArt(cs)}</span><span class="drop-back-text"><small>From case</small><b>${esc(cs.name)}</b><em>Open case ›</em></span>`
    : `<span class="drop-case drop-mode">${icon(d.source === 'Upgrade' ? 'upgrade' : 'battles')}</span><span class="drop-back-text"><small>From</small><b>${esc(d.source)}</b><em>Play ›</em></span>`;
  const inner = `<span class="drop-front">${itemArt(d.item)}<span class="drop-meta"><b>${d.item.st ? '<i class="st">ST</i> ' : ''}${esc(d.item.weapon)}</b><span>${esc(d.item.skin)}</span></span></span><span class="drop-back">${back}</span>`;
  return href ? `<a class="drop" href="${href}" title="${esc(tip)}" style="--rc:${c}">${inner}</a>` : `<div class="drop" title="${esc(tip)}" style="--rc:${c}">${inner}</div>`;
}

function renderTicker() {
  const track = $('#tickerTrack');
  const EMPTY = '<span class="ticker-empty muted small">No drops yet. Open a case to be the first.</span>';
  const fill = () => { track.innerHTML = drops.slice(0, 12).map(dropChip).join('') || EMPTY; };
  fill();
  on('feed-reset', fill);                                          // made-up drops removed when live play switched on
  // New drops wait while the pointer is over the strip, so the chip you're about to click doesn't slide away.
  let hovering = false; const queue = [];
  const push = d => {
    const el = h(dropChip(d)); el.classList.add('drop-in');
    track.querySelector('.ticker-empty')?.remove();
    track.prepend(el);
    while (track.children.length > 12) track.lastElementChild.remove();
  };
  track.addEventListener('mouseenter', () => { hovering = true; });
  track.addEventListener('mouseleave', () => { hovering = false; queue.splice(0).forEach(push); });
  on('drop', d => { if (hovering) { queue.push(d); if (queue.length > 12) queue.shift(); } else push(d); });
}

let cleanup = null;
let routeSeq = 0;
let shownPath = '';                                                     // the address of the page that is drawn
/** The browser tab title of each page (search results and shared links show it too). */
const SITE_TITLE = 'Vaultrush — Play-money skin games';
const PAGE_TITLES: Record<string, string> = {
  cases: 'Cases', battles: 'Case battles', battle: 'Case battle', upgrade: 'Upgrade', crash: 'Crash', double: 'Double', plinko: 'Plinko', mines: 'Mines',
  coinflip: 'Coinflip', rewards: 'Rewards', leaderboard: 'Daily race', fair: 'Provably fair', rng: 'RNG lab', responsible: 'Responsible play',
  inventory: 'Inventory', terms: 'Terms of Service', privacy: 'Privacy Policy', cookies: 'Cookie policy', refunds: 'Refund policy', aml: 'AML policy',
  rules: 'House rules', ethics: 'Ethics', disclaimer: 'Disclaimer', about: 'About us', contact: 'Contact us',
};
function titleFor(path: string): string {
  const [first = '', second] = path.split('/').filter(Boolean);
  if (!first) return SITE_TITLE;
  if (first === 'case' && second && CASE[second]) return `${CASE[second].name} · Vaultrush`;
  if (first === 'battles' && second === 'create') return 'Create a battle · Vaultrush';
  return PAGE_TITLES[first] ? `${PAGE_TITLES[first]} · Vaultrush` : SITE_TITLE;
}

/** Draws the page for the current address. `redraw` is the same page drawn again in place (a sign-in, live play switching on, settings that
 *  arrived late): the reader stays where they were. A navigation starts the new page at its top, and goes there before the page is drawn, so
 *  nothing below the old page (the footer) passes through the screen while the new one loads. */
async function route(redraw = false) {
  const seq = ++routeSeq;                                              // a newer navigation wins: a page that loads late is not drawn over it
  const hash = currentPath();                                           // the page path, e.g. /case/starter (no longer #/case/starter)
  window.dispatchEvent(new Event('vr-route'));
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  const view = $('#view');
  const keepY = redraw && hash === shownPath ? window.scrollY : 0;
  view.innerHTML = '';
  view.className = 'view';
  if (!keepY) window.scrollTo(0, 0);
  for (const [re, fn, nav] of ROUTES) {
    const m = hash.match(re);
    if (m) {
      $$('.nav-link').forEach(a => a.classList.toggle('active', a.dataset.nav === nav));
      const game = GAME_OF_NAV[nav];
      if (game && gameOff(game)) { view.innerHTML = pausedPanel(game); window.scrollTo(0, 0); return; }       // switched off in the admin site
      let render: Render;
      try { render = await fn(); }
      catch (e) {
        if (seq !== routeSeq || reloadForNewVersion()) return;
        console.error(e);
        view.innerHTML = `<div class="panel empty"><h2>This page could not load</h2><p class="muted">Check your connection and try again.</p><button class="btn btn-primary" id="routeRetry">Try again</button></div>`;
        $('#routeRetry').onclick = () => { void route(); };
        return;
      }
      if (seq !== routeSeq) return;
      try { sessionStorage.removeItem(RELOADED); } catch { /* storage blocked: nothing to clear */ }
      document.title = titleFor(hash);
      cleanup = render(view, ...m.slice(1)) || null;
      shownPath = hash;
      window.scrollTo(0, keepY);
      document.body.classList.remove('chat-open');
      return;
    }
  }
  document.title = `Page not found · Vaultrush`;
  view.innerHTML = `<div class="panel empty"><h2>Page not found</h2><a class="btn btn-primary" href="/">Go home</a></div>`;
}

/** Same-site links move inside the page instead of loading it again. Left alone: links another handler has already handled (sign-in guards),
 *  new-tab and modifier clicks, downloads, other sites, and in-page # links. */
function wireLinks(): void {
  document.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    const raw = a.getAttribute('href') ?? '';
    if (!raw.startsWith('/') || raw.startsWith('//')) return;
    e.preventDefault();
    go(raw);
  });
  window.addEventListener('popstate', () => { void route(); });
  // A leftover #/crash link (in a text from the database, an old bookmark opened in this tab): go to /crash instead.
  window.addEventListener('hashchange', () => { const p = legacyHashPath(); if (p) go(p, { replace: true }); });
  setNavigator(() => { void route(); });
}

async function boot() {
  const legacy = legacyHashPath();                                      // an old #/crash link: show /crash, and keep only that in the history
  if (legacy) history.replaceState(null, '', legacy);
  await initFair();
  renderSidebar();
  renderTopbar();
  applyUi();
  initErrorReports();                                                    // error reports to the System page (no account, no IP)
  initRg();
  void initAuth();
  // maintenance, notice, paused games and the published cases: known before the first page is drawn (or drawn again when the cases arrive late)
  let drawn = false;
  const cat = syncCatalogue(), rw = syncRewards(), gs = syncGameSettings(), lg = syncLegal(), fl = syncFlags();
  await Promise.race([Promise.all([initSite(), cat, rw, gs, lg, fl]), new Promise(r => setTimeout(r, 1500))]);
  void lg.then(changed => { if (changed && drawn) route(true); });
  void fl.then(changed => { if (changed && drawn) route(true); });
  void gs.then(changed => { if (changed && drawn) route(true); });
  void cat.then(changed => { if (changed && drawn) route(true); });
  void rw.then(changed => { if (changed && drawn) route(true); });                // the free-coins button rereads the amount every second by itself
  on('auth', () => { route(true); void syncFlags().then(changed => { if (changed) route(true); }); });
  on('live', () => { void syncPrivacy(); });                              // the account's anonymous and hide-card settings (0035)   // flags can differ per player
  on('live', () => route(true));
  on('wallet', () => route(true));               // the server wallet switched on or off: pages that show coins and items redraw                 // lobbies change from simulated to real the moment the server confirms live games
  initChatDock();
  startFeed();
  renderTicker();
  initChat($('#chat'));
  wireLinks();
  initPlayerCards();
  // The footer is drawn once the first page is: drawn earlier, it would sit at the top of an empty page and jump down when the page arrives.
  void route().finally(renderFooter); drawn = true;
  void hideSplash();                                                      // the loading screen from index.html
  wireTipsLink();
  setTimeout(maybeShowTips, 1500);                                        // first visit: a short tour, unless another window is open
  const race = settlePastRace();
  if (race) setTimeout(() => toast(`You finished #${race.rank} in yesterday's race: +${fmt(race.prize)}`, 'win'), 800);
}

boot().catch(err => {
  console.error(err);
  void hideSplash();
  document.getElementById('view').innerHTML = `<div class="panel empty"><h2>Couldn't start</h2><p>${esc(err.message)}</p><p class="muted">Reload the page to try again. If it keeps happening, the site may be updating: come back in a few minutes.</p><button class="btn btn-primary" id="bootReload">Reload</button></div>`;
  document.getElementById('bootReload')?.addEventListener('click', () => location.reload());
});

// The bet bar: on a phone, a game's stake field and its main button stay within reach of the thumb.
//
// One mechanism for every game. A view hands over the elements it already has (dockBetBar(view, [stakeField, actionButton])); on a phone they
// are MOVED, the very same elements with everything wired to them, into a bar at the end of the page area that sticks to the bottom of the
// screen, just above the menu. There is no second input and no second button, so nothing can disagree with the game. On a wide screen
// nothing moves; when the width changes (a phone turned on its side) every element goes back to its own place, or into the bar again.
//
// The bar is sticky, not fixed: at the end of the page it rests under the page's content and above the footer, so it never covers the end of
// the page. While the on-screen keyboard is open it rises above the keyboard (styles in src/css/app.css, .betbar).

const PHONE = '(max-width: 900px)';          // the width at which the menu moves to the bottom of the screen (app.css)

/** How many pixels of the screen's bottom the on-screen keyboard covers: the page's height minus what is still visible of it. A browser bar
 *  sliding in or out moves the numbers by a few dozen pixels; that is not a keyboard. */
export function keyboardInset(innerHeight: number, vv: { height: number; offsetTop: number } | null | undefined): number {
  if (!vv) return 0;
  const hidden = Math.round(innerHeight - vv.height - vv.offsetTop);
  return hidden > 120 ? hidden : 0;
}

/** Docks the given elements of a view in the bet bar while the screen is phone-sized. Parts a page does not have are skipped. Returns what
 *  the view must call when it is left. */
export function dockBetBar(view: HTMLElement, parts: (Element | null | undefined)[]): () => void {
  const nodes = parts.filter((n): n is HTMLElement => !!n);
  if (!nodes.length || typeof matchMedia !== 'function') return () => {};
  const mq = matchMedia(PHONE);
  const bar = document.createElement('div');
  bar.className = 'betbar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Bet controls');
  let places: Comment[] | null = null;                                  // each element's own place, marked the first time it is moved

  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const lift = (): void => { bar.style.setProperty('--kb', `${keyboardInset(window.innerHeight, vv)}px`); };
  // Toasts sit above the bar, however tall it is (two rows on Double).
  const sized = (): void => { document.body.style.setProperty('--betbar-h', `${Math.round(bar.getBoundingClientRect().height)}px`); };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(sized) : null;

  const apply = (): void => {
    if (mq.matches) {
      places ??= nodes.map(n => { const mark = document.createComment('bet bar'); n.before(mark); return mark; });
      if (!bar.isConnected) view.append(bar);
      nodes.forEach(n => bar.append(n));
      document.body.classList.add('has-betbar');
      lift(); sized();
    } else {
      nodes.forEach((n, i) => { const mark = places?.[i]; if (mark?.isConnected) mark.after(n); });
      if (!bar.children.length) bar.remove();                          // (an element whose place is gone stays in the bar, still usable)
      document.body.classList.remove('has-betbar');
    }
  };
  apply();
  mq.addEventListener('change', apply);
  vv?.addEventListener('resize', lift); vv?.addEventListener('scroll', lift);
  ro?.observe(bar);

  return () => {
    mq.removeEventListener('change', apply);
    vv?.removeEventListener('resize', lift); vv?.removeEventListener('scroll', lift);
    ro?.disconnect();
    bar.remove();
    document.body.classList.remove('has-betbar');
    document.body.style.removeProperty('--betbar-h');
  };
}

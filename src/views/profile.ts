// The profile now lives in the Account window (account.ts). Old /profile links open it over the home page.
import { openAccount } from '../account.js';
import { go } from '../nav.js';

export function render() {
  openAccount();
  setTimeout(() => go('/', { replace: true }), 0);                       // after this page has finished drawing
  return () => {};
}

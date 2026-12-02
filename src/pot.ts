// The Triple Green pot of Double. Kept apart from the Double page so the chat can show it without loading that page's code.
import { serverWallet } from './wallet.js';
import { roundsOn } from './live.js';

export const pot = { amount: 180.5 };
export const getPool = (): number => pot.amount;
/** The pot is a browser-only feature: the database does not keep or pay it, so it is shown only without the server wallet and shared rounds. */
export const potOn = (): boolean => !serverWallet() && !roundsOn();
// Other players keep betting while you are elsewhere, so the pot creeps up in the background.
setInterval(() => { pot.amount = Math.round((pot.amount + Math.random() * 0.6) * 100) / 100; }, 3000);

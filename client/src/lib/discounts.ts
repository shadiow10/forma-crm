// What a discount brings a price to, as the database does (private.discounted): a percentage is
// rounded to the unit, a fixed amount never takes the price below 0. Discounts are kept in Settings,
// for the whole school (0049).
type Off = { percent: number | null; amount: number | null };

export const discounted = (price: number, off: Off) =>
  off.percent != null ? Math.round((price * (100 - off.percent)) / 100) : Math.max(price - (off.amount ?? 0), 0);

// "−50 %" or "−5 000 DA".
export const offLabel = (off: Off, money: (value: number) => string) => (off.percent != null ? `−${off.percent} %` : `−${money(off.amount ?? 0)}`);

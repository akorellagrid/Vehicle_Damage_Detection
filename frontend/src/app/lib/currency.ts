// Display-currency conversion. Repair costs are computed and stored in INR;
// the user's currency preference (Settings → Regional) converts them for
// DISPLAY ONLY, using static approximate rates — live FX / paid APIs are out
// of scope for the MVP. This module imports nothing so any layer (api.ts,
// settingsStore) can use it without an import cycle.

interface CurrencyMeta {
  code: string;
  symbol: string;
  locale: string;
  rateFromInr: number; // 1 INR = rateFromInr units of this currency
}

const CURRENCIES: Record<string, CurrencyMeta> = {
  INR: { code: "INR", symbol: "₹", locale: "en-IN", rateFromInr: 1 },
  USD: { code: "USD", symbol: "$", locale: "en-US", rateFromInr: 0.012 },
  EUR: { code: "EUR", symbol: "€", locale: "en-IE", rateFromInr: 0.011 },
  GBP: { code: "GBP", symbol: "£", locale: "en-GB", rateFromInr: 0.0095 },
};

// Active currency code, fed by the settings store on hydrate / save / reset.
let activeCode = "INR";

/** Set the active display currency from a preference string like "USD ($)". */
export function setActiveCurrency(pref: string | undefined): void {
  const code = (pref || "INR").slice(0, 3).toUpperCase();
  if (CURRENCIES[code]) activeCode = code;
}

export function currentCurrency(): CurrencyMeta {
  return CURRENCIES[activeCode] ?? CURRENCIES.INR;
}

/** Convert an INR amount to the active currency and format it (no decimals). */
export function formatMoney(amountInr: number): string {
  const c = currentCurrency();
  const value = Math.round(amountInr * c.rateFromInr);
  return new Intl.NumberFormat(c.locale, {
    style: "currency",
    currency: c.code,
    maximumFractionDigits: 0,
  }).format(value);
}

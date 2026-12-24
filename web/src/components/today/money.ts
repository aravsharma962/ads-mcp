/** Short money for headlines: no paise from 100 up, Indian digit grouping for rupees. */
export function shortMoney(n: number, currency: string): string {
  const digits = Math.abs(n) >= 100 || Number.isInteger(n) ? 0 : 2;
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
  } catch {
    return `${currency} ${n.toFixed(digits)}`;
  }
}

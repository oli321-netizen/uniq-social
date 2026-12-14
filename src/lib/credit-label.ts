export function creditBalanceLabel(credits: number, unlimited: boolean): string {
  if (unlimited) return "Unlimited";
  const amount = Number.isFinite(credits) ? credits : 0;
  return `${amount.toLocaleString()} credits`;
}

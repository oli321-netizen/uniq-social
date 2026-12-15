export function unlimitedCreditEmails(raw: string | undefined = process.env.UNLIMITED_CREDIT_EMAILS): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function isUnlimitedCreditEmail(email: string | null | undefined, raw?: string): boolean {
  if (!email) return false;
  const list = raw === undefined ? unlimitedCreditEmails() : unlimitedCreditEmails(raw);
  return list.has(email.trim().toLowerCase());
}

/** Own address, or the current team owner's address. Pass no owner after the user leaves the team. */
export function isUnlimitedAccount(email: string | null | undefined, ownerEmail: string | null | undefined, raw?: string): boolean {
  return isUnlimitedCreditEmail(email, raw) || isUnlimitedCreditEmail(ownerEmail, raw);
}


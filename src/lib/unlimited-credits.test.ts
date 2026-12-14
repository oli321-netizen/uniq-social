import { creditBalanceLabel } from "@/lib/credit-label";
import { isUnlimitedCreditEmail, unlimitedCreditEmails } from "@/lib/unlimited-credits";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function main() {
  assert(unlimitedCreditEmails("").size === 0, "empty list should be empty");
  assert(unlimitedCreditEmails("  ,  , ").size === 0, "blank entries should be ignored");
  assert(!isUnlimitedCreditEmail("owner@studio.com", ""), "empty env charges normally");
  assert(!isUnlimitedCreditEmail(null, "owner@studio.com"), "missing email is not unlimited");

  const list = " Owner@Studio.com, editor@studio.com , ,";
  const emails = unlimitedCreditEmails(list);
  assert(emails.size === 2, `expected 2 emails, got ${emails.size}`);
  assert(emails.has("owner@studio.com"), "list should be trimmed and lowercased");
  assert(isUnlimitedCreditEmail("OWNER@studio.com", list), "match is case-insensitive");
  assert(isUnlimitedCreditEmail("  editor@studio.com  ", list), "lookup email is trimmed");
  assert(!isUnlimitedCreditEmail("other@studio.com", list), "unlisted email is charged");

  assert(creditBalanceLabel(12, true) === "Unlimited", "unlimited balance label");
  assert(creditBalanceLabel(12, false) === "12 credits", "numeric balance label");
  assert(creditBalanceLabel(Number.NaN, false) === "0 credits", "bad balance falls back to zero");
  console.log("unlimited credits ok");
}

const entry = process.argv[1] || "";
if (entry.endsWith("unlimited-credits.test.ts")) {
  main();
}

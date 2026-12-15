import {
  emailsMatch,
  passwordForRecoveredSignup,
  passwordIsUnset,
  planInviteJoin,
  signInFailureMessage,
  signupFollowUp,
} from "@/lib/invite-signup";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function main() {
  assert(emailsMatch(" A@B.com ", "a@b.com"), "invite emails match ignoring case and spaces");
  assert(!emailsMatch("a@b.com", "c@b.com"), "different emails do not match");

  assert(passwordIsUnset(""), "empty password is unset");
  assert(passwordIsUnset("   "), "blank password is unset");
  assert(passwordIsUnset(null), "missing password is unset");
  assert(passwordIsUnset("not-a-hash"), "plaintext password is unset");
  assert(!passwordIsUnset("$2a$12$abcdefghijklmnopqrstuv"), "bcrypt hash is set");
  assert(!passwordIsUnset("$2b$12$abcdefghijklmnopqrstuv"), "bcrypt 2b hash is set");

  const invite = { inviteTeamId: "team-1", inviteEmail: "New@Studio.com", submittedEmail: "new@studio.com" };
  const created = planInviteJoin({ ...invite, user: null });
  assert(created.ok && created.action === "create", "no account is created");
  const unset = planInviteJoin({ ...invite, user: { password: "", teamId: null } });
  assert(unset.ok && unset.action === "set-password", "empty password is replaced");
  const broken = planInviteJoin({ ...invite, user: { password: "placeholder", teamId: null } });
  assert(broken.ok && broken.action === "set-password", "non-hash password is replaced");
  const exists = planInviteJoin({ ...invite, user: { password: "$2b$12$abc", teamId: null } });
  assert(!exists.ok && exists.accountExists, "existing password asks for sign-in");
  assert(exists.error.includes("Sign in"), "existing account error is readable");
  const other = planInviteJoin({ ...invite, user: { password: "$2b$12$abc", teamId: "team-2" } });
  assert(!other.ok && !other.accountExists && other.error.includes("another team"), "other team is blocked");
  const wrong = planInviteJoin({ ...invite, submittedEmail: "other@studio.com", user: null });
  assert(!wrong.ok && wrong.error.includes("email"), "invite email is required");

  assert(signupFollowUp({ needsVerification: true }) === "verify-email", "unverified signup must not sign in");
  assert(signupFollowUp({ joined: true }) === "sign-in", "joined invite signs in");
  assert(signupFollowUp({ accountExists: true, error: "exists" }) === "switch-to-sign-in", "existing account switches to sign-in");
  assert(signupFollowUp({ error: "nope" }) === "show-error", "errors stay on the page");
  assert(signInFailureMessage("CredentialsSignin").includes("don't match"), "rejected sign-in has text");
  assert(signInFailureMessage(undefined) === "", "successful sign-in has no message");
  assert(passwordForRecoveredSignup("$2b$12$hash", "random") === "$2b$12$hash", "pending hash is kept");
  assert(passwordForRecoveredSignup("", "random") === "random", "missing pending hash gets a stand-in");
  console.log("invite signup ok");
}

const entry = process.argv[1] || "";
if (entry.endsWith("invite-signup.test.ts")) {
  main();
}

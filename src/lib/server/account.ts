import "server-only";
// The signed-in reader for a route handler (docs/multi-user-plan.md, phase A).
// The request proxy (src/proxy.ts) puts the sign-in's identity in a header
// only it can write; this finds or creates the reader for it, refuses a
// turned-off account, and checks that the app is acting for the same reader.

import { readerOf, resolveIdentity, type Reader, type User } from "@/lib/accounts/users.ts";
import { IDENTITY_HEADER, decodeIdentity } from "@/lib/auth/identity-header.ts";
import { localCookie, localSessionUser } from "@/lib/auth/local.ts";
import { localAuthEnabled } from "./config.ts";
import { problem } from "./http.ts";
import { database } from "./library.ts";

/** The reader the app believes it is acting for, sent with every data request. */
export const ACCOUNT_HEADER = "x-firelight-account";

export type SignedIn = { user: User; reader: Reader };

/**
 * The reader for this request, or the answer to send instead.
 * With `bind` (every data route), the app must say which reader it is acting
 * for, and it must be the signed-in one: a page that was opened for another
 * reader, or an app version from before readers existed, gets nothing.
 */
export function signedIn(request: Request, options: { bind: boolean; claimed?: string }): SignedIn | Response {
  const local = localAuthEnabled();
  const identity = local ? null : decodeIdentity(request.headers.get(IDENTITY_HEADER));
  const token = local ? localCookie(request) : null;
  const user = token ? localSessionUser(database(), token) : identity && resolveIdentity(database(), identity);
  if (!user) return problem(401, "Sign in to FireLight.", "signed_out");
  if (user.disabledAt) return problem(403, "This FireLight account is turned off.", "account_disabled");
  if (options.bind) {
    const claimed = options.claimed ?? request.headers.get(ACCOUNT_HEADER);
    if (!claimed) return problem(428, "FireLight was updated. Reload it to continue.", "account_required");
    if (claimed !== user.id) return problem(409, "Someone else is signed in to FireLight in this browser.", "account_changed");
  }
  return { user, reader: readerOf(database(), user) };
}

export function isAdmin(signed: SignedIn): boolean {
  return signed.user.role === "admin";
}

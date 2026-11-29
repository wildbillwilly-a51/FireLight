// Who is signed in: the app opens this reader's data on the device.
import { canSee, legacyOwnerId } from "@/lib/accounts/users.ts";
import { SHARED_UPLOADS_ID } from "@/lib/books/destination.ts";
import { isAdmin, signedIn } from "@/lib/server/account.ts";
import { downloadsConfigured } from "@/lib/server/book-downloads.ts";
import { bookSearchSettings, hardcoverSettings, localAuthEnabled, signOutUrl } from "@/lib/server/config.ts";
import { json } from "@/lib/server/http.ts";
import { database } from "@/lib/server/library.ts";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const signed = signedIn(request, { bind: false });
  if (signed instanceof Response) return signed;
  const { user } = signed;
  const findBooks = isAdmin(signed) && bookSearchSettings() !== null;
  const discover = hardcoverSettings() !== null;
  return json({
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    findBooks,
    discover,
    bookSuggestions: findBooks && discover,
    // This reader received the single-reader data, so the browser's original
    // database (from before readers existed) is theirs.
    legacyDeviceData: legacyOwnerId(database()) === user.id,
    signOutUrl: signOutUrl(),
    localSignIn: localAuthEnabled(),
    canAddShared: canSee(signed.reader.sources, SHARED_UPLOADS_ID),
    canImportDownloads: isAdmin(signed) && downloadsConfigured(),
  });
}

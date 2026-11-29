import { canSee } from "@/lib/accounts/users.ts";
import { signedIn } from "@/lib/server/account.ts";
import { json, problem, readJson, sameOriginWrite } from "@/lib/server/http.ts";
import { appendUpload, discardUpload, finishUpload, startUpload, UploadProblem } from "@/lib/server/managed-uploads.ts";

export const dynamic = "force-dynamic";

function readerForUpload(request: Request) {
  if (!sameOriginWrite(request)) return problem(403, "Open FireLight directly to add a book.", "origin");
  return signedIn(request, { bind: true });
}

function uploadError(error: unknown) {
  if (error instanceof UploadProblem) return problem(error.status, error.message, "upload_rejected");
  if ((error as NodeJS.ErrnoException)?.code === "ENOSPC") return problem(507, "There isn’t enough free space to add this book.");
  return problem(500, "The book could not be saved. Try again.");
}

export async function POST(request: Request) {
  const signed = readerForUpload(request);
  if (signed instanceof Response) return signed;
  const body = await readJson(request, 4096).catch(() => null) as
    { id?: unknown; name?: unknown; bytes?: unknown; destination?: unknown } | null;
  try {
    if (typeof body?.id === "string") {
      return json(await finishUpload(signed.reader, body.id, (source) => {
        if (request.signal.aborted) return false;
        const current = signedIn(request, { bind: true });
        return !(current instanceof Response) && canSee(current.reader.sources, source);
      }));
    }
    if (typeof body?.name !== "string" || typeof body.bytes !== "number" ||
      (body.destination !== "private" && body.destination !== "shared")) {
      return problem(400, "Choose a book file and a library.");
    }
    return json(await startUpload(signed.reader, body.name, body.bytes, body.destination), 201);
  } catch (error) {
    return uploadError(error);
  }
}

export async function PUT(request: Request) {
  const signed = readerForUpload(request);
  if (signed instanceof Response) return signed;
  const params = new URL(request.url).searchParams;
  const offset = params.get("offset") ?? "";
  if (!/^\d+$/.test(offset)) return problem(400, "The upload position was invalid.");
  try {
    return json(await appendUpload(signed.reader, params.get("id") ?? "", Number(offset), request));
  } catch (error) {
    return uploadError(error);
  }
}

export async function DELETE(request: Request) {
  const signed = readerForUpload(request);
  if (signed instanceof Response) return signed;
  try {
    await discardUpload(signed.reader, new URL(request.url).searchParams.get("id") ?? "");
    return json({ ok: true });
  } catch (error) {
    return uploadError(error);
  }
}

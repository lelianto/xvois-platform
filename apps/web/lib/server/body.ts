const MAX_BODY = 32_000;

/** Stops reading at the limit, so a large body is never held in memory. Undefined means that it was too large. */
export async function readBody(request: Request, maxBytes = MAX_BODY): Promise<string | undefined> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
}

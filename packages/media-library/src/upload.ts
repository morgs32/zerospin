export class MediaInputError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Bound multipart headers, filenames and delimiters as well as the file. */
const maxMultipartOverhead = 16 * 1024;

export async function readUpload(
  request: Request,
  maxBytes: number,
): Promise<File> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^multipart\/form-data\s*;/iu.test(contentType)) {
    throw new MediaInputError('Expected multipart/form-data', 415);
  }
  const limit = maxBytes + maxMultipartOverhead;
  if (Number(request.headers.get('Content-Length')) > limit) {
    throw new MediaInputError('Upload body too large', 413);
  }
  if (!request.body) throw new MediaInputError('Expected a file', 400);
  const reader = request.body.getReader();
  let size = 0;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new MediaInputError('Upload body too large', 413);
      }
      chunks.push(new Uint8Array(next.value));
    }
  } finally {
    reader.releaseLock();
  }

  let form: FormData;
  try {
    form = await new Response(new Blob(chunks), {
      headers: { 'Content-Type': contentType },
    }).formData();
  } catch {
    throw new MediaInputError('Malformed multipart upload', 400);
  }
  const file = form.get('file');
  if (
    !file ||
    typeof file === 'string' ||
    Array.from(form.keys()).length !== 1
  ) {
    throw new MediaInputError('Expected one file field', 400);
  }
  return file;
}

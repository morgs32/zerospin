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
  let bytes = new Uint8Array(0);
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const required = size + next.value.byteLength;
      if (required > limit) {
        await reader.cancel();
        throw new MediaInputError('Upload body too large', 413);
      }
      if (required > bytes.length) {
        const capacity = Math.min(
          limit,
          Math.max(4096, required, bytes.length * 2),
        );
        const grown = new Uint8Array(capacity);
        grown.set(bytes.subarray(0, size));
        bytes = grown;
      }
      bytes.set(next.value, size);
      size = required;
    }
  } finally {
    reader.releaseLock();
  }

  let form: FormData;
  try {
    form = await new Response(bytes.subarray(0, size), {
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

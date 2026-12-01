export { defineService as defineMediaLibrary } from '@zerospin/core/service/defineService';

export async function uploadFile(
  url: URL | string,
  { file }: { file: File },
): Promise<string> {
  const body = new FormData();
  body.set('file', file);
  const response = await fetch(url, { method: 'POST', body });
  if (!response.ok) {
    throw new Error(`Media Library upload failed (HTTP ${response.status})`);
  }
  const result: unknown = await response.json();
  if (
    !result ||
    typeof result !== 'object' ||
    !('assetId' in result) ||
    typeof result.assetId !== 'string' ||
    !result.assetId
  ) {
    throw new Error('Invalid Media Library upload response');
  }
  return result.assetId;
}

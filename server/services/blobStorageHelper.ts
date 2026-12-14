import { del, get, put } from '@vercel/blob';

export function isBlobStorageEnabled(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN && process.env.BLOB_READ_WRITE_TOKEN.trim().length > 0);
}

export async function uploadPrivateBlob(pathname: string, data: Buffer | string, contentType: string): Promise<string> {
  const result = await put(pathname, data, {
    access: 'private',
    contentType,
    addRandomSuffix: false,
    allowOverwrite: true,
  });
  return result.url;
}

export async function deletePrivateBlob(urlOrPathname: string): Promise<void> {
  await del(urlOrPathname);
}

export async function downloadPrivateBlob(urlOrPathname: string): Promise<Buffer> {
  const result = await get(urlOrPathname, { access: 'private' });
  if (!result || result.statusCode !== 200 || !result.stream) {
    throw new Error('Blob artifact not found');
  }
  const arrayBuffer = await new Response(result.stream).arrayBuffer();
  return Buffer.from(arrayBuffer);
}

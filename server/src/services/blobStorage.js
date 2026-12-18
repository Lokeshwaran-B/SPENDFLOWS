import * as vercelBlob from '@vercel/blob';

function getBlobToken() {
  return (process.env.BLOB_READ_WRITE_TOKEN || '').trim();
}

export function isBlobStorageConfigured() {
  return Boolean(getBlobToken());
}

export function isBlobUrl(value) {
  return typeof value === 'string' && /^https:\/\/.+\.blob\.vercel-storage\.com\//i.test(value);
}

function getPreferredAccess() {
  const configured = (process.env.BLOB_ACCESS || '').trim().toLowerCase();
  return configured === 'public' ? 'public' : 'private';
}

function isAccessMismatchError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.name === 'BlobAccessError' ||
    msg.includes('private access') ||
    msg.includes('public access') ||
    msg.includes('public store') ||
    msg.includes('private store')
  );
}

/**
 * Uploads a buffer to Vercel Blob, preferring private access and falling back
 * to public access only if the configured Blob store enforces public mode.
 */
export async function putBlob(pathname, buffer, { contentType, blobClient = vercelBlob } = {}) {
  const token = getBlobToken();
  const preferredAccess = getPreferredAccess();
  const fallbackAccess = preferredAccess === 'private' ? 'public' : 'private';

  try {
    return await blobClient.put(pathname, buffer, {
      access: preferredAccess,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType,
      token: token || undefined
    });
  } catch (err) {
    if (!isAccessMismatchError(err)) {
      throw err;
    }
    return blobClient.put(pathname, buffer, {
      access: fallbackAccess,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType,
      token: token || undefined
    });
  }
}

/**
 * Fetches a Vercel Blob object into a Node Buffer.
 */
export async function getBlobBuffer(urlOrPathname, { blobClient = vercelBlob } = {}) {
  const token = getBlobToken();
  const inferredAccess = isBlobUrl(urlOrPathname)
    ? urlOrPathname.includes('.public.blob.vercel-storage.com')
      ? 'public'
      : 'private'
    : getPreferredAccess();
  const fallbackAccess = inferredAccess === 'private' ? 'public' : 'private';

  let result;
  try {
    result = await blobClient.get(urlOrPathname, {
      access: inferredAccess,
      useCache: false,
      token: token || undefined
    });
  } catch (err) {
    if (!isAccessMismatchError(err)) {
      throw err;
    }
    result = await blobClient.get(urlOrPathname, {
      access: fallbackAccess,
      useCache: false,
      token: token || undefined
    });
  }

  if (!result || !result.stream) {
    const notFound = new Error('Blob object not found');
    notFound.code = 'ENOENT';
    throw notFound;
  }

  const arrayBuffer = await new Response(result.stream).arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    contentType: result.blob?.contentType || 'application/octet-stream',
    size: result.blob?.size || arrayBuffer.byteLength
  };
}

/**
 * Deletes a Vercel Blob object by URL or pathname, ignoring missing objects.
 */
export async function deleteBlob(urlOrPathname, { blobClient = vercelBlob } = {}) {
  if (!urlOrPathname) return;
  const token = getBlobToken();
  try {
    await blobClient.del(urlOrPathname, { token: token || undefined });
  } catch (err) {
    if (err?.name === 'BlobNotFoundError' || err?.status === 404) {
      return;
    }
    throw err;
  }
}

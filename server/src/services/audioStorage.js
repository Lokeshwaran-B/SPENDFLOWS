import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteBlob,
  getBlobBuffer,
  isBlobStorageConfigured,
  isBlobUrl,
  putBlob
} from './blobStorage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const TEMP_AUDIO_DIR =
  process.env.VERCEL === '1'
    ? path.join(os.tmpdir(), 'spendflow-temp-audio')
    : path.resolve(__dirname, '../../uploads/temp');

const MIME_TO_EXT = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/wave': '.wav',
  'audio/x-wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/m4a': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/webm': '.webm',
  'video/webm': '.webm',
  'audio/ogg': '.ogg'
};

const EXT_TO_CANONICAL_MIME = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg'
};

export function normalizeAudioMimeType(rawMime, originalName = '') {
  const baseMime = typeof rawMime === 'string' ? rawMime.split(';')[0].trim().toLowerCase() : '';
  if (MIME_TO_EXT[baseMime]) {
    if (baseMime === 'video/webm') {
      return 'audio/webm';
    }
    if (baseMime === 'audio/mp3') {
      return 'audio/mpeg';
    }
    if (baseMime === 'audio/x-wav' || baseMime === 'audio/wave') {
      return 'audio/wav';
    }
    if (baseMime === 'audio/x-m4a' || baseMime === 'audio/m4a') {
      return 'audio/mp4';
    }
    return baseMime;
  }

  const ext = path.extname(originalName || '').toLowerCase();
  return EXT_TO_CANONICAL_MIME[ext] || '';
}

export function isSupportedAudioFile(rawMime, originalName = '') {
  const baseMime = typeof rawMime === 'string' ? rawMime.split(';')[0].trim().toLowerCase() : '';
  const ext = path.extname(originalName || '').toLowerCase();
  if (MIME_TO_EXT[baseMime]) {
    return true;
  }
  if (baseMime === 'application/octet-stream' && EXT_TO_CANONICAL_MIME[ext]) {
    return true;
  }
  return false;
}

export function resolveSafeExtension(rawMime, originalName = '') {
  const baseMime = typeof rawMime === 'string' ? rawMime.split(';')[0].trim().toLowerCase() : '';
  if (MIME_TO_EXT[baseMime]) {
    return MIME_TO_EXT[baseMime];
  }
  const ext = path.extname(originalName || '').toLowerCase();
  return EXT_TO_CANONICAL_MIME[ext] ? ext : '.bin';
}

export function buildSafeAudioFilename(rawMime, originalName = '') {
  const ext = resolveSafeExtension(rawMime, originalName);
  return `audio-${Date.now()}-${crypto.randomUUID()}${ext}`;
}

export function ensureTempAudioDir(dir = TEMP_AUDIO_DIR) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sanitizeOriginalFilename(originalName = '') {
  const base = path.basename(String(originalName || 'recording'));
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'recording';
}

/**
 * Stores an uploaded audio buffer temporarily (Vercel Blob when configured, otherwise local temp dir).
 */
export async function saveTempAudioBuffer({
  buffer,
  mimeType,
  originalName,
  uploadDir,
  blobClient
}) {
  const safeName = buildSafeAudioFilename(mimeType, originalName);
  if (!uploadDir && (blobClient || isBlobStorageConfigured())) {
    const result = await putBlob(`temp-audio/${safeName}`, buffer, {
      contentType: mimeType || 'application/octet-stream',
      blobClient
    });
    return result.url;
  }

  const targetDir = ensureTempAudioDir(uploadDir || TEMP_AUDIO_DIR);
  const fullPath = path.join(targetDir, safeName);
  await fs.promises.writeFile(fullPath, buffer);
  return fullPath;
}

/**
 * Reads a temporary audio file from either Vercel Blob or local disk.
 */
export async function readTempAudioBuffer(filePathOrUrl, { blobClient } = {}) {
  if (!filePathOrUrl || typeof filePathOrUrl !== 'string') {
    throw new Error('Temporary audio file is missing on the server');
  }
  if (isBlobUrl(filePathOrUrl)) {
    const { buffer } = await getBlobBuffer(filePathOrUrl, { blobClient });
    return buffer;
  }
  if (!fs.existsSync(filePathOrUrl)) {
    throw new Error('Temporary audio file is missing on the server');
  }
  return fs.promises.readFile(filePathOrUrl);
}

/**
 * Deletes a temporary audio file (local disk or Vercel Blob) and reports true ONLY when deletion succeeds.
 * @param {string} filePath
 */
export async function deleteTempAudioFile(filePath, { blobClient } = {}) {
  if (!filePath || typeof filePath !== 'string') {
    return { deleted: false, deletedAt: null, error: 'No temporary file path recorded' };
  }
  try {
    if (isBlobUrl(filePath)) {
      await deleteBlob(filePath, { blobClient });
      return { deleted: true, deletedAt: new Date(), error: '' };
    }
    await fs.promises.unlink(filePath);
    return { deleted: true, deletedAt: new Date(), error: '' };
  } catch (err) {
    return {
      deleted: false,
      deletedAt: null,
      error: err.message || 'Failed to delete temporary audio file'
    };
  }
}

/**
 * Cleans up abandoned temporary audio files older than maxAgeMs on local disk.
 */
export async function cleanupAbandonedTempAudio(maxAgeMs = 24 * 60 * 60 * 1000, dir = TEMP_AUDIO_DIR) {
  ensureTempAudioDir(dir);
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const now = Date.now();
  const removed = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(dir, entry.name);
    try {
      const stat = await fs.promises.stat(fullPath);
      if (now - stat.mtimeMs > maxAgeMs) {
        await fs.promises.unlink(fullPath);
        removed.push(entry.name);
      }
    } catch (_err) {
      // Ignore concurrent cleanup failures on individual files
    }
  }
  return removed;
}

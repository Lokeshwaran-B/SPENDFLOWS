import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PAYMENT_PROOF_DIR = path.resolve(__dirname, '../../uploads/payment-proofs');

const ALLOWED_EXTENSIONS = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp']
};

const SAFE_FILENAME_PATTERN =
  /^payment-proof-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:pdf|jpg|jpeg|png|webp)$/i;

export function getPaymentProofExtension(mimeType, originalName = '') {
  const extension = path.extname(originalName).toLowerCase();
  return ALLOWED_EXTENSIONS[mimeType]?.includes(extension) ? extension : '';
}

export function buildPaymentProofFilename(mimeType, originalName) {
  const extension = getPaymentProofExtension(mimeType, originalName);
  if (!extension) {
    throw new Error('Unsupported payment proof file type');
  }
  return `payment-proof-${crypto.randomUUID()}${extension}`;
}

export function ensurePaymentProofDir(directory = PAYMENT_PROOF_DIR) {
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

export function resolvePaymentProofPath(filename, directory = PAYMENT_PROOF_DIR) {
  if (typeof filename !== 'string' || !SAFE_FILENAME_PATTERN.test(filename)) {
    throw new Error('Invalid payment proof file reference');
  }
  return path.join(directory, filename);
}

export function sanitizePaymentProofName(originalName = '') {
  return (
    path
      .basename(String(originalName || 'payment-proof'))
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 120) || 'payment-proof'
  );
}

export function hasValidPaymentProofBufferSignature(bytes, mimeType) {
  if (!bytes || bytes.length === 0) return false;

  if (mimeType === 'application/pdf') {
    return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (mimeType === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mimeType === 'image/webp') {
    return bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

export async function hasValidPaymentProofSignature(filePath, mimeType) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return hasValidPaymentProofBufferSignature(header.subarray(0, bytesRead), mimeType);
  } finally {
    await handle.close();
  }
}

export async function deletePaymentProofFile(filename, directory = PAYMENT_PROOF_DIR) {
  const filePath = resolvePaymentProofPath(filename, directory);
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
}

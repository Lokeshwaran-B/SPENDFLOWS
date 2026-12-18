import multer from 'multer';
import { isBlobStorageConfigured } from '../services/blobStorage.js';
import {
  buildPaymentProofFilename,
  ensurePaymentProofDir,
  getPaymentProofExtension,
  PAYMENT_PROOF_DIR
} from '../services/paymentProofStorage.js';

const DEFAULT_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
export const MAX_PROOF_FILES_PER_CONFIRMATION = 20;

/**
 * Builds authenticated payment-proof upload middleware.
 * Uses memoryStorage when Vercel Blob storage is active (serverless),
 * and diskStorage when writing to a local directory.
 * @param {{ maxFileSizeBytes?: number, uploadDir?: string, useMemoryStorage?: boolean }} [options]
 */
export function createPaymentProofUploadMiddleware(options = {}) {
  const maxFileSizeBytes = options.maxFileSizeBytes || DEFAULT_MAX_FILE_SIZE_BYTES;
  const uploadDir = options.uploadDir || PAYMENT_PROOF_DIR;
  const useMemoryStorage =
    options.useMemoryStorage !== undefined
      ? options.useMemoryStorage
      : !options.uploadDir && isBlobStorageConfigured();

  const storage = useMemoryStorage
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination(_req, _file, callback) {
          try {
            ensurePaymentProofDir(uploadDir);
            callback(null, uploadDir);
          } catch (error) {
            callback(error);
          }
        },
        filename(_req, file, callback) {
          try {
            callback(null, buildPaymentProofFilename(file.mimetype, file.originalname));
          } catch (error) {
            callback(error);
          }
        }
      });

  const upload = multer({
    storage,
    limits: {
      fileSize: maxFileSizeBytes,
      files: MAX_PROOF_FILES_PER_CONFIRMATION
    },
    fileFilter(_req, file, callback) {
      if (!/^proof_\d+$/.test(file.fieldname)) {
        const error = new Error('Payment proofs must be attached to an expense row.');
        error.statusCode = 400;
        return callback(error);
      }
      if (!getPaymentProofExtension(file.mimetype, file.originalname)) {
        const error = new Error('Upload a PDF, JPG, JPEG, PNG, or WEBP payment proof.');
        error.statusCode = 400;
        return callback(error);
      }
      return callback(null, true);
    }
  });

  const proofFiles = upload.any();
  return function handlePaymentProofUpload(req, res, next) {
    proofFiles(req, res, (error) => {
      if (!error) {
        return next();
      }
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false,
          error: `Payment proof is too large. Maximum allowed size is ${Math.round(maxFileSizeBytes / (1024 * 1024))} MB.`
        });
      }
      if (error instanceof multer.MulterError) {
        return res.status(400).json({
          ok: false,
          error: `Payment proof upload error: ${error.message}`
        });
      }
      return res.status(error.statusCode || 400).json({
        ok: false,
        error: error.message || 'Invalid payment proof upload'
      });
    });
  };
}

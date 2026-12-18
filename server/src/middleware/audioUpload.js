import multer from 'multer';
import {
  buildSafeAudioFilename,
  ensureTempAudioDir,
  isSupportedAudioFile,
  TEMP_AUDIO_DIR
} from '../services/audioStorage.js';
import { isBlobStorageConfigured } from '../services/blobStorage.js';

/**
 * Builds multer middleware for temporary authenticated audio uploads.
 * Uses memoryStorage when Vercel Blob storage is active (no local persistent disk),
 * and diskStorage for local/test temp directories.
 * @param {{ maxFileSizeBytes?: number, uploadDir?: string, useMemoryStorage?: boolean }} [options]
 */
export function createAudioUploadMiddleware(options = {}) {
  const maxFileSizeBytes = options.maxFileSizeBytes || 15 * 1024 * 1024;
  const uploadDir = options.uploadDir || TEMP_AUDIO_DIR;
  const useMemoryStorage =
    options.useMemoryStorage !== undefined
      ? options.useMemoryStorage
      : !options.uploadDir && isBlobStorageConfigured();

  const storage = useMemoryStorage
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination(_req, _file, cb) {
          try {
            ensureTempAudioDir(uploadDir);
            cb(null, uploadDir);
          } catch (err) {
            cb(err);
          }
        },
        filename(_req, file, cb) {
          cb(null, buildSafeAudioFilename(file.mimetype, file.originalname));
        }
      });

  const upload = multer({
    storage,
    limits: {
      fileSize: maxFileSizeBytes,
      files: 1
    },
    fileFilter(_req, file, cb) {
      if (!isSupportedAudioFile(file.mimetype, file.originalname)) {
        const err = new Error(
          'Unsupported audio format. Please upload MP3, WAV, M4A, WebM, or OGG audio.'
        );
        err.statusCode = 400;
        return cb(err);
      }
      return cb(null, true);
    }
  });

  const singleAudio = upload.single('audio');

  return function handleAudioUpload(req, res, next) {
    singleAudio(req, res, (err) => {
      if (!err) {
        return next();
      }
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          const maxMb = Math.round(maxFileSizeBytes / (1024 * 1024));
          return res.status(413).json({
            ok: false,
            error: `Audio file is too large. Maximum allowed size is ${maxMb} MB.`
          });
        }
        return res.status(400).json({
          ok: false,
          error: `Audio upload error: ${err.message}`
        });
      }
      return res.status(err.statusCode || 400).json({
        ok: false,
        error: err.message || 'Invalid audio upload'
      });
    });
  };
}

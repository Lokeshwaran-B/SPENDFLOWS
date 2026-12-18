import fs from 'node:fs';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const localEnvPath = path.resolve(__dirname, '../../.env');

if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath });
}

export const env = {
  port: Number(process.env.PORT) || 5000,
  mongodbUri: (process.env.MONGODB_URI || '').trim(),
  jwtSecret: (process.env.JWT_SECRET || '').trim(),
  jwtExpiresIn: (process.env.JWT_EXPIRES_IN || '7d').trim(),
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
  geminiTimeoutMs: Number(process.env.GEMINI_TIMEOUT_MS) || 60000,
  geminiMaxRetries: process.env.GEMINI_MAX_RETRIES !== undefined ? Number(process.env.GEMINI_MAX_RETRIES) : 2,
  maxAudioSizeMb: Number(process.env.MAX_AUDIO_SIZE_MB) || 15,
  audioRetentionPolicy: (process.env.AUDIO_RETENTION_POLICY || 'delete_after_extract').trim(),
  blobReadWriteToken: (process.env.BLOB_READ_WRITE_TOKEN || '').trim(),
  clientUrl: (process.env.CLIENT_URL || 'http://localhost:5173').trim(),
  vercelUrl: (process.env.VERCEL_URL || '').trim(),
  vercelProductionUrl: (process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim(),
  isVercel: process.env.VERCEL === '1'
};

/**
 * Resolves allowed CORS origins from CLIENT_URL (supports comma-separated list)
 * and Vercel deployment URLs when hosted on Vercel.
 * @param {string} [clientUrl]
 */
export function resolveAllowedOrigins(clientUrl = env.clientUrl) {
  const origins = new Set();
  const rawList = String(clientUrl || '')
    .split(',')
    .map((item) => item.trim().replace(/\/$/, ''))
    .filter(Boolean);

  for (const origin of rawList) {
    origins.add(origin);
  }

  for (const host of [env.vercelUrl, env.vercelProductionUrl]) {
    if (host) {
      const normalized = host.startsWith('http') ? host : `https://${host}`;
      origins.add(normalized.replace(/\/$/, ''));
    }
  }

  return [...origins];
}

const DEFAULT_JWT_PLACEHOLDER = 'change_this_to_a_long_random_secret';

/**
 * Validates that JWT_SECRET is configured and not using the example placeholder.
 * @param {string} secret
 */
export function validateJwtSecret(secret) {
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  if (secret === DEFAULT_JWT_PLACEHOLDER) {
    throw new Error('JWT_SECRET still contains the default placeholder; set a secure random secret');
  }
  if (secret.length < 16) {
    throw new Error('JWT_SECRET must be at least 16 characters long');
  }
}

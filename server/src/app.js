import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import { getDbStatus, isMongoConnectionError } from './config/db.js';
import { env, resolveAllowedOrigins } from './config/env.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createRequireDatabase } from './middleware/dbReady.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createExpenseRouter } from './routes/expenseRoutes.js';
import { createAdminRouter } from './routes/adminRoutes.js';
import { createProjectRouter } from './routes/projectRoutes.js';
import { createAudioExpenseRouter } from './routes/audioExpenseRoutes.js';
import { createAudioUploadMiddleware } from './middleware/audioUpload.js';
import { createPaymentProofUploadMiddleware } from './middleware/paymentProofUpload.js';
import { createGeminiExpenseService } from './services/geminiExpenseService.js';

/**
 * Builds and configures the Express application.
 * @param {{
 *   clientUrl?: string,
 *   getDbStatusFn?: () => object,
 *   jwtSecret?: string,
 *   jwtExpiresIn?: string,
 *   geminiApiKey?: string,
 *   geminiModel?: string,
 *   geminiTimeoutMs?: number,
 *   geminiMaxRetries?: number,
 *   geminiService?: object,
 *   maxAudioSizeMb?: number,
 *   audioRetentionPolicy?: string,
 *   uploadDir?: string,
 *   paymentProofUploadDir?: string,
 *   blobClient?: object,
 *   UserModel?: object,
 *   ProjectModel?: object,
 *   ExpenseModel?: object,
 *   AudioSessionModel?: object
 * }} [options]
 */
export function createApp(options = {}) {
  const app = express();
  const allowedOrigins = resolveAllowedOrigins(options.clientUrl || env.clientUrl);
  const getDbStatusFn = options.getDbStatusFn || getDbStatus;
  const jwtSecret = options.jwtSecret !== undefined ? options.jwtSecret : env.jwtSecret;
  const jwtExpiresIn = options.jwtExpiresIn || env.jwtExpiresIn || '7d';
  const geminiApiKey = options.geminiApiKey !== undefined ? options.geminiApiKey : env.geminiApiKey;
  const geminiModel = options.geminiModel || env.geminiModel || 'gemini-2.5-flash';
  const geminiTimeoutMs = options.geminiTimeoutMs || env.geminiTimeoutMs || 60000;
  const geminiMaxRetries =
    options.geminiMaxRetries !== undefined ? options.geminiMaxRetries : env.geminiMaxRetries;
  const maxAudioSizeBytes = (options.maxAudioSizeMb || env.maxAudioSizeMb || 15) * 1024 * 1024;
  const audioRetentionPolicy =
    options.audioRetentionPolicy || env.audioRetentionPolicy || 'delete_after_extract';
  const useMemoryUploads = options.blobClient ? true : undefined;

  const usesInjectedModels = Boolean(
    options.UserModel || options.ProjectModel || options.ExpenseModel || options.AudioSessionModel
  );
  const requireDatabase = createRequireDatabase({
    getConnection: () =>
      options.UserModel?.db ||
      options.ProjectModel?.db ||
      options.ExpenseModel?.db ||
      (usesInjectedModels ? undefined : mongoose.connection),
    getDbStatusFn
  });

  const { requireAuth, requireRole } = createAuthMiddleware({
    jwtSecret,
    UserModel: options.UserModel
  });

  const audioUploadMiddleware = createAudioUploadMiddleware({
    maxFileSizeBytes: maxAudioSizeBytes,
    uploadDir: options.uploadDir,
    useMemoryStorage: useMemoryUploads
  });
  const paymentProofUploadMiddleware = createPaymentProofUploadMiddleware({
    uploadDir: options.paymentProofUploadDir,
    useMemoryStorage: useMemoryUploads
  });

  const geminiService =
    options.geminiService ||
    createGeminiExpenseService({
      apiKey: geminiApiKey,
      model: geminiModel,
      timeoutMs: geminiTimeoutMs,
      maxRetries: geminiMaxRetries
    });

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS'));
      },
      credentials: true
    })
  );
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    const database = getDbStatusFn();
    const isConnected = Boolean(database?.connected);
    const readiness = isConnected
      ? 'ready'
      : database?.reconnecting
        ? 'reconnecting'
        : 'not_ready';

    res.status(isConnected ? 200 : 503).json({
      ok: isConnected,
      service: 'spendflow-api',
      phase: 1,
      server: {
        status: 'running',
        uptimeSeconds: Math.floor(process.uptime())
      },
      readiness,
      timestamp: new Date().toISOString(),
      database
    });
  });

  app.use(
    '/api/auth',
    createAuthRouter({
      jwtSecret,
      jwtExpiresIn,
      UserModel: options.UserModel,
      requireAuth,
      getDbStatusFn
    })
  );

  app.use(
    '/api/projects',
    requireDatabase,
    createProjectRouter({
      ProjectModel: options.ProjectModel,
      ExpenseModel: options.ExpenseModel,
      requireAuth
    })
  );

  app.use(
    '/api/audio-expenses',
    requireDatabase,
    createAudioExpenseRouter({
      AudioSessionModel: options.AudioSessionModel,
      ExpenseModel: options.ExpenseModel,
      ProjectModel: options.ProjectModel,
      audioUploadMiddleware,
      paymentProofUploadMiddleware,
      audioUploadDir: options.uploadDir,
      paymentProofStorageDir: options.paymentProofUploadDir,
      blobClient: options.blobClient,
      geminiService,
      audioRetentionPolicy,
      requireAuth
    })
  );

  app.use(
    '/api/expenses',
    requireDatabase,
    createExpenseRouter({
      ExpenseModel: options.ExpenseModel,
      paymentProofStorageDir: options.paymentProofUploadDir,
      blobClient: options.blobClient,
      requireAuth
    })
  );

  app.use(
    '/api/admin',
    requireDatabase,
    createAdminRouter({
      UserModel: options.UserModel,
      ProjectModel: options.ProjectModel,
      ExpenseModel: options.ExpenseModel,
      AudioSessionModel: options.AudioSessionModel,
      paymentProofStorageDir: options.paymentProofUploadDir,
      paymentProofCleanupFn: options.paymentProofCleanupFn,
      blobClient: options.blobClient,
      requireAuth,
      requireRole
    })
  );

  app.use((req, res) => {
    res.status(404).json({
      ok: false,
      errorCode: 'ROUTE_NOT_FOUND',
      error: `Route not found: ${req.method} ${req.originalUrl}`
    });
  });

  app.use((err, _req, res, _next) => {
    if (isMongoConnectionError(err)) {
      return res.status(503).json({
        ok: false,
        errorCode: 'DATABASE_UNAVAILABLE',
        error: 'Database is unavailable. Check the MongoDB connection and try again.'
      });
    }

    const statusCode = err.statusCode || 500;
    return res.status(statusCode).json({
      ok: false,
      errorCode: err.errorCode || 'INTERNAL_SERVER_ERROR',
      error: err.message || 'Internal server error'
    });
  });

  return app;
}

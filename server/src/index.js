import { env } from './config/env.js';
import {
  getDbStatus,
  getMongoServerErrors,
  initDatabaseManager,
  sanitizeMongoError,
  setLastDbError,
  shutdownDatabase
} from './config/db.js';
import { createApp } from './app.js';
import { cleanupAbandonedTempAudio } from './services/audioStorage.js';
import { retryPendingPaymentProofCleanup } from './services/paymentProofCleanup.js';

function startPaymentProofCleanupWorker() {
  const retryCleanup = () => {
    if (!getDbStatus().connected) {
      return;
    }
    retryPendingPaymentProofCleanup().catch((error) => {
      const code = String(error?.code || error?.name || 'UnknownError').replace(/[^a-zA-Z0-9_-]/g, '');
      console.error(`Payment proof cleanup scan failed (${code}).`);
    });
  };
  retryCleanup();
  const timer = setInterval(retryCleanup, 60000);
  timer.unref();
  return timer;
}

function logMongoFailure(err, retryDelayMs) {
  const safeError = sanitizeMongoError(err);
  setLastDbError(safeError);
  console.warn(`MongoDB connection failed: ${safeError}`);
  for (const serverError of getMongoServerErrors(err)) {
    console.warn(
      `MongoDB node connection failed (${serverError.host}, ${serverError.code || serverError.name}): ${serverError.message}`
    );
  }
  console.warn(`Retrying MongoDB connection in ${Math.round(retryDelayMs / 1000)}s.`);
}

async function startServer() {
  cleanupAbandonedTempAudio().catch(() => {});

  try {
    const dbInit = await initDatabaseManager(env.mongodbUri, {
      onFailure: logMongoFailure
    });
    if (dbInit.connected) {
      const status = getDbStatus();
      console.log(`MongoDB ready before server start: ${status.host}/${status.dbName}`);
    } else {
      console.warn('Starting Express server in degraded mode while MongoDB reconnects in the background.');
    }
  } catch (err) {
    console.error(`MongoDB initialization failed permanently: ${sanitizeMongoError(err)}`);
    process.exit(1);
  }

  const app = createApp({ clientUrl: env.clientUrl });
  const server = app.listen(env.port, () => {
    console.log(`SpendFlow API listening on http://localhost:${env.port}`);
  });
  server.requestTimeout = Math.max(180000, env.geminiTimeoutMs * (env.geminiMaxRetries + 1) + 15000);
  server.headersTimeout = 65000;

  const cleanupTimer = startPaymentProofCleanupWorker();

  const shutdown = async (signal) => {
    console.log(`Received ${signal}. Shutting down SpendFlow API...`);
    clearInterval(cleanupTimer);
    await new Promise((resolve) => server.close(resolve));
    await shutdownDatabase().catch(() => {});
    process.exit(0);
  };

  process.once('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    shutdown('SIGTERM');
  });
}

startServer();

import mongoose from 'mongoose';
import { env } from './config/env.js';
import { connectDB, sanitizeMongoError, setLastDbError } from './config/db.js';
import { createApp } from './app.js';

let cachedApp = null;

function getApp() {
  if (!cachedApp) {
    cachedApp = createApp({ clientUrl: env.clientUrl });
  }
  return cachedApp;
}

/**
 * Serverless request handler for Vercel /api/* invocations.
 * Never calls app.listen(); reuses the cached Mongoose connection and Express app.
 */
export default async function handler(req, res) {
  if (env.mongodbUri && mongoose.connection.readyState !== 1) {
    try {
      await connectDB(env.mongodbUri);
    } catch (err) {
      setLastDbError(sanitizeMongoError(err));
      console.error(`Vercel API MongoDB connection failed: ${sanitizeMongoError(err)}`);
    }
  }

  const app = getApp();
  return app(req, res);
}

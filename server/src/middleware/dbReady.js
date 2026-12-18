import { getDbStatus } from '../config/db.js';

/**
 * Waits briefly when a Mongoose connection is actively connecting/reconnecting.
 * @param {import('mongoose').Connection | { readyState?: number, once?: Function, removeListener?: Function }} connection
 * @param {number} [timeoutMs]
 */
export function waitForDatabase(connection, timeoutMs = 10000) {
  if (!connection || typeof connection.once !== 'function' || typeof connection.removeListener !== 'function') {
    return Promise.resolve(connection?.readyState === 1);
  }

  return new Promise((resolve) => {
    let timeout;
    const finish = () => {
      if (timeout) {
        clearTimeout(timeout);
      }
      connection.removeListener('connected', finish);
      connection.removeListener('reconnected', finish);
      connection.removeListener('disconnected', finish);
      connection.removeListener('error', finish);
      resolve(connection.readyState === 1);
    };

    connection.once('connected', finish);
    connection.once('reconnected', finish);
    connection.once('disconnected', finish);
    connection.once('error', finish);
    timeout = setTimeout(finish, timeoutMs);
    if (connection.readyState !== 2) {
      finish();
    }
  });
}

/**
 * Express middleware that ensures MongoDB is connected before executing database queries.
 * When injected test models omit `.db`, requests proceed so in-memory unit mocks still work.
 * @param {{ getConnection?: () => object | undefined, getDbStatusFn?: () => object, waitTimeoutMs?: number }} [options]
 */
export function createRequireDatabase({
  getConnection = () => undefined,
  getDbStatusFn = getDbStatus,
  waitTimeoutMs = 10000
} = {}) {
  return async function requireDatabase(_req, res, next) {
    const connection = getConnection();
    if (!connection) {
      return next();
    }

    if (connection.readyState === 2) {
      await waitForDatabase(connection, waitTimeoutMs);
    }

    if (connection.readyState !== 1) {
      const dbStatus = typeof getDbStatusFn === 'function' ? getDbStatusFn() : {};
      const isReconnecting = Boolean(dbStatus?.reconnecting || connection.readyState === 2);
      return res.status(503).json({
        ok: false,
        errorCode: isReconnecting ? 'DATABASE_RECONNECTING' : 'DATABASE_UNAVAILABLE',
        error: 'Database is unavailable. Check the MongoDB connection and try again.'
      });
    }

    return next();
  };
}

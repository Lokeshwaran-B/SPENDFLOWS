import mongoose from 'mongoose';

const READY_STATE_LABELS = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting'
};

const INITIAL_BACKOFF_MS = 5000;
const MAX_BACKOFF_MS = 60000;

const globalScope = globalThis;
const managerState =
  globalScope.__spendflowDbManagerState ||
  (globalScope.__spendflowDbManagerState = {
    activeUri: '',
    inFlightConnectPromise: null,
    reconnectTimer: null,
    reconnectAttempts: 0,
    autoReconnect: false,
    isReconnecting: false,
    isShuttingDown: false,
    lastDbError: null,
    lastConnectedAt: null,
    lastDisconnectedAt: null,
    lastErrorAt: null,
    onFailure: null
  });

const registeredConnections =
  globalScope.__spendflowRegisteredConnections ||
  (globalScope.__spendflowRegisteredConnections = new WeakSet());

/**
 * Returns a safe MongoDB error message suitable for logs and health diagnostics.
 * @param {unknown} error
 */
export function sanitizeMongoError(error) {
  const message = error instanceof Error ? error.message : String(error || '');
  return message.replace(
    /(mongodb(?:\+srv)?:\/\/)[^\s/]+@(?=[^/\s]+)/gi,
    '$1[redacted]@'
  );
}

/**
 * Extracts safe per-node details from Mongoose server selection errors.
 * @param {unknown} error
 */
export function getMongoServerErrors(error) {
  const servers = error?.reason?.servers;
  if (!(servers instanceof Map)) {
    return [];
  }

  return [...servers.entries()].flatMap(([host, server]) =>
    server.error
      ? [
          {
            host,
            name: server.error.name || 'MongoNetworkError',
            code: server.error.code || null,
            message: sanitizeMongoError(server.error)
          }
        ]
      : []
  );
}

/**
 * Extracts non-secret diagnostic details from a MongoDB URI without exposing credentials.
 * @param {string} uri
 */
export function getMongoUriDiagnostics(uri) {
  const trimmed = typeof uri === 'string' ? uri.trim() : '';
  if (!trimmed) {
    return {
      exists: false,
      hostname: null,
      username: null,
      hasPlaceholder: false,
      hasUnencodedAt: false,
      hasUnencodedSpecialChars: false
    };
  }

  const hasPlaceholder =
    trimmed.includes('<username>') ||
    trimmed.includes('<password>') ||
    trimmed.includes('<cluster>') ||
    /<[^>\s]+>/.test(trimmed);

  const schemeMatch = trimmed.match(/^mongodb(?:\+srv)?:\/\/(.*)$/);
  if (!schemeMatch) {
    return {
      exists: true,
      hostname: null,
      username: null,
      hasPlaceholder,
      hasUnencodedAt: false,
      hasUnencodedSpecialChars: false
    };
  }

  const rest = schemeMatch[1];
  const boundaryIdx = rest.search(/[/?#]/);
  const authority = boundaryIdx === -1 ? rest : rest.slice(0, boundaryIdx);
  const atMatches = authority.match(/@/g);
  const atCount = atMatches ? atMatches.length : 0;

  if (atCount === 0) {
    return {
      exists: true,
      hostname: authority || null,
      username: null,
      hasPlaceholder,
      hasUnencodedAt: false,
      hasUnencodedSpecialChars: false
    };
  }

  // Use the last '@' so hostname resolves accurately even if credentials contain an unencoded '@'.
  const lastAtIdx = authority.lastIndexOf('@');
  const userinfo = authority.slice(0, lastAtIdx);
  const hostname = authority.slice(lastAtIdx + 1) || null;
  const colonIdx = userinfo.indexOf(':');
  const username = (colonIdx === -1 ? userinfo : userinfo.slice(0, colonIdx)) || null;
  const password = colonIdx === -1 ? '' : userinfo.slice(colonIdx + 1);

  const hasUnencodedAt = atCount > 1;
  const hasUnencodedSpecialChars =
    /[:/?#\[\]\s]/.test(password) || (username ? /[/?#\[\]\s]/.test(username) : false);

  return {
    exists: true,
    hostname,
    username,
    hasPlaceholder,
    hasUnencodedAt,
    hasUnencodedSpecialChars
  };
}

/**
 * Validates that a MongoDB connection string is configured and non-placeholder.
 * @param {string} uri
 */
export function validateMongoUri(uri) {
  if (!uri) {
    throw new Error('MONGODB_URI is not configured in server/.env');
  }
  const diagnostics = getMongoUriDiagnostics(uri);
  if (diagnostics.hasPlaceholder) {
    throw new Error('MONGODB_URI still contains placeholder values; replace them with your MongoDB Atlas credentials');
  }
  if (!uri.startsWith('mongodb://') && !uri.startsWith('mongodb+srv://')) {
    throw new Error('MONGODB_URI must start with mongodb:// or mongodb+srv://');
  }
  if (!diagnostics.hostname) {
    throw new Error('MONGODB_URI is missing a valid cluster hostname');
  }
  if (diagnostics.hasUnencodedAt) {
    throw new Error('MONGODB_URI contains an unencoded "@" in the username or password; percent-encode "@" as "%40"');
  }
  if (diagnostics.hasUnencodedSpecialChars) {
    throw new Error('MONGODB_URI contains unencoded special characters in the username or password; percent-encode reserved characters');
  }
}

/**
 * Uses the database in the URI, defaulting to spendflow when none is specified.
 * @param {string} uri
 */
export function getMongoDatabaseName(uri) {
  const schemeMatch = uri.match(/^mongodb(?:\+srv)?:\/\/(.*)$/);
  if (!schemeMatch) {
    return 'spendflow';
  }

  const rest = schemeMatch[1];
  const boundaryIdx = rest.search(/[/?#]/);
  if (boundaryIdx === -1 || rest[boundaryIdx] !== '/') {
    return 'spendflow';
  }

  const database = rest.slice(boundaryIdx + 1).split(/[?#]/, 1)[0];
  if (!database) {
    return 'spendflow';
  }

  try {
    return decodeURIComponent(database);
  } catch {
    return database;
  }
}

export function isMongoAuthenticationError(error) {
  const messages = [
    error?.message,
    ...getMongoServerErrors(error).map((serverError) => serverError.message)
  ]
    .filter(Boolean)
    .join(' ');
  return error?.code === 18 || /authentication failed|bad auth/i.test(messages);
}

/**
 * Determines whether an error came from MongoDB connectivity/network loss
 * rather than application logic, validation, or bad user credentials.
 * @param {unknown} error
 * @param {{ readyState?: number }} [connection]
 */
export function isMongoConnectionError(error, connection) {
  if (!error) return false;
  const name = String(error?.name || '');
  const message = String(error?.message || '');
  const connectionErrorNames = new Set([
    'MongoNetworkError',
    'MongoNetworkTimeoutError',
    'MongoServerSelectionError',
    'MongooseServerSelectionError',
    'MongoTopologyClosedError',
    'MongoNotConnectedError',
    'MongoWaitQueueTimeoutError',
    'MongoConnectionPoolClearedError'
  ]);

  if (connectionErrorNames.has(name)) {
    return true;
  }

  if (
    /Server selection timed out|Topology is closed|Client must be connected|not connected|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED/i.test(
      message
    )
  ) {
    return true;
  }

  if (connection && typeof connection.readyState === 'number' && connection.readyState !== 1) {
    return name.startsWith('Mongo');
  }

  return false;
}

function clearReconnectTimer() {
  if (managerState.reconnectTimer) {
    clearTimeout(managerState.reconnectTimer);
    managerState.reconnectTimer = null;
  }
}

export function computeReconnectDelayMs(attempt) {
  return Math.min(INITIAL_BACKOFF_MS * 2 ** Math.min(attempt, 4), MAX_BACKOFF_MS);
}

/**
 * Registers Mongoose lifecycle listeners once per connection instance.
 * @param {typeof mongoose} [mongooseInstance]
 */
export function registerConnectionListeners(mongooseInstance = mongoose) {
  const conn = mongooseInstance?.connection;
  if (!conn || typeof conn.on !== 'function' || registeredConnections.has(conn)) {
    return;
  }
  registeredConnections.add(conn);

  const markConnected = (eventName) => {
    clearReconnectTimer();
    managerState.isReconnecting = false;
    managerState.reconnectAttempts = 0;
    managerState.lastDbError = null;
    managerState.lastConnectedAt = new Date().toISOString();
    console.log(
      `MongoDB ${eventName}: ${conn.host || 'cluster'}/${conn.name || getMongoDatabaseName(managerState.activeUri)}`
    );
  };

  conn.on('connected', () => markConnected('connected'));
  conn.on('reconnected', () => markConnected('reconnected'));

  conn.on('reconnecting', () => {
    managerState.isReconnecting = true;
    console.warn('MongoDB driver is reconnecting...');
  });

  conn.on('error', (err) => {
    managerState.lastDbError = sanitizeMongoError(err);
    managerState.lastErrorAt = new Date().toISOString();
    console.warn(`MongoDB connection error: ${managerState.lastDbError}`);
  });

  conn.on('disconnected', () => {
    managerState.lastDisconnectedAt = new Date().toISOString();
    if (managerState.isShuttingDown || !managerState.autoReconnect || !managerState.activeUri) {
      managerState.isReconnecting = false;
      return;
    }

    console.warn('MongoDB disconnected. Scheduling controlled reconnect.');
    scheduleReconnect(mongooseInstance);
  });
}

function scheduleReconnect(mongooseInstance = mongoose) {
  if (managerState.isShuttingDown || !managerState.activeUri) {
    return;
  }
  if (mongooseInstance?.connection?.readyState === 1) {
    clearReconnectTimer();
    managerState.isReconnecting = false;
    return;
  }
  if (managerState.reconnectTimer || managerState.inFlightConnectPromise) {
    return;
  }

  const delayMs = computeReconnectDelayMs(managerState.reconnectAttempts);
  managerState.isReconnecting = true;

  managerState.reconnectTimer = setTimeout(async () => {
    managerState.reconnectTimer = null;
    if (managerState.isShuttingDown || !managerState.activeUri) {
      managerState.isReconnecting = false;
      return;
    }
    if (mongooseInstance?.connection?.readyState === 1) {
      managerState.isReconnecting = false;
      managerState.reconnectAttempts = 0;
      return;
    }

    managerState.reconnectAttempts += 1;
    try {
      await connectDB(managerState.activeUri, mongooseInstance);
      managerState.isReconnecting = false;
      managerState.reconnectAttempts = 0;
    } catch (err) {
      if (typeof managerState.onFailure === 'function') {
        managerState.onFailure(err, computeReconnectDelayMs(managerState.reconnectAttempts));
      }
      if (isMongoAuthenticationError(err)) {
        managerState.isReconnecting = false;
        console.error(`MongoDB reconnection stopped due to authentication failure: ${sanitizeMongoError(err)}`);
        return;
      }
      scheduleReconnect(mongooseInstance);
    }
  }, delayMs);
}

/**
 * Connects Mongoose to MongoDB Atlas (or a provided URI) while preventing duplicate concurrent connects.
 * @param {string} uri
 * @param {typeof mongoose} [mongooseInstance]
 */
export async function connectDB(uri, mongooseInstance = mongoose) {
  validateMongoUri(uri);
  managerState.activeUri = uri;

  if (mongooseInstance?.connection?.readyState === 1) {
    managerState.lastDbError = null;
    managerState.isReconnecting = false;
    return mongooseInstance;
  }

  if (managerState.inFlightConnectPromise) {
    return managerState.inFlightConnectPromise;
  }

  registerConnectionListeners(mongooseInstance);

  managerState.inFlightConnectPromise = (async () => {
    try {
      const isServerless = process.env.VERCEL === '1';
      const conn = await mongooseInstance.connect(uri, {
        serverSelectionTimeoutMS: 10000,
        connectTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        maxPoolSize: isServerless ? 5 : 10,
        minPoolSize: 0,
        maxIdleTimeMS: 60000,
        heartbeatFrequencyMS: 10000,
        family: 4,
        dbName: getMongoDatabaseName(uri)
      });
      managerState.lastDbError = null;
      managerState.isReconnecting = false;
      managerState.reconnectAttempts = 0;
      managerState.lastConnectedAt = new Date().toISOString();
      return conn;
    } catch (err) {
      managerState.lastDbError = sanitizeMongoError(err);
      managerState.lastErrorAt = new Date().toISOString();
      throw err;
    } finally {
      managerState.inFlightConnectPromise = null;
    }
  })();

  return managerState.inFlightConnectPromise;
}

/**
 * Retries transient connection failures with capped exponential backoff.
 * @param {string} uri
 * @param {{ onFailure?: (error: Error, retryDelayMs: number) => void, wait?: (ms: number) => Promise<void>, connect?: (uri: string) => Promise<object> }} [options]
 */
export async function connectDBWithRetry(
  uri,
  { onFailure = () => {}, wait = delay, connect = connectDB } = {}
) {
  validateMongoUri(uri);

  let retryDelayMs = INITIAL_BACKOFF_MS;
  while (true) {
    try {
      return await connect(uri);
    } catch (err) {
      if (isMongoAuthenticationError(err)) {
        throw err;
      }

      onFailure(err, retryDelayMs);
      await wait(retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, 30000);
    }
  }
}

/**
 * Initializes the singleton database manager before starting the HTTP server.
 * Attempts an initial connection synchronously; if a recoverable network error occurs,
 * schedules background exponential-backoff reconnection so the server stays alive in degraded mode.
 * @param {string} uri
 * @param {{ onFailure?: (error: Error, retryDelayMs: number) => void, mongooseInstance?: typeof mongoose }} [options]
 */
export async function initDatabaseManager(
  uri,
  { onFailure = () => {}, mongooseInstance = mongoose } = {}
) {
  validateMongoUri(uri);
  managerState.isShuttingDown = false;
  managerState.autoReconnect = true;
  managerState.activeUri = uri;
  managerState.onFailure = onFailure;
  registerConnectionListeners(mongooseInstance);

  try {
    const conn = await connectDB(uri, mongooseInstance);
    return { connected: true, conn };
  } catch (err) {
    if (isMongoAuthenticationError(err)) {
      throw err;
    }
    onFailure(err, computeReconnectDelayMs(managerState.reconnectAttempts));
    scheduleReconnect(mongooseInstance);
    return { connected: false, error: err };
  }
}

/**
 * Cleanly stops reconnection timers and closes the shared Mongoose connection on shutdown.
 * @param {typeof mongoose} [mongooseInstance]
 */
export async function shutdownDatabase(mongooseInstance = mongoose) {
  managerState.isShuttingDown = true;
  managerState.autoReconnect = false;
  managerState.isReconnecting = false;
  clearReconnectTimer();
  if (mongooseInstance?.connection && mongooseInstance.connection.readyState !== 0) {
    await mongooseInstance.disconnect();
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Returns the current Mongoose connection status without exposing credentials.
 * @param {typeof mongoose} [mongooseInstance]
 */
export function getDbStatus(mongooseInstance = mongoose) {
  const conn = mongooseInstance?.connection || {};
  const readyState = typeof conn.readyState === 'number' ? conn.readyState : 0;
  const connected = readyState === 1;
  const reconnecting = !connected && (managerState.isReconnecting || readyState === 2);

  return {
    connected,
    reconnecting,
    status: connected ? 'connected' : reconnecting ? 'reconnecting' : 'disconnected',
    state: READY_STATE_LABELS[readyState] || 'unknown',
    dbName: connected ? (conn.name || null) : null,
    host: connected ? (conn.host || null) : null,
    reconnectAttempts: managerState.reconnectAttempts,
    lastConnectedAt: managerState.lastConnectedAt,
    lastDisconnectedAt: managerState.lastDisconnectedAt,
    lastErrorAt: managerState.lastErrorAt,
    error: managerState.lastDbError ? sanitizeMongoError(managerState.lastDbError) : null
  };
}

export function setLastDbError(message) {
  managerState.lastDbError = message ? sanitizeMongoError(message) : null;
  if (managerState.lastDbError) {
    managerState.lastErrorAt = new Date().toISOString();
  }
}

export function resetDatabaseManagerForTests() {
  clearReconnectTimer();
  managerState.activeUri = '';
  managerState.inFlightConnectPromise = null;
  managerState.reconnectAttempts = 0;
  managerState.autoReconnect = false;
  managerState.isReconnecting = false;
  managerState.isShuttingDown = false;
  managerState.lastDbError = null;
  managerState.lastConnectedAt = null;
  managerState.lastDisconnectedAt = null;
  managerState.lastErrorAt = null;
  managerState.onFailure = null;
}

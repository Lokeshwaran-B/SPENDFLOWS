import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createApp } from '../src/app.js';
import {
  connectDB,
  connectDBWithRetry,
  getDbStatus,
  getMongoDatabaseName,
  getMongoServerErrors,
  getMongoUriDiagnostics,
  initDatabaseManager,
  isMongoConnectionError,
  resetDatabaseManagerForTests,
  sanitizeMongoError,
  shutdownDatabase,
  validateMongoUri
} from '../src/config/db.js';
import { User } from '../src/models/User.js';
import { Project } from '../src/models/Project.js';
import { Expense } from '../src/models/Expense.js';

function requestJson(server, path) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'GET'
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: JSON.parse(body)
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('validateMongoUri rejects missing, placeholder, and non-mongodb URIs', () => {
  assert.throws(() => validateMongoUri(''), /not configured/);
  assert.throws(
    () => validateMongoUri('mongodb+srv://<username>:<password>@<cluster>.mongodb.net/spendflow'),
    /placeholder/
  );
  assert.throws(() => validateMongoUri('https://example.com'), /mongodb:\/\//);
  assert.throws(
    () => validateMongoUri('mongodb+srv://user:p@ss@cluster0.abc.mongodb.net/spendflow'),
    /unencoded "@"/
  );
  assert.doesNotThrow(() => validateMongoUri('mongodb+srv://user:pass@cluster0.abc.mongodb.net/spendflow'));
});

test('getMongoUriDiagnostics extracts safe fields without exposing password', () => {
  const diag = getMongoUriDiagnostics('mongodb+srv://my_user:s3cr@t@cluster0.abc.mongodb.net/spendflow');
  assert.equal(diag.exists, true);
  assert.equal(diag.hostname, 'cluster0.abc.mongodb.net');
  assert.equal(diag.username, 'my_user');
  assert.equal(diag.hasPlaceholder, false);
  assert.equal(diag.hasUnencodedAt, true);
  assert.equal(JSON.stringify(diag).includes('s3cr'), false);
});

test('MongoDB connections use the URI database or default to SpendFlow', () => {
  assert.equal(getMongoDatabaseName('mongodb+srv://user:pass@cluster.example.net/spendflow'), 'spendflow');
  assert.equal(getMongoDatabaseName('mongodb+srv://user:pass@cluster.example.net'), 'spendflow');
  assert.equal(
    getMongoDatabaseName('mongodb://user:pass@localhost:27017/other%20database?retryWrites=true'),
    'other database'
  );
});

test('MongoDB error messages redact credentials embedded in connection strings', () => {
  const safeError = sanitizeMongoError(
    new Error('Failed to connect mongodb+srv://private-user:private-pass@cluster.example.net/test')
  );
  assert.equal(safeError.includes('private-user'), false);
  assert.equal(safeError.includes('private-pass'), false);
  assert.match(safeError, /mongodb\+srv:\/\/\[redacted\]@cluster\.example\.net/);
});

test('MongoDB server diagnostics include sanitized per-node errors', () => {
  const error = {
    reason: {
      servers: new Map([
        [
          'cluster.example.net:27017',
          { error: new Error('TLS handshake failed') }
        ],
        ['healthy.example.net:27017', { error: null }]
      ])
    }
  };

  assert.deepEqual(getMongoServerErrors(error), [
    {
      host: 'cluster.example.net:27017',
      name: 'Error',
      code: null,
      message: 'TLS handshake failed'
    }
  ]);
});

test('connectDB delegates to mongoose.connect with expected timeout', async () => {
  let receivedUri = null;
  let receivedOpts = null;
  const mockMongoose = {
    async connect(uri, opts) {
      receivedUri = uri;
      receivedOpts = opts;
      return { connection: { host: 'mock-host', name: 'spendflow' } };
    }
  };

  const uri = 'mongodb+srv://user:pass@cluster0.abc.mongodb.net/spendflow';
  const result = await connectDB(uri, mockMongoose);

  assert.equal(receivedUri, uri);
  assert.equal(receivedOpts.serverSelectionTimeoutMS, 10000);
  assert.equal(receivedOpts.dbName, 'spendflow');
  assert.equal(result.connection.name, 'spendflow');
});

test('connectDBWithRetry retries transient failures with backoff and stops on auth failures', async () => {
  const retryDelays = [];
  let attempts = 0;
  const result = await connectDBWithRetry('mongodb+srv://user:pass@cluster0.abc.mongodb.net/spendflow', {
    async wait(milliseconds) {
      retryDelays.push(milliseconds);
    },
    async onFailure() {},
    async connect() {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('Temporary network failure');
      }
      return { connection: { name: 'spendflow' } };
    }
  });

  assert.equal(attempts, 2);
  assert.deepEqual(retryDelays, [5000]);
  assert.equal(result.connection.name, 'spendflow');

  let authAttempts = 0;
  await assert.rejects(
    () =>
      connectDBWithRetry('mongodb+srv://user:pass@cluster0.abc.mongodb.net/spendflow', {
        async connect() {
          authAttempts += 1;
          const error = new Error('Authentication failed');
          error.code = 18;
          throw error;
        },
        async wait() {
          assert.fail('Authentication failures should not be retried');
        }
      }),
    /Authentication failed/
  );
  assert.equal(authAttempts, 1);
});

test('core Mongoose schemas are registered for Users, Projects, and Expenses', () => {
  assert.equal(User.modelName, 'User');
  assert.equal(Project.modelName, 'Project');
  assert.equal(Expense.modelName, 'Expense');
  assert.ok(Expense.schema.path('auditHistory'));
  assert.ok(Expense.schema.path('voiceBatchId'));
});

test('GET /api/health returns service and database status', async () => {
  const app = createApp({
    getDbStatusFn: () => ({
      connected: true,
      state: 'connected',
      dbName: 'spendflow',
      host: 'cluster0.mongodb.net',
      error: null
    })
  });

  const server = app.listen(0);
  try {
    const res = await requestJson(server, '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.service, 'spendflow-api');
    assert.equal(res.body.phase, 1);
    assert.equal(res.body.database.connected, true);
    assert.equal(res.body.database.dbName, 'spendflow');

    const notFound = await requestJson(server, '/api/unknown');
    assert.equal(notFound.status, 404);
    assert.equal(notFound.body.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/health distinguishes connected, disconnected, and reconnecting states without leaking secrets', async () => {
  let dbState = {
    connected: false,
    reconnecting: true,
    status: 'reconnecting',
    state: 'disconnected',
    dbName: null,
    host: null,
    reconnectAttempts: 2,
    error: 'Network timeout'
  };

  const app = createApp({
    getDbStatusFn: () => dbState
  });
  const server = app.listen(0);

  try {
    const reconnectingRes = await requestJson(server, '/api/health');
    assert.equal(reconnectingRes.status, 503);
    assert.equal(reconnectingRes.body.ok, false);
    assert.equal(reconnectingRes.body.server.status, 'running');
    assert.equal(reconnectingRes.body.readiness, 'reconnecting');
    assert.equal(reconnectingRes.body.database.reconnecting, true);

    dbState = {
      connected: false,
      reconnecting: false,
      status: 'disconnected',
      state: 'disconnected',
      dbName: null,
      host: null,
      reconnectAttempts: 0,
      error: 'Connection closed'
    };
    const disconnectedRes = await requestJson(server, '/api/health');
    assert.equal(disconnectedRes.status, 503);
    assert.equal(disconnectedRes.body.ok, false);
    assert.equal(disconnectedRes.body.server.status, 'running');
    assert.equal(disconnectedRes.body.readiness, 'not_ready');
    assert.equal(disconnectedRes.body.database.connected, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('connectDB prevents duplicate concurrent connections and handles disconnect/reconnect lifecycle', async () => {
  resetDatabaseManagerForTests();
  const conn = new EventEmitter();
  conn.readyState = 0;
  conn.host = '';
  conn.name = '';

  let connectCalls = 0;
  const mockMongoose = {
    connection: conn,
    async connect() {
      connectCalls += 1;
      conn.readyState = 2;
      await new Promise((resolve) => setTimeout(resolve, 25));
      conn.readyState = 1;
      conn.host = 'mock-atlas-shard';
      conn.name = 'spendflow';
      conn.emit('connected');
      return mockMongoose;
    },
    async disconnect() {
      conn.readyState = 0;
      conn.emit('disconnected');
    }
  };

  const uri = 'mongodb+srv://user:pass@cluster0.abc.mongodb.net/spendflow';
  await Promise.all([connectDB(uri, mockMongoose), connectDB(uri, mockMongoose)]);
  assert.equal(connectCalls, 1);
  assert.equal(getDbStatus(mockMongoose).connected, true);

  // Subsequent connectDB call reuses the open connection
  await connectDB(uri, mockMongoose);
  assert.equal(connectCalls, 1);

  // Simulate driver reconnecting and recovering
  conn.readyState = 2;
  conn.emit('reconnecting');
  assert.equal(getDbStatus(mockMongoose).reconnecting, true);

  conn.readyState = 1;
  conn.emit('reconnected');
  assert.equal(getDbStatus(mockMongoose).connected, true);
  assert.equal(getDbStatus(mockMongoose).reconnecting, false);

  await shutdownDatabase(mockMongoose);
  resetDatabaseManagerForTests();
});

test('initDatabaseManager recovers gracefully when initial connection fails temporarily', async () => {
  resetDatabaseManagerForTests();
  const conn = new EventEmitter();
  conn.readyState = 0;
  let attempts = 0;
  const mockMongoose = {
    connection: conn,
    async connect() {
      attempts += 1;
      const err = new Error('Server selection timed out');
      err.name = 'MongoServerSelectionError';
      throw err;
    },
    async disconnect() {
      conn.readyState = 0;
    }
  };

  const result = await initDatabaseManager('mongodb+srv://user:pass@cluster0.abc.mongodb.net/spendflow', {
    mongooseInstance: mockMongoose
  });
  assert.equal(result.connected, false);
  assert.equal(attempts, 1);
  assert.equal(getDbStatus(mockMongoose).reconnecting, true);

  await shutdownDatabase(mockMongoose);
  resetDatabaseManagerForTests();
});

test('isMongoConnectionError distinguishes driver network failures from application errors', () => {
  const netErr = new Error('Server selection timed out');
  netErr.name = 'MongoServerSelectionError';
  assert.equal(isMongoConnectionError(netErr), true);

  const appErr = new Error('JWT_SECRET is not configured');
  assert.equal(isMongoConnectionError(appErr), false);

  const dupErr = new Error('E11000 duplicate key error');
  dupErr.code = 11000;
  assert.equal(isMongoConnectionError(dupErr), false);
});

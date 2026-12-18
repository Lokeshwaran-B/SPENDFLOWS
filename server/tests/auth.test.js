import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { seedAdminFromEnv } from '../src/scripts/seedAdmin.js';

const TEST_JWT_SECRET = 'test_phase2_jwt_secret_at_least_32_chars';

function createInMemoryStore() {
  const users = [];
  const projects = [];
  const expenses = [];

  const UserModel = {
    async findOne(query) {
      return users.find((u) => (!query.email || u.email === query.email)) || null;
    },
    async findById(id) {
      return users.find((u) => String(u._id) === String(id)) || null;
    },
    async find() {
      return [...users];
    },
    async create(doc) {
      const record = {
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        createdAt: new Date(),
        updatedAt: new Date(),
        async save() {
          this.updatedAt = new Date();
          return this;
        }
      };
      users.push(record);
      return record;
    }
  };

  const ProjectModel = {
    async find() {
      return [...projects];
    }
  };

  const ExpenseModel = {
    async find(filter = {}) {
      return expenses.filter((e) => {
        if (filter.isDeleted !== undefined && Boolean(e.isDeleted) !== filter.isDeleted) return false;
        if (filter.employeeId && String(e.employeeId) !== String(filter.employeeId)) return false;
        if (filter.projectId && String(e.projectId) !== String(filter.projectId)) return false;
        return true;
      });
    },
    async findById(id) {
      return expenses.find((e) => String(e._id) === String(id)) || null;
    }
  };

  return { users, projects, expenses, UserModel, ProjectModel, ExpenseModel };
}

function requestApi(server, method, path, { body, token } = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: raw ? JSON.parse(raw) : {}
          });
        });
      }
    );

    req.on('error', reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

test('Employee registration hashes password with bcryptjs and enforces input validation', async () => {
  const store = createInMemoryStore();
  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel
  });
  const server = app.listen(0);

  try {
    // Reject admin role escalation on employee registration
    const escalationRes = await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Mallory', email: 'mallory@company.com', password: 'Password123!', role: 'admin' }
    });
    assert.equal(escalationRes.status, 403);

    // Reject weak password
    const weakRes = await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Bob', email: 'bob@company.com', password: 'short' }
    });
    assert.equal(weakRes.status, 400);

    // Valid employee registration
    const regRes = await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Aarav Sharma', email: 'Aarav@Company.com', password: 'StrongPassword123!' }
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.body.ok, true);
    assert.ok(regRes.body.token);
    assert.equal(regRes.body.user.email, 'aarav@company.com');
    assert.equal(regRes.body.user.role, 'employee');
    assert.equal(regRes.body.user.passwordHash, undefined);

    // Verify stored passwordHash is bcrypt-hashed and not plaintext
    assert.equal(store.users.length, 1);
    assert.notEqual(store.users[0].passwordHash, 'StrongPassword123!');
    assert.equal(await bcrypt.compare('StrongPassword123!', store.users[0].passwordHash), true);

    // Duplicate email rejected
    const dupRes = await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Aarav Again', email: 'aarav@company.com', password: 'StrongPassword123!' }
    });
    assert.equal(dupRes.status, 409);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Employee and Admin login validate passwords, roles, and do not auto-create accounts', async () => {
  const store = createInMemoryStore();
  await seedAdminFromEnv(
    {
      ADMIN_NAME: 'Primary Admin',
      ADMIN_EMAIL: 'admin@spendflow.io',
      ADMIN_PASSWORD: 'AdminSecretPassword99!'
    },
    store.UserModel
  );

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel
  });
  const server = app.listen(0);

  try {
    // Register employee
    await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Priya Nair', email: 'priya@company.com', password: 'EmployeePass123!' }
    });

    // Non-existent employee login must fail and must NOT auto-create user
    const unknownEmployee = await requestApi(server, 'POST', '/api/auth/employee/login', {
      body: { email: 'ghost@company.com', password: 'EmployeePass123!' }
    });
    assert.equal(unknownEmployee.status, 401);
    assert.equal(store.users.length, 2);

    // Incorrect password handling
    const badEmployeePass = await requestApi(server, 'POST', '/api/auth/employee/login', {
      body: { email: 'priya@company.com', password: 'WrongPassword!' }
    });
    assert.equal(badEmployeePass.status, 401);

    // Valid employee login
    const okEmployee = await requestApi(server, 'POST', '/api/auth/employee/login', {
      body: { email: 'priya@company.com', password: 'EmployeePass123!' }
    });
    assert.equal(okEmployee.status, 200);
    assert.equal(okEmployee.body.user.role, 'employee');
    assert.ok(okEmployee.body.token);

    // Employee attempting admin login is rejected
    const employeeOnAdmin = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'priya@company.com', password: 'EmployeePass123!' }
    });
    assert.equal(employeeOnAdmin.status, 403);

    // Incorrect admin password
    const badAdminPass = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'WrongAdminPassword!' }
    });
    assert.equal(badAdminPass.status, 401);

    // Admin attempting employee login is rejected
    const adminOnEmployee = await requestApi(server, 'POST', '/api/auth/employee/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminSecretPassword99!' }
    });
    assert.equal(adminOnEmployee.status, 403);

    // Valid admin login
    const okAdmin = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminSecretPassword99!' }
    });
    assert.equal(okAdmin.status, 200);
    assert.equal(okAdmin.body.user.role, 'admin');
    assert.ok(okAdmin.body.token);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Authentication routes return 503 immediately when the database is disconnected', async () => {
  let queries = 0;
  const UserModel = {
    db: { readyState: 0 },
    async findOne() {
      queries += 1;
      throw new Error('Should not query a disconnected database');
    }
  };
  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    UserModel
  });
  const server = app.listen(0);

  try {
    const response = await requestApi(server, 'POST', '/api/auth/employee/login', {
      body: { email: 'employee@company.com', password: 'Password123!' }
    });

    assert.equal(response.status, 503);
    assert.equal(response.body.ok, false);
    assert.match(response.body.error, /Database is unavailable/);
    assert.equal(queries, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Authentication waits for a connecting database before querying users', async () => {
  const connection = new EventEmitter();
  connection.readyState = 2;
  const UserModel = {
    db: connection,
    async findOne() {
      return null;
    }
  };
  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    UserModel
  });
  const server = app.listen(0);

  try {
    const pendingResponse = requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@company.com', password: 'Password123!' }
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    connection.readyState = 1;
    connection.emit('connected');

    const response = await pendingResponse;
    assert.equal(response.status, 401);
    assert.equal(response.body.error, 'Invalid email or password');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Role-based route protection and strict employee expense isolation', async () => {
  const store = createInMemoryStore();
  await seedAdminFromEnv(
    {
      ADMIN_EMAIL: 'admin@spendflow.io',
      ADMIN_PASSWORD: 'AdminSecretPassword99!'
    },
    store.UserModel
  );

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel
  });
  const server = app.listen(0);

  try {
    const emp1Res = await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Employee One', email: 'emp1@company.com', password: 'Password123!' }
    });
    const emp2Res = await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Employee Two', email: 'emp2@company.com', password: 'Password123!' }
    });
    const adminRes = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminSecretPassword99!' }
    });

    const emp1Token = emp1Res.body.token;
    const emp2Token = emp2Res.body.token;
    const adminToken = adminRes.body.token;

    const projectId = new mongoose.Types.ObjectId();
    store.projects.push({
      _id: projectId,
      name: 'Office Expansion',
      code: 'OFF-01',
      budget: 50000,
      status: 'active'
    });

    const emp1ExpenseId = new mongoose.Types.ObjectId();
    const emp2ExpenseId = new mongoose.Types.ObjectId();
    store.expenses.push(
      {
        _id: emp1ExpenseId,
        employeeId: emp1Res.body.user.id,
        projectId,
        name: 'Cab to client site',
        amount: 450,
        isDeleted: false
      },
      {
        _id: emp2ExpenseId,
        employeeId: emp2Res.body.user.id,
        projectId,
        name: 'Team lunch',
        amount: 1200,
        isDeleted: false
      }
    );

    // Unauthenticated requests are blocked (401)
    assert.equal((await requestApi(server, 'GET', '/api/auth/me')).status, 401);
    assert.equal((await requestApi(server, 'GET', '/api/expenses')).status, 401);
    assert.equal((await requestApi(server, 'GET', '/api/admin/expenses')).status, 401);
    assert.equal((await requestApi(server, 'GET', '/api/admin/dashboard')).status, 401);
    assert.equal(
      (await requestApi(server, 'GET', '/api/admin/expenses', { token: 'invalid.jwt.token' })).status,
      401
    );

    // Employee blocked from all admin routes (403)
    assert.equal((await requestApi(server, 'GET', '/api/admin/expenses', { token: emp1Token })).status, 403);
    assert.equal((await requestApi(server, 'GET', '/api/admin/projects', { token: emp1Token })).status, 403);
    assert.equal((await requestApi(server, 'GET', '/api/admin/users', { token: emp1Token })).status, 403);
    assert.equal((await requestApi(server, 'GET', '/api/admin/dashboard', { token: emp1Token })).status, 403);

    // Employee 1 sees only their own expenses even if attempting employeeId query override
    const emp1List = await requestApi(
      server,
      'GET',
      `/api/expenses?employeeId=${emp2Res.body.user.id}`,
      { token: emp1Token }
    );
    assert.equal(emp1List.status, 200);
    assert.equal(emp1List.body.expenses.length, 1);
    assert.equal(String(emp1List.body.expenses[0]._id), String(emp1ExpenseId));

    // Employee 1 cannot access Employee 2's expense by ID (403)
    const emp1CrossAccess = await requestApi(server, 'GET', `/api/expenses/${emp2ExpenseId}`, {
      token: emp1Token
    });
    assert.equal(emp1CrossAccess.status, 403);

    // Employee 2 can access their own expense by ID (200)
    const emp2OwnAccess = await requestApi(server, 'GET', `/api/expenses/${emp2ExpenseId}`, {
      token: emp2Token
    });
    assert.equal(emp2OwnAccess.status, 200);
    assert.equal(emp2OwnAccess.body.expense.name, 'Team lunch');

    // Admin can access all employee and project expense records
    const adminExpenses = await requestApi(server, 'GET', '/api/admin/expenses', { token: adminToken });
    assert.equal(adminExpenses.status, 200);
    assert.equal(adminExpenses.body.expenses.length, 2);

    const adminDashboard = await requestApi(server, 'GET', '/api/admin/dashboard', { token: adminToken });
    assert.equal(adminDashboard.status, 200);
    assert.equal(adminDashboard.body.summary.employeesCount, 2);
    assert.equal(adminDashboard.body.summary.projectsCount, 1);
    assert.equal(adminDashboard.body.summary.expensesCount, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('seedAdminFromEnv requires env credentials and never hardcodes passwords', async () => {
  const store = createInMemoryStore();
  await assert.rejects(() => seedAdminFromEnv({}, store.UserModel), /ADMIN_EMAIL/);
  await assert.rejects(
    () => seedAdminFromEnv({ ADMIN_EMAIL: 'admin@spendflow.io' }, store.UserModel),
    /ADMIN_PASSWORD/
  );
  assert.equal(store.users.length, 0);
});

test('Admin and employee login recover across MongoDB disconnection and reconnection without mislabeling errors', async () => {
  const store = createInMemoryStore();
  await seedAdminFromEnv(
    {
      ADMIN_NAME: 'Primary Admin',
      ADMIN_EMAIL: 'admin@spendflow.io',
      ADMIN_PASSWORD: 'AdminSecretPassword99!'
    },
    store.UserModel
  );

  const connection = new EventEmitter();
  connection.readyState = 1;
  store.UserModel.db = connection;

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel
  });
  const server = app.listen(0);

  try {
    // Register an employee while connected
    const regRes = await requestApi(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Meera', email: 'meera@company.com', password: 'EmployeePassword123!' }
    });
    assert.equal(regRes.status, 201);

    // 1. Initial admin login succeeds
    const initialAdmin = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminSecretPassword99!' }
    });
    assert.equal(initialAdmin.status, 200);
    const adminToken = initialAdmin.body.token;

    // 2. Simulate temporary MongoDB disconnection
    connection.readyState = 0;
    connection.emit('disconnected');

    const dbDownAdmin = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminSecretPassword99!' }
    });
    assert.equal(dbDownAdmin.status, 503);
    assert.equal(dbDownAdmin.body.errorCode, 'DATABASE_UNAVAILABLE');
    assert.match(dbDownAdmin.body.error, /Database is unavailable/);

    // Authenticated endpoint returns 503 Database unavailable, NOT 401 invalid token
    const dbDownMe = await requestApi(server, 'GET', '/api/auth/me', { token: adminToken });
    assert.equal(dbDownMe.status, 503);
    assert.equal(dbDownMe.body.errorCode, 'DATABASE_UNAVAILABLE');

    // 3. Simulate MongoDB automatic reconnection
    connection.readyState = 1;
    connection.emit('reconnected');

    // Admin login and employee login succeed after reconnection
    const recoveredAdmin = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminSecretPassword99!' }
    });
    assert.equal(recoveredAdmin.status, 200);
    assert.equal(recoveredAdmin.body.user.role, 'admin');

    const recoveredEmployee = await requestApi(server, 'POST', '/api/auth/employee/login', {
      body: { email: 'meera@company.com', password: 'EmployeePassword123!' }
    });
    assert.equal(recoveredEmployee.status, 200);
    assert.equal(recoveredEmployee.body.user.role, 'employee');

    // Invalid admin credentials still return 401 (never database unavailable)
    const badAdmin = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'WrongPassword!' }
    });
    assert.equal(badAdmin.status, 401);
    assert.equal(badAdmin.body.errorCode, 'INVALID_CREDENTIALS');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Admin login does not misclassify unrelated server exceptions as database unavailable', async () => {
  const store = createInMemoryStore();
  await seedAdminFromEnv(
    {
      ADMIN_NAME: 'Primary Admin',
      ADMIN_EMAIL: 'admin@spendflow.io',
      ADMIN_PASSWORD: 'AdminSecretPassword99!'
    },
    store.UserModel
  );
  const connection = new EventEmitter();
  connection.readyState = 1;
  store.UserModel.db = connection;

  // Missing jwtSecret triggers a configuration error after DB lookup succeeds
  const app = createApp({
    jwtSecret: '',
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel
  });
  const server = app.listen(0);

  try {
    const res = await requestApi(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminSecretPassword99!' }
    });
    assert.equal(res.status, 500);
    assert.equal(res.body.errorCode, 'INTERNAL_SERVER_ERROR');
    assert.equal(res.body.error.includes('Database is unavailable'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

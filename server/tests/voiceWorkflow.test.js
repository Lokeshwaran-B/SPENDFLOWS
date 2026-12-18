import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { seedAdminFromEnv } from '../src/scripts/seedAdmin.js';
import {
  createGeminiExpenseService,
  validateExtractedExpensesPayload
} from '../src/services/geminiExpenseService.js';

const TEST_JWT_SECRET = 'test_phase3_voice_workflow_secret_32_chars';

function createWorkflowStore() {
  const users = [];
  const projects = [];
  const expenses = [];
  const audioSessions = [];

  function wrapDoc(collection, doc) {
    return {
      ...doc,
      async save() {
        this.updatedAt = new Date();
        const idx = collection.findIndex((item) => String(item._id) === String(this._id));
        if (idx >= 0) {
          collection[idx] = this;
        }
        return this;
      },
      async populate() {
        return this;
      },
      toObject() {
        return { ...this };
      },
      toJSON() {
        const copy = { ...this };
        delete copy.tempFilePath;
        return copy;
      }
    };
  }

  function makeQuery(items) {
    let result = [...items];
    const q = {
      populate() {
        return q;
      },
      sort() {
        return q;
      },
      session() {
        return q;
      },
      then(resolve, reject) {
        return Promise.resolve(result).then(resolve, reject);
      }
    };
    return q;
  }

  const UserModel = {
    async findOne(query) {
      return users.find((u) => !query.email || u.email === query.email) || null;
    },
    async findById(id) {
      return users.find((u) => String(u._id) === String(id)) || null;
    },
    find() {
      return makeQuery(users);
    },
    async create(doc) {
      const record = wrapDoc(users, {
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        createdAt: new Date(),
        updatedAt: new Date()
      });
      users.push(record);
      return record;
    }
  };

  const ProjectModel = {
    find(filter = {}) {
      const matched = projects.filter((p) => {
        if (filter.status && p.status !== filter.status) return false;
        if (
          filter.assignedEmployees &&
          !(p.assignedEmployees || []).some((id) => String(id) === String(filter.assignedEmployees))
        ) {
          return false;
        }
        return true;
      });
      return makeQuery(matched);
    },
    findById(id) {
      const found = projects.find((p) => String(p._id) === String(id)) || null;
      return {
        session() {
          return Promise.resolve(found);
        },
        then(resolve, reject) {
          return Promise.resolve(found).then(resolve, reject);
        }
      };
    },
    async create(doc) {
      const record = wrapDoc(projects, {
        _id: new mongoose.Types.ObjectId(),
        approvedSpent: 0,
        pendingReserved: 0,
        rejectedAmount: 0,
        remainingBudget: doc.budget,
        availableBudgetAfterPending: doc.budget,
        assignedEmployees: [],
        ...doc,
        createdAt: new Date(),
        updatedAt: new Date()
      });
      projects.push(record);
      return record;
    },
    async findByIdAndUpdate(id, update) {
      const proj = projects.find((p) => String(p._id) === String(id));
      if (!proj) return null;
      Object.assign(proj, update.$set || {});
      return proj;
    }
  };

  const AudioSessionModel = {
    async countDocuments() {
      return audioSessions.length;
    },
    async findOne(query = {}) {
      return (
        audioSessions.find((s) => {
          if (query.sessionCode && s.sessionCode !== query.sessionCode) return false;
          if (query.employeeId && String(s.employeeId) !== String(query.employeeId)) return false;
          if (query.idempotencyKey && s.idempotencyKey !== query.idempotencyKey) return false;
          return true;
        }) || null
      );
    },
    async findById(id) {
      return audioSessions.find((s) => String(s._id) === String(id)) || null;
    },
    find(filter = {}) {
      const matched = audioSessions.filter(
        (s) => !filter.employeeId || String(s.employeeId) === String(filter.employeeId)
      );
      return makeQuery(matched);
    },
    async create(doc) {
      const record = wrapDoc(audioSessions, {
        _id: new mongoose.Types.ObjectId(),
        audioDeleted: false,
        audioDeletedAt: null,
        audioDeletionError: '',
        extractedExpenses: [],
        confirmedExpenseIds: [],
        ...doc,
        createdAt: new Date(),
        updatedAt: new Date()
      });
      audioSessions.push(record);
      return record;
    },
    async findOneAndUpdate(filter, update) {
      const found = audioSessions.find(
        (s) => String(s._id) === String(filter._id) && s.status === filter.status
      );
      if (!found) return null;
      Object.assign(found, update.$set || {});
      return found;
    }
  };

  const ExpenseModel = {
    find(filter = {}) {
      const matched = expenses.filter((e) => {
        if (filter._id && String(e._id) !== String(filter._id)) return false;
        if (filter.isDeleted !== undefined && Boolean(e.isDeleted) !== filter.isDeleted) return false;
        if (filter.employeeId && String(e.employeeId) !== String(filter.employeeId)) return false;
        if (filter.projectId && String(e.projectId) !== String(filter.projectId)) return false;
        if (filter.audioSessionId && String(e.audioSessionId) !== String(filter.audioSessionId))
          return false;
        if (filter.status && e.status !== filter.status) return false;
        if (filter.category && e.category !== filter.category) return false;
        if (filter.submissionSource && e.submissionSource !== filter.submissionSource) return false;
        return true;
      });
      return makeQuery(matched);
    },
    findById(id) {
      const found = expenses.find((e) => String(e._id) === String(id)) || null;
      const q = {
        populate() {
          return q;
        },
        then(resolve, reject) {
          return Promise.resolve(found).then(resolve, reject);
        }
      };
      return q;
    },
    async create(doc) {
      const record = wrapDoc(expenses, {
        _id: new mongoose.Types.ObjectId(),
        auditHistory: [],
        ...doc,
        createdAt: new Date(),
        updatedAt: new Date()
      });
      expenses.push(record);
      return record;
    },
    async findOneAndUpdate(filter, update) {
      const found = expenses.find(
        (expense) =>
          String(expense._id) === String(filter._id) &&
          (!filter.status || expense.status === filter.status) &&
          (!filter.proofFilename || expense.proofFilename === filter.proofFilename)
      );
      if (!found) return null;
      Object.assign(found, update.$set || {});
      for (const [field, value] of Object.entries(update.$inc || {})) {
        found[field] = (Number(found[field]) || 0) + value;
      }
      return found;
    },
    async deleteMany(filter) {
      const ids = new Set((filter._id?.$in || []).map(String));
      const before = expenses.length;
      for (let index = expenses.length - 1; index >= 0; index -= 1) {
        if (ids.has(String(expenses[index]._id))) expenses.splice(index, 1);
      }
      return { deletedCount: before - expenses.length };
    }
  };

  return {
    users,
    projects,
    expenses,
    audioSessions,
    UserModel,
    ProjectModel,
    ExpenseModel,
    AudioSessionModel
  };
}

function requestJson(server, method, reqPath, { body, token } = {}) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    if (token) headers.Authorization = `Bearer ${token}`;

    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => {
        raw += c;
      });
      res.on('end', () => {
        resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : {} });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function requestMultipart(server, method, reqPath, { formData, token } = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(`http://127.0.0.1:${server.address().port}${reqPath}`, {
    method,
    headers,
    body: formData
  });
  return { status: response.status, body: await response.json() };
}

async function requestBinary(server, reqPath, token) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${reqPath}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
}

async function uploadMultipartAudio(server, { token, projectId, filename, contentType, buffer, idempotencyKey }) {
  const { port } = server.address();
  const form = new FormData();
  form.append('projectId', projectId);
  form.append('audio', new Blob([buffer], { type: contentType }), filename);

  const headers = { Authorization: `Bearer ${token}` };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  const res = await fetch(`http://127.0.0.1:${port}/api/audio-expenses/upload`, {
    method: 'POST',
    headers,
    body: form
  });
  return { status: res.status, body: await res.json() };
}

test('End-to-end voice expense workflow: Arun -> Client A -> Gemini -> Confirm -> Admin Approve/Reject -> Project Budget', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spendflow-audio-test-'));
  const proofDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spendflow-proof-test-'));
  const store = createWorkflowStore();

  await seedAdminFromEnv(
    {
      ADMIN_NAME: 'Admin Lokesh',
      ADMIN_EMAIL: 'admin@spendflow.io',
      ADMIN_PASSWORD: 'AdminPassword123!'
    },
    store.UserModel
  );

  const mockGeminiService = {
    async processAudioFile() {
      return validateExtractedExpensesPayload({
        transcript: 'Innaiku Client A project-ku client meeting travel 500 rupees, workshop materials 2000 rupees, lunch 800 rupees spend pannirukken.',
        detectedLanguages: ['Tanglish', 'English'],
        expenses: [
          {
            category: 'Travel',
            amount: 500,
            currency: 'INR',
            description: 'Client meeting travel',
            expenseDate: '2026-12-18',
            _id: 'malicious_ai_id',
            status: 'approved'
          },
          {
            category: 'Materials',
            amount: 2000,
            currency: 'INR',
            description: 'Workshop materials',
            expenseDate: '2026-12-18'
          },
          {
            category: 'Food',
            amount: 800,
            currency: 'INR',
            description: 'Lunch',
            expenseDate: '2026-12-18'
          }
        ],
        totalAmount: 999999
      });
    }
  };

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    uploadDir: tempDir,
    geminiService: mockGeminiService,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel,
    AudioSessionModel: store.AudioSessionModel,
    paymentProofUploadDir: proofDir
  });
  const server = app.listen(0);

  try {
    // Register Arun & another employee Priya
    const arunRes = await requestJson(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Arun', email: 'arun@company.com', password: 'ArunPassword123!' }
    });
    const priyaRes = await requestJson(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Priya', email: 'priya@company.com', password: 'PriyaPassword123!' }
    });
    const adminRes = await requestJson(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin@spendflow.io', password: 'AdminPassword123!' }
    });

    const arunToken = arunRes.body.token;
    const priyaToken = priyaRes.body.token;
    const adminToken = adminRes.body.token;

    // Create Client A project (Budget = 1,00,000) and assign ONLY Arun
    const projRes = await requestJson(server, 'POST', '/api/admin/projects', {
      token: adminToken,
      body: {
        name: 'Client A Website Development',
        code: 'CLIENT-A',
        budget: 100000,
        assignedEmployees: [arunRes.body.user.id]
      }
    });
    assert.equal(projRes.status, 201);
    const clientAId = projRes.body.project._id;

    // Unassigned employee Priya cannot access or upload to Client A
    const priyaProjects = await requestJson(server, 'GET', '/api/projects', { token: priyaToken });
    assert.equal(priyaProjects.body.projects.length, 0);

    const priyaUpload = await uploadMultipartAudio(server, {
      token: priyaToken,
      projectId: String(clientAId),
      filename: 'unassigned.webm',
      contentType: 'audio/webm',
      buffer: Buffer.from('FAKE_WEBM_DATA')
    });
    assert.equal(priyaUpload.status, 403);
    assert.equal(fs.readdirSync(tempDir).length, 0);

    // 1. Arun uploads audio successfully (with idempotency key)
    const uploadRes = await uploadMultipartAudio(server, {
      token: arunToken,
      projectId: String(clientAId),
      filename: 'arun-expenses.mp3',
      contentType: 'audio/mpeg',
      buffer: Buffer.from('FAKE_MP3_AUDIO_BYTES'),
      idempotencyKey: 'arun-upload-1'
    });
    assert.equal(uploadRes.status, 201);
    const sessionId = uploadRes.body.session._id;
    assert.equal(uploadRes.body.session.status, 'uploaded');
    assert.equal(uploadRes.body.session.tempFilePath, undefined); // internal path never exposed

    // Duplicate upload with same idempotencyKey returns existing session without creating new file
    const dupUploadRes = await uploadMultipartAudio(server, {
      token: arunToken,
      projectId: String(clientAId),
      filename: 'arun-expenses.mp3',
      contentType: 'audio/mpeg',
      buffer: Buffer.from('FAKE_MP3_AUDIO_BYTES'),
      idempotencyKey: 'arun-upload-1'
    });
    assert.equal(dupUploadRes.status, 200);
    assert.equal(dupUploadRes.body.duplicate, true);
    assert.equal(store.audioSessions.length, 1);

    // 2 & 3. Transcription + Gemini extraction returns 3 editable items (never trusting AI total or injected _id/status)
    const processRes = await requestJson(server, 'POST', `/api/audio-expenses/${sessionId}/process`, {
      token: arunToken,
      body: {}
    });
    assert.equal(processRes.status, 200);
    assert.equal(processRes.body.session.status, 'extracted');
    assert.equal(processRes.body.session.audioDeleted, true);
    assert.equal(processRes.body.session.tempFilePath, undefined);
    assert.equal(fs.readdirSync(tempDir).length, 0);
    assert.equal(processRes.body.session.extractedExpenses.length, 3);
    assert.equal(processRes.body.session.extractedTotalAmount, 3300);
    // 4. Before confirmation, zero Expense documents exist
    assert.equal(store.expenses.length, 0);

    // 5 & 6. Arun confirms -> 3 separate Expense documents created, temp audio deleted
    const confirmedRows = processRes.body.session.extractedExpenses.map((expense) => ({
      ...expense,
      paymentType: 'UPI / GPay'
    }));
    const invalidProofForm = new FormData();
    invalidProofForm.append('expenses', JSON.stringify(confirmedRows));
    invalidProofForm.append('confirmIdempotencyKey', 'confirm-1');
    invalidProofForm.append(
      'proof_0',
      new Blob(['not a PDF'], { type: 'application/pdf' }),
      'invalid-proof.pdf'
    );
    const invalidProof = await requestMultipart(
      server,
      'POST',
      `/api/audio-expenses/${sessionId}/confirm`,
      { token: arunToken, formData: invalidProofForm }
    );
    assert.equal(invalidProof.status, 400);
    assert.equal(store.audioSessions[0].status, 'extracted');
    assert.equal(store.expenses.length, 0);
    assert.equal(fs.readdirSync(proofDir).length, 0);

    const confirmForm = new FormData();
    confirmForm.append('expenses', JSON.stringify(confirmedRows));
    confirmForm.append('confirmIdempotencyKey', 'confirm-1');
    confirmedRows.forEach((_expense, index) => {
      confirmForm.append(
        `proof_${index}`,
        new Blob([`%PDF-1.7\npayment proof ${index}`], { type: 'application/pdf' }),
        `expense-${index}.pdf`
      );
    });
    const confirmRes = await requestMultipart(
      server,
      'POST',
      `/api/audio-expenses/${sessionId}/confirm`,
      { token: arunToken, formData: confirmForm }
    );
    assert.equal(confirmRes.status, 201);
    assert.equal(confirmRes.body.expenses.length, 3);
    assert.equal(confirmRes.body.session.audioDeleted, true);
    assert.equal(fs.readdirSync(tempDir).length, 0);
    assert.equal(fs.readdirSync(proofDir).length, 3);
    assert.deepEqual(
      confirmRes.body.expenses.map((expense) => expense.proofOriginalName),
      ['expense-0.pdf', 'expense-1.pdf', 'expense-2.pdf']
    );
    assert.ok(confirmRes.body.expenses.every((expense) => expense.status === 'pending'));
    assert.ok(confirmRes.body.expenses.every((expense) => expense.submissionSource === 'voice'));
    assert.ok(confirmRes.body.expenses.every((expense) => String(expense.audioSessionId) === String(sessionId)));

    // Duplicate confirmation does NOT create duplicate records
    const duplicateConfirmForm = new FormData();
    duplicateConfirmForm.append('expenses', JSON.stringify(confirmedRows));
    duplicateConfirmForm.append(
      'proof_0',
      new Blob(['%PDF-1.7\nduplicate'], { type: 'application/pdf' }),
      'duplicate.pdf'
    );
    const dupConfirmRes = await requestMultipart(
      server,
      'POST',
      `/api/audio-expenses/${sessionId}/confirm`,
      { token: arunToken, formData: duplicateConfirmForm }
    );
    assert.equal(dupConfirmRes.status, 200);
    assert.equal(dupConfirmRes.body.alreadyConfirmed, true);
    assert.equal(store.expenses.length, 3);
    assert.equal(fs.readdirSync(proofDir).length, 3);

    // 7. Employee dashboard shows 3 pending expenses (₹3,300)
    const arunDash = await requestJson(server, 'GET', '/api/expenses', { token: arunToken });
    assert.equal(arunDash.status, 200);
    assert.equal(arunDash.body.expenses.length, 3);
    assert.equal(arunDash.body.summary.pendingAmount, 3300);

    // Priya cannot see Arun's expenses or audio session
    const priyaDash = await requestJson(server, 'GET', '/api/expenses', { token: priyaToken });
    assert.equal(priyaDash.body.expenses.length, 0);
    const priyaSess = await requestJson(server, 'GET', `/api/audio-expenses/${sessionId}`, {
      token: priyaToken
    });
    assert.equal(priyaSess.status, 403);

    // Arun cannot approve expenses (403)
    const travelExpense = store.expenses.find((e) => e.category === 'Travel');
    const materialsExpense = store.expenses.find((e) => e.category === 'Materials');
    const lunchExpense = store.expenses.find((e) => e.category === 'Food');
    const unauthorizedProof = await requestJson(
      server,
      'GET',
      `/api/expenses/${travelExpense._id}/payment-proof`,
      { token: priyaToken }
    );
    assert.equal(unauthorizedProof.status, 403);
    const adminProofView = await requestBinary(
      server,
      `/api/expenses/${travelExpense._id}/payment-proof`,
      adminToken
    );
    assert.equal(adminProofView.status, 200);
    assert.match(adminProofView.body.toString(), /^%PDF-/);
    const ownerProofView = await requestBinary(
      server,
      `/api/expenses/${travelExpense._id}/payment-proof`,
      arunToken
    );
    assert.equal(ownerProofView.status, 200);

    const arunApproveAttempt = await requestJson(
      server,
      'PATCH',
      `/api/admin/expenses/${travelExpense._id}/approve`,
      { token: arunToken }
    );
    assert.equal(arunApproveAttempt.status, 403);

    // 8. Admin sees all 3 pending expenses and session details
    const adminExpenses = await requestJson(server, 'GET', '/api/admin/expenses', { token: adminToken });
    assert.equal(adminExpenses.status, 200);
    assert.equal(adminExpenses.body.expenses.length, 3);

    // 9. Admin approves Travel (₹500) and Materials (₹2,000) via bulk/individual
    const app1 = await requestJson(server, 'PATCH', `/api/admin/expenses/${travelExpense._id}/approve`, {
      token: adminToken,
      body: { note: 'Verified travel' }
    });
    assert.equal(app1.status, 200);
    assert.equal(travelExpense.proofFilename, '');
    assert.ok(travelExpense.proofRemovedAt);
    assert.equal(fs.readdirSync(proofDir).length, 2);
    const app2 = await requestJson(
      server,
      'PATCH',
      `/api/admin/expenses/${materialsExpense._id}/approve`,
      { token: adminToken, body: { note: 'Verified materials' } }
    );
    assert.equal(app2.status, 200);
    assert.equal(materialsExpense.proofFilename, '');
    assert.ok(materialsExpense.proofRemovedAt);
    assert.equal(fs.readdirSync(proofDir).length, 1);

    // 10. Rejecting without a reason fails (400); rejecting Lunch (₹800) with reason succeeds
    const rejectMissingReason = await requestJson(
      server,
      'PATCH',
      `/api/admin/expenses/${lunchExpense._id}/reject`,
      { token: adminToken, body: { rejectionReason: '   ' } }
    );
    assert.equal(rejectMissingReason.status, 400);

    const rejectLunch = await requestJson(
      server,
      'PATCH',
      `/api/admin/expenses/${lunchExpense._id}/reject`,
      { token: adminToken, body: { rejectionReason: 'Meals not covered for local client visit' } }
    );
    assert.equal(rejectLunch.status, 200);
    assert.ok(lunchExpense.proofFilename);
    assert.equal(fs.readdirSync(proofDir).length, 1);
    const rejectedProofRetained = await requestBinary(
      server,
      `/api/expenses/${lunchExpense._id}/payment-proof`,
      adminToken
    );
    assert.equal(rejectedProofRetained.status, 200);

    // 11. Employee dashboard reflects updated statuses
    const arunUpdatedDash = await requestJson(server, 'GET', '/api/expenses', { token: arunToken });
    assert.equal(arunUpdatedDash.body.summary.approvedAmount, 2500);
    assert.equal(arunUpdatedDash.body.summary.rejectedAmount, 800);
    assert.equal(arunUpdatedDash.body.summary.pendingAmount, 0);

    // 12 & 13. Project approved spending = ₹2,500, remaining budget = ₹97,500
    const adminProjects = await requestJson(server, 'GET', '/api/admin/projects', { token: adminToken });
    const clientA = adminProjects.body.projects[0];
    assert.equal(clientA.approvedSpent, 2500);
    assert.equal(clientA.pendingReserved, 0);
    assert.equal(clientA.rejectedAmount, 800);
    assert.equal(clientA.remainingBudget, 97500);
    assert.equal(clientA.availableBudgetAfterPending, 97500);

    // Audit records exist for every expense decision
    assert.equal(travelExpense.auditHistory.length, 2);
    assert.equal(travelExpense.auditHistory[1].action, 'approved');
    assert.equal(lunchExpense.auditHistory.length, 2);
    assert.equal(lunchExpense.auditHistory[1].action, 'rejected');
    assert.equal(lunchExpense.rejectionReason, 'Meals not covered for local client visit');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(proofDir, { recursive: true, force: true });
  }
});

test('Payment proof is mandatory and must match the expense amount before submitting to admin', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spendflow-proof-verify-audio-'));
  const proofDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spendflow-proof-verify-files-'));
  const store = createWorkflowStore();

  const mockGeminiService = {
    async processAudioFile() {
      return validateExtractedExpensesPayload({
        transcript: 'Development server expense 30000 rupees',
        expenses: [
          {
            category: 'Development',
            amount: 10000,
            currency: 'INR',
            description: 'Development server',
            expenseDate: '2026-12-18'
          }
        ]
      });
    },
    async verifyPaymentProofAmount({ expectedAmount, expectedCurrency = 'INR' }) {
      const detectedAmount = 30000;
      const expectedRounded = Math.round(Number(expectedAmount) * 100) / 100;
      return {
        amountVisible: true,
        detectedAmount,
        expectedAmount: expectedRounded,
        currency: expectedCurrency,
        paymentApp: 'GPay',
        notes: 'Read ₹30,000 from GPay screenshot',
        matches: Math.abs(detectedAmount - expectedRounded) < 0.01
      };
    }
  };

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    uploadDir: tempDir,
    paymentProofUploadDir: proofDir,
    geminiService: mockGeminiService,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel,
    AudioSessionModel: store.AudioSessionModel
  });
  const server = app.listen(0);

  try {
    const empRes = await requestJson(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Lokesh', email: 'lokesh-proof@company.com', password: 'Password123!' }
    });
    const token = empRes.body.token;
    const project = await store.ProjectModel.create({
      name: 'ISSM WEBSITE',
      code: 'CLIENT-3',
      budget: 100000,
      status: 'active',
      assignedEmployees: [empRes.body.user.id]
    });

    const uploadRes = await uploadMultipartAudio(server, {
      token,
      projectId: String(project._id),
      filename: 'voice.webm',
      contentType: 'audio/webm',
      buffer: Buffer.from('WEBM_AUDIO_BYTES')
    });
    const sessionId = uploadRes.body.session._id;

    const procRes = await requestJson(server, 'POST', `/api/audio-expenses/${sessionId}/process`, {
      token,
      body: {}
    });
    assert.equal(procRes.status, 200);

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    // 1. Verify-proof detects mismatch when entered amount is 10000 and GPay proof shows 30000
    const mismatchVerifyForm = new FormData();
    mismatchVerifyForm.append('proof', new Blob([pngHeader], { type: 'image/png' }), 'gpay.png');
    mismatchVerifyForm.append('expectedAmount', '10000');
    mismatchVerifyForm.append('expectedCurrency', 'INR');
    const mismatchVerify = await requestMultipart(server, 'POST', '/api/audio-expenses/verify-proof', {
      token,
      formData: mismatchVerifyForm
    });
    assert.equal(mismatchVerify.status, 200);
    assert.equal(mismatchVerify.body.verification.detectedAmount, 30000);
    assert.equal(mismatchVerify.body.verification.matches, false);

    // 2. Confirm without proof fails (400 mandatory)
    const missingProofForm = new FormData();
    missingProofForm.append('expenses', JSON.stringify(procRes.body.session.extractedExpenses));
    const missingProofRes = await requestMultipart(
      server,
      'POST',
      `/api/audio-expenses/${sessionId}/confirm`,
      { token, formData: missingProofForm }
    );
    assert.equal(missingProofRes.status, 400);
    assert.match(missingProofRes.body.error, /mandatory/i);
    assert.equal(store.expenses.length, 0);

    // 3. Confirm with mismatched amount (10000 vs proof 30000) fails (400) and leaves no files/expenses
    const mismatchConfirmForm = new FormData();
    mismatchConfirmForm.append('expenses', JSON.stringify(procRes.body.session.extractedExpenses));
    mismatchConfirmForm.append('proof_0', new Blob([pngHeader], { type: 'image/png' }), 'gpay.png');
    const mismatchConfirmRes = await requestMultipart(
      server,
      'POST',
      `/api/audio-expenses/${sessionId}/confirm`,
      { token, formData: mismatchConfirmForm }
    );
    assert.equal(mismatchConfirmRes.status, 400);
    assert.match(mismatchConfirmRes.body.error, /does not match/i);
    assert.equal(store.expenses.length, 0);
    assert.equal(fs.readdirSync(proofDir).length, 0);

    // 4. Updating amount to 30000 matches GPay proof and succeeds (201)
    const matchingRows = procRes.body.session.extractedExpenses.map((row) => ({
      ...row,
      amount: 30000,
      paymentType: 'UPI / GPay'
    }));
    const matchConfirmForm = new FormData();
    matchConfirmForm.append('expenses', JSON.stringify(matchingRows));
    matchConfirmForm.append('proof_0', new Blob([pngHeader], { type: 'image/png' }), 'gpay.png');
    const matchConfirmRes = await requestMultipart(
      server,
      'POST',
      `/api/audio-expenses/${sessionId}/confirm`,
      { token, formData: matchConfirmForm }
    );
    assert.equal(matchConfirmRes.status, 201);
    assert.equal(store.expenses.length, 1);
    assert.equal(store.expenses[0].amount, 30000);
    assert.equal(fs.readdirSync(proofDir).length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(proofDir, { recursive: true, force: true });
  }
});

test('Rejects invalid audio files, invalid AI JSON extraction, and failed processing without creating partial expenses', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spendflow-audio-err-'));
  const store = createWorkflowStore();

  let shouldFailProcessing = true;
  const flakyGeminiService = {
    async processAudioFile() {
      if (shouldFailProcessing) {
        throw new Error('Upstream Gemini API timeout');
      }
      return validateExtractedExpensesPayload({
        transcript: 'Travel 400 rupees',
        expenses: [
          { category: 'Travel', amount: 400, currency: 'INR', description: 'Bus fare', expenseDate: '2026-12-18' }
        ]
      });
    }
  };

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    uploadDir: tempDir,
    maxAudioSizeMb: 1,
    geminiService: flakyGeminiService,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel,
    AudioSessionModel: store.AudioSessionModel
  });
  const server = app.listen(0);

  try {
    const empRes = await requestJson(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Karthik', email: 'karthik@company.com', password: 'Password123!' }
    });
    const token = empRes.body.token;
    const proj = await store.ProjectModel.create({
      name: 'Beta Project',
      code: 'BETA-1',
      budget: 10000,
      status: 'active',
      assignedEmployees: [empRes.body.user.id]
    });

    // Reject unsupported file format
    const badMime = await uploadMultipartAudio(server, {
      token,
      projectId: String(proj._id),
      filename: 'notes.txt',
      contentType: 'text/plain',
      buffer: Buffer.from('not audio')
    });
    assert.equal(badMime.status, 400);

    // Reject empty audio
    const emptyAudio = await uploadMultipartAudio(server, {
      token,
      projectId: String(proj._id),
      filename: 'empty.wav',
      contentType: 'audio/wav',
      buffer: Buffer.alloc(0)
    });
    assert.equal(emptyAudio.status, 400);

    // Reject oversized audio (> 1 MB limit in test)
    const oversized = await uploadMultipartAudio(server, {
      token,
      projectId: String(proj._id),
      filename: 'huge.mp3',
      contentType: 'audio/mpeg',
      buffer: Buffer.alloc(1024 * 1024 + 100, 1)
    });
    assert.equal(oversized.status, 413);

    // Upload valid audio -> fail AI processing -> zero partial expenses -> retry succeeds
    const validUpload = await uploadMultipartAudio(server, {
      token,
      projectId: String(proj._id),
      filename: 'valid.wav',
      contentType: 'audio/wav',
      buffer: Buffer.from('RIFF_WAV_DATA')
    });
    assert.equal(validUpload.status, 201);
    const sessionId = validUpload.body.session._id;

    const failedProcess = await requestJson(server, 'POST', `/api/audio-expenses/${sessionId}/process`, {
      token,
      body: {}
    });
    assert.equal(failedProcess.status, 422);
    assert.equal(failedProcess.body.session.status, 'failed');
    assert.equal(store.expenses.length, 0);

    // Confirming a failed session is blocked
    const confirmFailed = await requestJson(server, 'POST', `/api/audio-expenses/${sessionId}/confirm`, {
      token,
      body: { expenses: [{ category: 'Travel', amount: 400, description: 'Bus' }] }
    });
    assert.equal(confirmFailed.status, 400);
    assert.equal(store.expenses.length, 0);

    // Retry succeeds cleanly
    shouldFailProcessing = false;
    const retryProcess = await requestJson(server, 'POST', `/api/audio-expenses/${sessionId}/process`, {
      token,
      body: { forceReprocess: true }
    });
    assert.equal(retryProcess.status, 200);
    assert.equal(retryProcess.body.session.status, 'extracted');

    // Invalid AI payload validator checks
    assert.throws(
      () =>
        validateExtractedExpensesPayload({
          transcript: 'Travel',
          expenses: [{ category: 'Travel', amount: 0, description: 'Missing amount' }]
        }),
      /invalid amount/i
    );
    assert.throws(
      () => validateExtractedExpensesPayload({ transcript: '', expenses: [] }),
      /empty transcript/i
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Gemini service enforces configured timeout, retries transient errors safely, and preserves temp audio on failure', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spendflow-gemini-timeout-'));
  const store = createWorkflowStore();

  // 1. Verify timeout fires cleanly when Gemini stalls and preserves temp audio + zero expenses
  let callCountTimeout = 0;
  const stallingClient = {
    models: {
      generateContent({ config }) {
        callCountTimeout += 1;
        return new Promise((_resolve, reject) => {
          config.abortSignal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
    }
  };

  const timeoutGeminiService = createGeminiExpenseService({
    model: 'gemini-2.5-flash',
    timeoutMs: 40,
    maxRetries: 1,
    retryDelayMs: 10,
    aiClient: stallingClient
  });

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    uploadDir: tempDir,
    geminiService: timeoutGeminiService,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel,
    AudioSessionModel: store.AudioSessionModel
  });
  const server = app.listen(0);

  try {
    const empRes = await requestJson(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Meera', email: 'meera@company.com', password: 'Password123!' }
    });
    const token = empRes.body.token;
    const proj = await store.ProjectModel.create({
      name: 'Gamma Project',
      code: 'GAMMA-1',
      budget: 25000,
      status: 'active',
      assignedEmployees: [empRes.body.user.id]
    });

    const uploadRes = await uploadMultipartAudio(server, {
      token,
      projectId: String(proj._id),
      filename: 'meera.webm',
      contentType: 'audio/webm',
      buffer: Buffer.from('WEBM_TEST_AUDIO')
    });
    assert.equal(uploadRes.status, 201);
    const sessionId = uploadRes.body.session._id;

    const timedOutProcess = await requestJson(server, 'POST', `/api/audio-expenses/${sessionId}/process`, {
      token,
      body: {}
    });
    assert.equal(timedOutProcess.status, 504);
    assert.match(timedOutProcess.body.error, /Upstream Gemini API timeout/i);
    assert.equal(callCountTimeout, 2); // initial attempt + 1 retry
    assert.equal(timedOutProcess.body.session.status, 'failed');
    assert.equal(store.expenses.length, 0);
    assert.equal(fs.readdirSync(tempDir).length, 1); // temp audio preserved on failure

    // 2. Verify retry succeeds on transient 503 without creating duplicate sessions or expenses
    let transientAttempts = 0;
    const transientClient = {
      models: {
        async generateContent() {
          transientAttempts += 1;
          if (transientAttempts === 1) {
            const err = new Error('Service temporarily unavailable');
            err.status = 503;
            throw err;
          }
          return {
            text: JSON.stringify({
              transcript: 'Auto fare 150 rupees',
              detectedLanguages: ['English'],
              expenses: [
                {
                  category: 'Travel',
                  amount: 150,
                  currency: 'INR',
                  description: 'Auto fare',
                  expenseDate: '2026-12-18'
                }
              ]
            })
          };
        }
      }
    };

    const retryService = createGeminiExpenseService({
      model: 'gemini-2.5-flash',
      timeoutMs: 1000,
      maxRetries: 2,
      retryDelayMs: 5,
      aiClient: transientClient
    });
    const sessionRecord = store.audioSessions[0];
    const extracted = await retryService.processAudioFile({
      filePath: sessionRecord.tempFilePath,
      mimeType: 'audio/webm',
      projectName: 'Gamma Project'
    });
    assert.equal(transientAttempts, 2);
    assert.equal(extracted.expenses.length, 1);
    assert.equal(extracted.totalAmount, 150);
    assert.equal(store.expenses.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Vercel Blob storage lifecycle deletes temp audio after extraction and deletes proof on admin approval', async () => {
  const store = createWorkflowStore();
  await seedAdminFromEnv(
    {
      ADMIN_EMAIL: 'admin-blob@spendflow.io',
      ADMIN_PASSWORD: 'AdminBlobPassword123!'
    },
    store.UserModel
  );

  const blobObjects = new Map();
  const mockBlobClient = {
    async put(pathname, body, options = {}) {
      const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
      const url = `https://demo-store.private.blob.vercel-storage.com/${pathname}`;
      blobObjects.set(url, {
        pathname,
        buffer,
        contentType: options.contentType || 'application/octet-stream'
      });
      return { url, pathname };
    },
    async get(urlOrPathname) {
      let key = urlOrPathname;
      if (!blobObjects.has(key)) {
        for (const [candidateUrl, entry] of blobObjects.entries()) {
          if (entry.pathname === urlOrPathname) {
            key = candidateUrl;
            break;
          }
        }
      }
      const entry = blobObjects.get(key);
      if (!entry) return null;
      return {
        statusCode: 200,
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(entry.buffer);
            controller.close();
          }
        }),
        blob: {
          url: key,
          pathname: entry.pathname,
          contentType: entry.contentType,
          size: entry.buffer.length
        }
      };
    },
    async del(urlOrPathname) {
      if (blobObjects.has(urlOrPathname)) {
        blobObjects.delete(urlOrPathname);
        return;
      }
      for (const [candidateUrl, entry] of blobObjects.entries()) {
        if (entry.pathname === urlOrPathname) {
          blobObjects.delete(candidateUrl);
        }
      }
    }
  };

  let receivedAudioBufferLength = 0;
  const mockGeminiService = {
    async processAudioFile({ buffer }) {
      receivedAudioBufferLength = buffer ? buffer.length : 0;
      return validateExtractedExpensesPayload({
        transcript: 'Office mouse 1200 rupees',
        expenses: [
          {
            category: 'Equipment',
            amount: 1200,
            currency: 'INR',
            description: 'Office mouse',
            expenseDate: '2026-12-18'
          }
        ]
      });
    },
    async verifyPaymentProofAmount({ expectedAmount }) {
      return {
        amountVisible: true,
        detectedAmount: 1200,
        expectedAmount: Number(expectedAmount),
        currency: 'INR',
        paymentApp: 'GPay',
        matches: Number(expectedAmount) === 1200
      };
    }
  };

  const app = createApp({
    jwtSecret: TEST_JWT_SECRET,
    blobClient: mockBlobClient,
    geminiService: mockGeminiService,
    UserModel: store.UserModel,
    ProjectModel: store.ProjectModel,
    ExpenseModel: store.ExpenseModel,
    AudioSessionModel: store.AudioSessionModel
  });
  const server = app.listen(0);

  try {
    const empRes = await requestJson(server, 'POST', '/api/auth/employee/register', {
      body: { name: 'Blob User', email: 'blob-user@company.com', password: 'Password123!' }
    });
    const adminRes = await requestJson(server, 'POST', '/api/auth/admin/login', {
      body: { email: 'admin-blob@spendflow.io', password: 'AdminBlobPassword123!' }
    });
    const empToken = empRes.body.token;
    const adminToken = adminRes.body.token;

    const projRes = await requestJson(server, 'POST', '/api/admin/projects', {
      token: adminToken,
      body: {
        name: 'Cloud Deployment',
        code: 'CLOUD-1',
        budget: 50000,
        assignedEmployees: [empRes.body.user.id]
      }
    });
    assert.equal(projRes.status, 201);

    // 1. Upload audio -> stored temporarily in Vercel Blob
    const uploadRes = await uploadMultipartAudio(server, {
      token: empToken,
      projectId: projRes.body.project._id,
      filename: 'cloud.webm',
      contentType: 'audio/webm',
      buffer: Buffer.from('BLOB_AUDIO_PAYLOAD')
    });
    assert.equal(uploadRes.status, 201);
    assert.equal(blobObjects.size, 1);
    const sessionId = uploadRes.body.session._id;

    // 2. Process audio -> Gemini receives Blob audio, then temp audio Blob is immediately deleted
    const procRes = await requestJson(server, 'POST', `/api/audio-expenses/${sessionId}/process`, {
      token: empToken,
      body: {}
    });
    assert.equal(procRes.status, 200);
    assert.equal(receivedAudioBufferLength, Buffer.from('BLOB_AUDIO_PAYLOAD').length);
    assert.equal(procRes.body.session.audioDeleted, true);
    assert.equal(blobObjects.size, 0);

    // 3. Confirm with GPay PNG proof -> stored temporarily in Vercel Blob
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const confirmForm = new FormData();
    confirmForm.append(
      'expenses',
      JSON.stringify(
        procRes.body.session.extractedExpenses.map((row) => ({
          ...row,
          paymentType: 'UPI / GPay'
        }))
      )
    );
    confirmForm.append('proof_0', new Blob([pngHeader], { type: 'image/png' }), 'gpay-1200.png');
    const confirmRes = await requestMultipart(
      server,
      'POST',
      `/api/audio-expenses/${sessionId}/confirm`,
      { token: empToken, formData: confirmForm }
    );
    assert.equal(confirmRes.status, 201);
    assert.equal(blobObjects.size, 1);
    const expenseId = confirmRes.body.expenses[0]._id;

    // 4. Admin can view the pending proof streamed from Blob
    const adminProofRes = await requestBinary(
      server,
      `/api/expenses/${expenseId}/payment-proof`,
      adminToken
    );
    assert.equal(adminProofRes.status, 200);
    assert.equal(adminProofRes.body.equals(pngHeader), true);

    // 5. Admin approves expense -> proof Blob is automatically deleted
    const approveRes = await requestJson(server, 'PATCH', `/api/admin/expenses/${expenseId}/approve`, {
      token: adminToken,
      body: { note: 'Verified GPay screenshot' }
    });
    assert.equal(approveRes.status, 200);
    assert.equal(blobObjects.size, 0);
    assert.equal(store.expenses[0].proofFilename, '');
    assert.ok(store.expenses[0].proofRemovedAt);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

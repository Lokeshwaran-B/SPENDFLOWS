import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import mongoose from 'mongoose';
import { createPaymentProofUploadMiddleware } from '../src/middleware/paymentProofUpload.js';
import { removeApprovedExpenseProof, retryPendingPaymentProofCleanup } from '../src/services/paymentProofCleanup.js';
import {
  buildPaymentProofFilename,
  deletePaymentProofFile
} from '../src/services/paymentProofStorage.js';

test('approved proof cleanup retains failed deletions and retries safely', async () => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spendflow-proof-cleanup-'));
  const approvedFilename = buildPaymentProofFilename('application/pdf', 'approved.pdf');
  const rejectedFilename = buildPaymentProofFilename('application/pdf', 'rejected.pdf');
  await fs.promises.writeFile(path.join(directory, approvedFilename), '%PDF-1.7\napproved');
  await fs.promises.writeFile(path.join(directory, rejectedFilename), '%PDF-1.7\nrejected');

  const expenses = [
    {
      _id: new mongoose.Types.ObjectId(),
      status: 'approved',
      proofUrl: '/api/expenses/approved/payment-proof',
      proofFilename: approvedFilename,
      proofOriginalName: 'approved.pdf',
      proofMimeType: 'application/pdf',
      proofSize: 17,
      proofUploadedAt: new Date(),
      proofRemovedAt: null,
      proofCleanupPending: true,
      proofCleanupAttempts: 0
    },
    {
      _id: new mongoose.Types.ObjectId(),
      status: 'rejected',
      proofFilename: rejectedFilename,
      proofCleanupPending: false
    }
  ];
  const ExpenseModel = {
    async find(filter) {
      return expenses.filter(
        (expense) => expense.status === filter.status && expense.proofFilename
      );
    },
    async findOneAndUpdate(filter, update) {
      const expense = expenses.find(
        (item) =>
          String(item._id) === String(filter._id) &&
          item.status === filter.status &&
          item.proofFilename === filter.proofFilename
      );
      if (!expense) return null;
      Object.assign(expense, update.$set || {});
      for (const [field, value] of Object.entries(update.$inc || {})) {
        expense[field] = (Number(expense[field]) || 0) + value;
      }
      return expense;
    }
  };

  let shouldFail = true;
  const deleteFile = async (filename) => {
    if (shouldFail) {
      const error = new Error('Storage unavailable');
      error.code = 'EACCES';
      throw error;
    }
    await deletePaymentProofFile(filename, directory);
  };

  try {
    const approvedExpense = expenses[0];
    assert.equal(
      await removeApprovedExpenseProof(approvedExpense, { ExpenseModel, deleteFile, directory }),
      false
    );
    assert.equal(approvedExpense.proofCleanupPending, true);
    assert.equal(approvedExpense.proofCleanupAttempts, 1);
    assert.equal(approvedExpense.proofFilename, approvedFilename);
    assert.equal(fs.existsSync(path.join(directory, approvedFilename)), true);

    shouldFail = false;
    assert.equal(
      await retryPendingPaymentProofCleanup({ ExpenseModel, deleteFile, directory }),
      1
    );
    assert.equal(approvedExpense.proofFilename, '');
    assert.equal(approvedExpense.proofUrl, '');
    assert.ok(approvedExpense.proofRemovedAt instanceof Date);
    assert.equal(approvedExpense.proofCleanupPending, false);
    assert.equal(fs.existsSync(path.join(directory, approvedFilename)), false);
    assert.equal(fs.existsSync(path.join(directory, rejectedFilename)), true);
    assert.equal(await removeApprovedExpenseProof(expenses[1], { ExpenseModel, deleteFile, directory }), false);
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
});

test('payment proof upload middleware rejects unsupported and oversized files', async () => {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'spendflow-proof-upload-'));
  const app = express();
  app.post('/confirm', createPaymentProofUploadMiddleware({ uploadDir: directory }), (req, res) => {
    res.status(200).json({ fileCount: req.files.length });
  });
  const server = app.listen(0);

  async function sendProof(filename, mimeType, contents) {
    const form = new FormData();
    form.append('proof_0', new Blob([contents], { type: mimeType }), filename);
    return fetch(`http://127.0.0.1:${server.address().port}/confirm`, {
      method: 'POST',
      body: form
    });
  }

  try {
    const unsupported = await sendProof('proof.txt', 'text/plain', 'not a supported format');
    assert.equal(unsupported.status, 400);

    const oversized = await sendProof(
      'large.pdf',
      'application/pdf',
      Buffer.alloc(10 * 1024 * 1024 + 1, 0x41)
    );
    assert.equal(oversized.status, 413);
    assert.deepEqual(await fs.promises.readdir(directory), []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
});

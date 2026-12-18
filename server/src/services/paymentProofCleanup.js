import { Expense } from '../models/Expense.js';
import { deletePaymentProofFile } from './paymentProofStorage.js';

const CLEARED_PROOF_FIELDS = {
  proofUrl: '',
  proofMimeType: '',
  proofFilename: '',
  proofOriginalName: '',
  proofSize: 0,
  proofUploadedAt: null,
  proofRemovedAt: null,
  proofCleanupPending: false,
  proofCleanupAttempts: 0
};

function safeErrorCode(error) {
  return String(error?.code || error?.name || 'UnknownError').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
}

export async function removeApprovedExpenseProof(
  expense,
  { ExpenseModel = Expense, deleteFile = deletePaymentProofFile, directory, blobClient } = {}
) {
  if (expense?.status !== 'approved' || !expense.proofFilename) return false;

  const filename = expense.proofFilename;
  try {
    if (!expense.proofCleanupPending) {
      const marked = await ExpenseModel.findOneAndUpdate(
        { _id: expense._id, status: 'approved', proofFilename: filename },
        { $set: { proofCleanupPending: true } },
        { new: true }
      );
      if (!marked) return false;
      expense.proofCleanupPending = true;
    }

    await deleteFile(filename, directory, { blobClient });
  } catch (error) {
    try {
      const updated = await ExpenseModel.findOneAndUpdate(
        { _id: expense._id, status: 'approved', proofFilename: filename },
        { $set: { proofCleanupPending: true }, $inc: { proofCleanupAttempts: 1 } },
        { new: true }
      );
      if (updated) Object.assign(expense, updated.toObject ? updated.toObject() : updated);
    } catch (stateError) {
      console.error(
        `Payment proof cleanup retry marker failed for expense ${expense._id} (${safeErrorCode(stateError)}).`
      );
    }
    console.error(
      `Payment proof cleanup failed for approved expense ${expense._id} (${safeErrorCode(error)}); retry remains queued.`
    );
    return false;
  }

  try {
    const removedAt = new Date();
    const cleared = await ExpenseModel.findOneAndUpdate(
      { _id: expense._id, status: 'approved', proofFilename: filename },
      { $set: { ...CLEARED_PROOF_FIELDS, proofRemovedAt: removedAt } },
      { new: true }
    );
    if (!cleared) return false;
    Object.assign(expense, cleared.toObject ? cleared.toObject() : cleared);
    return true;
  } catch (error) {
    console.error(
      `Payment proof metadata cleanup failed for approved expense ${expense._id} (${safeErrorCode(error)}); retry remains queued.`
    );
    return false;
  }
}

export async function retryPendingPaymentProofCleanup({
  ExpenseModel = Expense,
  deleteFile = deletePaymentProofFile,
  directory,
  blobClient
} = {}) {
  const expenses = await ExpenseModel.find({
    status: 'approved',
    proofFilename: { $ne: '' }
  });
  let removed = 0;
  for (const expense of expenses) {
    if (
      await removeApprovedExpenseProof(expense, {
        ExpenseModel,
        deleteFile,
        directory,
        blobClient
      })
    ) {
      removed += 1;
    }
  }
  return removed;
}

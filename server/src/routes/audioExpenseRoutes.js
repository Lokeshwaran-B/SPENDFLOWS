import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { AudioSession } from '../models/AudioSession.js';
import { Expense } from '../models/Expense.js';
import { Project } from '../models/Project.js';
import {
  deleteTempAudioFile,
  normalizeAudioMimeType,
  readTempAudioBuffer,
  sanitizeOriginalFilename,
  saveTempAudioBuffer
} from '../services/audioStorage.js';
import { isBlobUrl } from '../services/blobStorage.js';
import {
  buildPaymentProofFilename,
  deletePaymentProofFile,
  getPaymentProofExtension,
  hasValidPaymentProofBufferSignature,
  hasValidPaymentProofSignature,
  resolvePaymentProofPath,
  sanitizePaymentProofName,
  savePaymentProofBuffer
} from '../services/paymentProofStorage.js';
import { recalculateProjectBudget } from '../services/budgetService.js';
import { MAX_PROOF_FILES_PER_CONFIRMATION } from '../middleware/paymentProofUpload.js';

const VALID_PAYMENT_TYPES = new Set(['UPI / GPay', 'Cash', 'Bank Transfer', 'Card', 'Other']);

function isEmployeeAssignedToProject(project, userId) {
  if (!project || !Array.isArray(project.assignedEmployees)) {
    return false;
  }
  return project.assignedEmployees.some((emp) => {
    const id = emp && typeof emp === 'object' && emp._id ? emp._id : emp;
    return String(id) === String(userId);
  });
}

async function generateSessionCode(AudioSessionModel) {
  const count =
    typeof AudioSessionModel.countDocuments === 'function'
      ? await AudioSessionModel.countDocuments()
      : 0;
  const seq = String(count + 1).padStart(3, '0');
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `AUD${seq}-${suffix}`;
}

async function findSessionByIdOrCode(AudioSessionModel, sessionId) {
  if (mongoose.Types.ObjectId.isValid(sessionId)) {
    const byId = await AudioSessionModel.findById(sessionId);
    if (byId) return byId;
  }
  return AudioSessionModel.findOne({ sessionCode: sessionId });
}

function validateConfirmedExpenses(rawExpenses) {
  if (!Array.isArray(rawExpenses) || rawExpenses.length === 0) {
    throw Object.assign(new Error('At least one expense item is required to confirm'), {
      statusCode: 400
    });
  }
  if (rawExpenses.length > MAX_PROOF_FILES_PER_CONFIRMATION) {
    throw Object.assign(new Error(`A maximum of ${MAX_PROOF_FILES_PER_CONFIRMATION} expenses can be submitted at once`), {
      statusCode: 400
    });
  }

  return rawExpenses.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw Object.assign(new Error(`Invalid expense row at position ${idx + 1}`), {
        statusCode: 400
      });
    }

    const category = typeof item.category === 'string' ? item.category.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    const amount = Number(item.amount);
    const currencyRaw =
      item.currency === undefined || item.currency === null || item.currency === ''
        ? 'INR'
        : typeof item.currency === 'string'
          ? item.currency.trim()
          : '';
    const paymentType = item.paymentType || 'Other';
    const parsedDate = item.expenseDate ? new Date(item.expenseDate) : null;

    if (!category) {
      throw Object.assign(new Error(`Expense row ${idx + 1} requires a category`), {
        statusCode: 400
      });
    }
    if (!description) {
      throw Object.assign(new Error(`Expense row ${idx + 1} requires a description`), {
        statusCode: 400
      });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw Object.assign(
        new Error(`Expense row ${idx + 1} (${description}) must have an amount greater than 0`),
        { statusCode: 400 }
      );
    }
    if (!/^[A-Za-z]{3}$/.test(currencyRaw)) {
      throw Object.assign(new Error(`Expense row ${idx + 1} has an invalid currency`), {
        statusCode: 400
      });
    }
    if (!VALID_PAYMENT_TYPES.has(paymentType)) {
      throw Object.assign(new Error(`Expense row ${idx + 1} has an invalid payment method`), {
        statusCode: 400
      });
    }
    if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
      throw Object.assign(new Error(`Expense row ${idx + 1} has an invalid date`), {
        statusCode: 400
      });
    }

    return {
      category: category.slice(0, 60),
      description: description.slice(0, 200),
      amount: Math.round(amount * 100) / 100,
      currency: currencyRaw.toUpperCase(),
      paymentType,
      expenseDate: parsedDate,
      uncertain: Boolean(item.uncertain),
      uncertaintyReason:
        typeof item.uncertaintyReason === 'string' ? item.uncertaintyReason.trim().slice(0, 200) : ''
    };
  });
}

function parseConfirmedExpenses(body) {
  let expenses = body?.expenses;
  if (typeof expenses === 'string') {
    try {
      expenses = JSON.parse(expenses);
    } catch {
      throw Object.assign(new Error('Expense details must be valid JSON'), { statusCode: 400 });
    }
  }
  return expenses;
}

async function cleanupUploadedProofFiles(files = [], directory, blobClient) {
  for (const file of files) {
    if (!file?.filename) continue;
    try {
      await deletePaymentProofFile(file.filename, directory, { blobClient });
    } catch (error) {
      const code = String(error?.code || error?.name || 'UnknownError').replace(/[^a-zA-Z0-9_-]/g, '');
      console.error(`Uncommitted payment proof cleanup failed (${code}).`);
    }
  }
}

/**
 * Creates employee voice-to-expense workflow routes.
 */
export function createAudioExpenseRouter({
  AudioSessionModel = AudioSession,
  ExpenseModel = Expense,
  ProjectModel = Project,
  audioUploadMiddleware,
  paymentProofUploadMiddleware = (_req, _res, next) => next(),
  audioUploadDir,
  paymentProofStorageDir,
  blobClient,
  geminiService,
  audioRetentionPolicy = 'delete_after_extract',
  requireAuth
}) {
  const router = express.Router();
  router.use(requireAuth);

  const verifyProofUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter(_req, file, callback) {
      if (!getPaymentProofExtension(file.mimetype, file.originalname)) {
        const error = new Error('Upload a PDF, JPG, JPEG, PNG, or WEBP payment proof.');
        error.statusCode = 400;
        return callback(error);
      }
      return callback(null, true);
    }
  }).single('proof');

  function handleVerifyProofUpload(req, res, next) {
    verifyProofUpload(req, res, (error) => {
      if (!error) return next();
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false,
          error: 'Payment proof is too large. Maximum allowed size is 10 MB.'
        });
      }
      return res.status(error.statusCode || 400).json({
        ok: false,
        error: error.message || 'Invalid payment proof upload'
      });
    });
  }

  router.post('/verify-proof', handleVerifyProofUpload, async (req, res, next) => {
    try {
      const file = req.file;
      if (!file) {
        return res.status(400).json({
          ok: false,
          error: 'Please upload a payment proof image or PDF to verify.'
        });
      }

      if (!hasValidPaymentProofBufferSignature(file.buffer.subarray(0, 12), file.mimetype)) {
        return res.status(400).json({
          ok: false,
          error: 'The file contents do not match the selected image or PDF type.'
        });
      }

      const expectedAmount = Number(req.body?.expectedAmount);
      if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
        return res.status(400).json({
          ok: false,
          error: 'Enter a valid expense amount greater than 0 before verifying proof.'
        });
      }
      const expectedCurrency =
        typeof req.body?.expectedCurrency === 'string' && /^[A-Za-z]{3}$/.test(req.body.expectedCurrency.trim())
          ? req.body.expectedCurrency.trim().toUpperCase()
          : 'INR';

      if (typeof geminiService?.verifyPaymentProofAmount !== 'function') {
        return res.status(503).json({
          ok: false,
          error: 'Payment proof verification service is unavailable.'
        });
      }

      const verification = await geminiService.verifyPaymentProofAmount({
        buffer: file.buffer,
        mimeType: file.mimetype,
        expectedAmount,
        expectedCurrency
      });

      return res.status(200).json({
        ok: true,
        verification
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ ok: false, error: err.message });
      }
      return next(err);
    }
  });

  router.get('/', async (req, res, next) => {
    try {
      let query = AudioSessionModel.find({ employeeId: req.user.id });
      if (query && typeof query.populate === 'function') {
        query = query.populate('projectId', 'name code status');
      }
      if (query && typeof query.sort === 'function') {
        query = query.sort({ uploadedAt: -1, createdAt: -1 });
      }
      const sessions = await query;
      return res.status(200).json({ ok: true, sessions });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/upload', audioUploadMiddleware, async (req, res, next) => {
    const uploadedFile = req.file;
    let storedTempFilePath = uploadedFile?.path || '';
    const cleanupUploaded = async () => {
      if (storedTempFilePath) {
        await deleteTempAudioFile(storedTempFilePath, { blobClient });
      }
    };

    try {
      if (!uploadedFile) {
        return res.status(400).json({
          ok: false,
          error: 'Please record or choose an audio file to upload.'
        });
      }

      if (!uploadedFile.size || uploadedFile.size <= 0) {
        await cleanupUploaded();
        return res.status(400).json({
          ok: false,
          error: 'The uploaded audio recording is empty.'
        });
      }

      const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
      if (!projectId || !mongoose.Types.ObjectId.isValid(projectId)) {
        await cleanupUploaded();
        return res.status(400).json({
          ok: false,
          error: 'Please select a valid project.'
        });
      }

      const project = await ProjectModel.findById(projectId);
      if (!project) {
        await cleanupUploaded();
        return res.status(404).json({
          ok: false,
          error: 'Selected project was not found.'
        });
      }

      if (project.status !== 'active') {
        await cleanupUploaded();
        return res.status(400).json({
          ok: false,
          error: 'Expenses can only be submitted to active projects.'
        });
      }

      if (!isEmployeeAssignedToProject(project, req.user.id)) {
        await cleanupUploaded();
        return res.status(403).json({
          ok: false,
          error: 'You are not assigned to this project.'
        });
      }

      const rawIdempotencyKey =
        req.headers['idempotency-key'] || req.body?.idempotencyKey || null;
      const idempotencyKey =
        typeof rawIdempotencyKey === 'string' && rawIdempotencyKey.trim()
          ? rawIdempotencyKey.trim().slice(0, 100)
          : null;

      if (idempotencyKey) {
        const existing = await AudioSessionModel.findOne({
          employeeId: req.user.id,
          idempotencyKey
        });
        if (existing) {
          await cleanupUploaded();
          return res.status(200).json({
            ok: true,
            duplicate: true,
            session: existing
          });
        }
      }

      const sessionCode = await generateSessionCode(AudioSessionModel);
      const mimeType =
        normalizeAudioMimeType(uploadedFile.mimetype, uploadedFile.originalname) ||
        uploadedFile.mimetype;

      if (!storedTempFilePath && uploadedFile.buffer) {
        storedTempFilePath = await saveTempAudioBuffer({
          buffer: uploadedFile.buffer,
          mimeType,
          originalName: uploadedFile.originalname,
          uploadDir: audioUploadDir,
          blobClient
        });
      }

      const session = await AudioSessionModel.create({
        sessionCode,
        employeeId: req.user.id,
        projectId: project._id || project.id,
        idempotencyKey,
        originalFilename: sanitizeOriginalFilename(uploadedFile.originalname),
        mimeType,
        fileSizeBytes: uploadedFile.size,
        tempFilePath: storedTempFilePath,
        status: 'uploaded',
        uploadedAt: new Date()
      });

      return res.status(201).json({
        ok: true,
        session
      });
    } catch (err) {
      await cleanupUploaded();
      if (err?.code === 11000 && (req.headers['idempotency-key'] || req.body?.idempotencyKey)) {
        const key = String(req.headers['idempotency-key'] || req.body?.idempotencyKey).trim();
        const existing = await AudioSessionModel.findOne({
          employeeId: req.user.id,
          idempotencyKey: key
        });
        if (existing) {
          return res.status(200).json({ ok: true, duplicate: true, session: existing });
        }
      }
      return next(err);
    }
  });

  router.post('/:sessionId/process', async (req, res, next) => {
    let session = null;
    try {
      session = await findSessionByIdOrCode(AudioSessionModel, req.params.sessionId);
      if (!session) {
        return res.status(404).json({ ok: false, error: 'Audio session not found' });
      }

      if (String(session.employeeId) !== String(req.user.id)) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: you can only process your own audio sessions'
        });
      }

      if (session.status === 'confirmed') {
        return res.status(409).json({
          ok: false,
          error: 'This audio session has already been confirmed and saved.'
        });
      }

      if (session.status === 'extracted' && !req.body?.forceReprocess) {
        return res.status(200).json({
          ok: true,
          session
        });
      }

      if (!session.tempFilePath) {
        return res.status(400).json({
          ok: false,
          error: 'Temporary audio has already been deleted after transcription and extraction.'
        });
      }

      const project = await ProjectModel.findById(session.projectId);
      if (!project || !isEmployeeAssignedToProject(project, req.user.id)) {
        return res.status(403).json({
          ok: false,
          error: 'You are no longer assigned to the selected project.'
        });
      }

      session.status = 'processing';
      session.errorMessage = '';
      await session.save();

      const audioBuffer = isBlobUrl(session.tempFilePath)
        ? await readTempAudioBuffer(session.tempFilePath, { blobClient })
        : undefined;

      const extracted = await geminiService.processAudioFile({
        filePath: session.tempFilePath,
        buffer: audioBuffer,
        mimeType: session.mimeType,
        projectName: project.name,
        referenceDate: session.uploadedAt || new Date()
      });

      session.transcript = extracted.transcript;
      session.detectedLanguages = extracted.detectedLanguages;
      session.extractedExpenses = extracted.expenses;
      session.extractedTotalAmount = extracted.totalAmount;
      session.uncertainFlags = extracted.uncertainFlags;
      session.status = 'extracted';
      session.processedAt = new Date();
      session.errorMessage = '';

      if (audioRetentionPolicy !== 'retain' && session.tempFilePath) {
        try {
          const deletion = await deleteTempAudioFile(session.tempFilePath, { blobClient });
          session.audioDeleted = deletion.deleted;
          session.audioDeletedAt = deletion.deletedAt;
          session.audioDeletionError = deletion.error;
          if (deletion.deleted) {
            session.tempFilePath = '';
          }
        } catch (cleanupError) {
          const code = String(cleanupError?.code || cleanupError?.name || 'UnknownError').replace(/[^a-zA-Z0-9_-]/g, '');
          console.error(`Extracted audio cleanup failed (${code}).`);
        }
      }

      await session.save();

      return res.status(200).json({
        ok: true,
        session
      });
    } catch (err) {
      if (session) {
        session.status = 'failed';
        session.errorMessage = err.message || 'Audio processing failed';
        await session.save().catch(() => {});
      }
      console.error('Audio processing failed:', {
        sessionId: req.params.sessionId,
        error: err.message
      });
      const statusCode = err.isTimeout ? 504 : err.statusCode || 422;
      return res.status(statusCode).json({
        ok: false,
        error: err.message || 'Unable to process audio with AI',
        session
      });
    }
  });

  router.get('/:sessionId', async (req, res, next) => {
    try {
      let session = await findSessionByIdOrCode(AudioSessionModel, req.params.sessionId);
      if (!session) {
        return res.status(404).json({ ok: false, error: 'Audio session not found' });
      }

      if (req.user.role !== 'admin' && String(session.employeeId) !== String(req.user.id)) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: you can only view your own audio sessions'
        });
      }

      if (typeof session.populate === 'function') {
        await session.populate('projectId', 'name code budget remainingBudget');
      }

      let expQuery = ExpenseModel.find({ audioSessionId: session._id, isDeleted: false });
      if (expQuery && typeof expQuery.populate === 'function') {
        expQuery = expQuery.populate('projectId', 'name code');
      }
      if (expQuery && typeof expQuery.sort === 'function') {
        expQuery = expQuery.sort({ createdAt: 1 });
      }
      const expenses = await expQuery;

      return res.status(200).json({
        ok: true,
        session,
        expenses
      });
    } catch (err) {
      return next(err);
    }
  });

  async function preflightConfirmation(req, res, next) {
    try {
      const session = await findSessionByIdOrCode(AudioSessionModel, req.params.sessionId);
      if (!session) {
        return res.status(404).json({ ok: false, error: 'Audio session not found' });
      }
      if (String(session.employeeId) !== String(req.user.id)) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: you can only confirm your own audio sessions'
        });
      }
      if (session.status === 'confirmed') {
        const existingExpenses = await ExpenseModel.find({
          audioSessionId: session._id,
          isDeleted: false
        });
        return res.status(200).json({
          ok: true,
          alreadyConfirmed: true,
          session,
          expenses: existingExpenses
        });
      }
      if (session.status === 'confirming') {
        return res.status(409).json({
          ok: false,
          error: 'Confirmation is already in progress for this audio session.'
        });
      }
      if (session.status !== 'extracted') {
        return res.status(400).json({
          ok: false,
          error: 'Audio must be processed and extracted before confirming expenses.'
        });
      }
      const project = await ProjectModel.findById(session.projectId);
      if (!project || project.status !== 'active' || !isEmployeeAssignedToProject(project, req.user.id)) {
        return res.status(403).json({
          ok: false,
          error: 'You are not assigned to an active project for this session.'
        });
      }
      req.confirmationSession = session;
      return next();
    } catch (error) {
      return next(error);
    }
  }

  router.post(
    '/:sessionId/confirm',
    preflightConfirmation,
    paymentProofUploadMiddleware,
    async (req, res, next) => {
      let session = req.confirmationSession;
      let claimedLock = false;
      let committed = false;
      let createdExpenses = [];
      const savedProofFiles = [];

      try {
        const validatedItems = validateConfirmedExpenses(parseConfirmedExpenses(req.body));
        const proofsByIndex = new Map();
        for (const file of req.files || []) {
          const match = /^proof_(\d+)$/.exec(file.fieldname);
          const expenseIndex = match ? Number(match[1]) : -1;
          if (expenseIndex < 0 || expenseIndex >= validatedItems.length || proofsByIndex.has(expenseIndex)) {
            throw Object.assign(new Error('Each payment proof must belong to one expense row'), {
              statusCode: 400
            });
          }

          if (file.buffer) {
            if (!hasValidPaymentProofBufferSignature(file.buffer.subarray(0, 12), file.mimetype)) {
              throw Object.assign(
                new Error('The file contents do not match the selected image or PDF type'),
                { statusCode: 400 }
              );
            }
            if (!file.filename) {
              file.filename = buildPaymentProofFilename(file.mimetype, file.originalname);
            }
          } else {
            savedProofFiles.push(file);
            const filePath = resolvePaymentProofPath(file.filename, paymentProofStorageDir);
            if (!(await hasValidPaymentProofSignature(filePath, file.mimetype))) {
              throw Object.assign(
                new Error('The file contents do not match the selected image or PDF type'),
                { statusCode: 400 }
              );
            }
          }

          proofsByIndex.set(expenseIndex, file);
        }

        for (let index = 0; index < validatedItems.length; index += 1) {
          const item = validatedItems[index];
          const file = proofsByIndex.get(index);
          if (!file) {
            throw Object.assign(
              new Error(`Row ${index + 1} (${item.description}): payment proof is mandatory before submitting.`),
              { statusCode: 400 }
            );
          }

          if (typeof geminiService?.verifyPaymentProofAmount === 'function') {
            const verification = file.buffer
              ? await geminiService.verifyPaymentProofAmount({
                  buffer: file.buffer,
                  mimeType: file.mimetype,
                  expectedAmount: item.amount,
                  expectedCurrency: item.currency
                })
              : await geminiService.verifyPaymentProofAmount({
                  filePath: resolvePaymentProofPath(file.filename, paymentProofStorageDir),
                  mimeType: file.mimetype,
                  expectedAmount: item.amount,
                  expectedCurrency: item.currency
                });
            if (!verification?.amountVisible || verification.detectedAmount === null) {
              throw Object.assign(
                new Error(
                  `Row ${index + 1} (${item.description}): could not detect a paid amount on the uploaded payment proof.`
                ),
                { statusCode: 400 }
              );
            }
            if (!verification.matches) {
              throw Object.assign(
                new Error(
                  `Row ${index + 1} (${item.description}): uploaded payment proof shows ${verification.currency || item.currency} ${verification.detectedAmount}, which does not match expense amount ${item.currency} ${item.amount}.`
                ),
                { statusCode: 400 }
              );
            }
          }
        }

        for (const file of proofsByIndex.values()) {
          if (file.buffer) {
            await savePaymentProofBuffer({
              buffer: file.buffer,
              filename: file.filename,
              mimeType: file.mimetype,
              directory: paymentProofStorageDir,
              blobClient
            });
            savedProofFiles.push(file);
          }
        }

        const confirmKey =
          typeof req.body?.confirmIdempotencyKey === 'string' && req.body.confirmIdempotencyKey.trim()
            ? req.body.confirmIdempotencyKey.trim().slice(0, 100)
            : null;

        if (typeof AudioSessionModel.findOneAndUpdate === 'function') {
          const locked = await AudioSessionModel.findOneAndUpdate(
            { _id: session._id, status: 'extracted' },
            { $set: { status: 'confirming', confirmIdempotencyKey: confirmKey } },
            { new: true }
          );
          if (!locked) {
            const refreshed = await AudioSessionModel.findById(session._id);
            await cleanupUploadedProofFiles(req.files, paymentProofStorageDir);
            if (refreshed?.status === 'confirmed') {
              const existingExpenses = await ExpenseModel.find({
                audioSessionId: session._id,
                isDeleted: false
              });
              return res.status(200).json({
                ok: true,
                alreadyConfirmed: true,
                session: refreshed,
                expenses: existingExpenses
              });
            }
            return res.status(409).json({
              ok: false,
              error: 'Audio session confirmation could not acquire lock; please retry.'
            });
          }
          session = locked;
          claimedLock = true;
        } else {
          session.status = 'confirming';
          session.confirmIdempotencyKey = confirmKey;
          claimedLock = true;
        }

        const docsToInsert = validatedItems.map((item, index) => {
          const file = proofsByIndex.get(index);
          const proof = file
            ? {
                proofMimeType: file.mimetype,
                proofFilename: file.filename,
                proofOriginalName: sanitizePaymentProofName(file.originalname),
                proofSize: file.size,
                proofUploadedAt: new Date()
              }
            : {};
          return {
            _id: new mongoose.Types.ObjectId(),
            employeeId: req.user.id,
            projectId: session.projectId,
            audioSessionId: session._id,
            voiceBatchId: session.sessionCode,
            transcript: session.transcript,
            name: `${item.category}: ${item.description}`.slice(0, 100),
            paymentType: item.paymentType,
            category: item.category,
            amount: item.amount,
            currency: item.currency,
            expenseDate: item.expenseDate,
            description: item.description,
            submissionSource: 'voice',
            status: 'pending',
            flaggedForReview: item.uncertain,
            uncertaintyReason: item.uncertaintyReason,
            isDeleted: false,
            ...proof,
            auditHistory: [
              {
                action: 'created',
                actorId: req.user.id,
                actorRole: 'employee',
                note: `Confirmed from voice session ${session.sessionCode}`
              }
            ]
          };
        });
        for (const doc of docsToInsert) {
          if (doc.proofFilename) doc.proofUrl = `/api/expenses/${doc._id}/payment-proof`;
        }

        let projectBudget = null;
        const canUseMongoTx =
          mongoose.connection?.readyState === 1 &&
          ExpenseModel.db === mongoose.connection &&
          ProjectModel.db === mongoose.connection &&
          AudioSessionModel.db === mongoose.connection;

        if (canUseMongoTx) {
          const mongoSession = await mongoose.startSession();
          try {
            await mongoSession.withTransaction(async () => {
              createdExpenses = await ExpenseModel.insertMany(docsToInsert, {
                session: mongoSession,
                ordered: true
              });
              projectBudget = await recalculateProjectBudget(session.projectId, {
                ProjectModel,
                ExpenseModel,
                session: mongoSession
              });
              session.status = 'confirmed';
              session.confirmedAt = new Date();
              session.confirmedExpenseIds = createdExpenses.map((expense) => expense._id);
              session.errorMessage = '';
              await session.save({ session: mongoSession });
            });
          } finally {
            await mongoSession.endSession();
          }
        } else {
          for (const doc of docsToInsert) {
            createdExpenses.push(await ExpenseModel.create(doc));
          }
          projectBudget = await recalculateProjectBudget(session.projectId, {
            ProjectModel,
            ExpenseModel
          });
          session.status = 'confirmed';
          session.confirmedAt = new Date();
          session.confirmedExpenseIds = createdExpenses.map((expense) => expense._id || expense.id);
          session.errorMessage = '';
          await session.save();
        }
        committed = true;
        claimedLock = false;

        if (audioRetentionPolicy !== 'retain' && session.tempFilePath) {
          try {
            const deletion = await deleteTempAudioFile(session.tempFilePath, { blobClient });
            session.audioDeleted = deletion.deleted;
            session.audioDeletedAt = deletion.deletedAt;
            session.audioDeletionError = deletion.error;
            if (deletion.deleted) session.tempFilePath = '';
            await session.save();
          } catch (cleanupError) {
            const code = String(cleanupError?.code || cleanupError?.name || 'UnknownError').replace(/[^a-zA-Z0-9_-]/g, '');
            console.error(`Confirmed audio cleanup failed (${code}).`);
          }
        }

        return res.status(201).json({
          ok: true,
          session,
          expenses: createdExpenses,
          projectBudget
        });
      } catch (error) {
        if (!committed) {
          if (createdExpenses.length && typeof ExpenseModel.deleteMany === 'function') {
            try {
              await ExpenseModel.deleteMany({
                _id: { $in: createdExpenses.map((expense) => expense._id || expense.id) }
              });
              await recalculateProjectBudget(session.projectId, { ProjectModel, ExpenseModel });
            } catch (cleanupError) {
              const code = String(cleanupError?.code || cleanupError?.name || 'UnknownError').replace(/[^a-zA-Z0-9_-]/g, '');
              console.error(`Expense confirmation rollback failed (${code}).`);
            }
          }
          await cleanupUploadedProofFiles(savedProofFiles, paymentProofStorageDir, blobClient);
          if (claimedLock && session) {
            session.status = 'extracted';
            await session.save().catch(() => {});
          }
        }
        if (error.statusCode) {
          return res.status(error.statusCode).json({ ok: false, error: error.message });
        }
        return next(error);
      }
    }
  );

  return router;
}

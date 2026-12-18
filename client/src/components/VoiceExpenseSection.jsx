import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Mic,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  X
} from 'lucide-react';
import {
  confirmAudioSession,
  processAudioSession,
  uploadAudioExpense,
  verifyPaymentProof
} from '../api/client.js';
import { formatCurrency, toInputDate } from '../utils/format.js';

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_PROOF_BYTES = 10 * 1024 * 1024;
const MAX_EXPENSE_COUNT = 20;
const ALLOWED_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.mp4', '.aac', '.webm', '.ogg'];
const ALLOWED_PROOF_TYPES = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
};
const COMMON_CATEGORIES = ['Travel', 'Materials', 'Food', 'Lodging', 'Utilities', 'Equipment', 'Other'];

function isValidAudioFile(file) {
  if (!file) return 'Please record or select an audio file.';
  if (file.size === 0) return 'Selected audio file is empty.';
  if (file.size > MAX_AUDIO_BYTES) return 'Audio file exceeds the 15 MB size limit.';

  const baseMime = (file.type || '').split(';')[0].trim().toLowerCase();
  const ext = file.name && file.name.includes('.')
    ? `.${file.name.split('.').pop().toLowerCase()}`
    : '';

  const mimeOk =
    baseMime.startsWith('audio/') ||
    baseMime === 'video/webm';
  const extOk = ALLOWED_EXTENSIONS.includes(ext);

  if (!mimeOk && !extOk) {
    return 'Unsupported audio format. Use MP3, WAV, M4A, WebM, or OGG.';
  }
  return '';
}

function createEmptyExpenseRow() {
  return {
    category: 'Other',
    amount: '',
    currency: 'INR',
    description: '',
    expenseDate: new Date().toISOString().slice(0, 10),
    paymentType: 'Other',
    uncertain: false,
    uncertaintyReason: '',
    proofFile: null,
    proofPreviewUrl: '',
    proofVerifying: false,
    proofVerification: null,
    proofVerifyError: ''
  };
}

export function VoiceExpenseSection({ projects, onConfirmed }) {
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [audioFile, setAudioFile] = useState(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [processing, setProcessing] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const [activeSession, setActiveSession] = useState(null);
  const [draftExpenses, setDraftExpenses] = useState([]);
  const [uploadKey, setUploadKey] = useState(() => `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const [confirmKey, setConfirmKey] = useState('');

  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const proofPreviewUrlsRef = useRef(new Set());

  function revokeProofPreview(url) {
    if (!url || !proofPreviewUrlsRef.current.has(url)) return;
    URL.revokeObjectURL(url);
    proofPreviewUrlsRef.current.delete(url);
  }

  function clearProofPreviews() {
    proofPreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    proofPreviewUrlsRef.current.clear();
  }

  useEffect(() => {
    if (projects.length > 0 && !projects.some((p) => String(p._id) === String(selectedProjectId))) {
      setSelectedProjectId(String(projects[0]._id));
    }
  }, [projects, selectedProjectId]);

  useEffect(() => {
    return () => {
      if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
      if (timerRef.current) clearInterval(timerRef.current);
      clearProofPreviews();
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [audioPreviewUrl]);

  function setNewAudioFile(file) {
    const validationErr = isValidAudioFile(file);
    if (validationErr) {
      setError(validationErr);
      return;
    }
    if (audioPreviewUrl) {
      URL.revokeObjectURL(audioPreviewUrl);
    }
    setError('');
    setSuccessMessage('');
    clearProofPreviews();
    setAudioFile(file);
    setAudioPreviewUrl(URL.createObjectURL(file));
    setActiveSession(null);
    setDraftExpenses([]);
    setUploadKey(`up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  }

  async function startRecording() {
    setError('');
    setSuccessMessage('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Browser audio recording is not supported here. Please upload an MP3, WAV, M4A, or WebM file.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const ext = finalMime.includes('mp4') ? 'm4a' : finalMime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(chunksRef.current, { type: finalMime });
        const recordedFile = new File([blob], `voice-recording-${Date.now()}.${ext}`, {
          type: finalMime
        });
        setNewAudioFile(recordedFile);
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      };

      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      timerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      setError(err.message || 'Microphone access was denied or unavailable.');
    }
  }

  function stopRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setIsRecording(false);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }

  function hydrateReviewState(session) {
    clearProofPreviews();
    setActiveSession(session);
    setDraftExpenses(
      (session.extractedExpenses || []).map((item) => ({
        category: item.category || 'Other',
        amount: item.amount ?? '',
        currency: item.currency || 'INR',
        description: item.description || '',
        expenseDate: toInputDate(item.expenseDate),
        paymentType: 'Other',
        uncertain: Boolean(item.uncertain),
        uncertaintyReason: item.uncertaintyReason || '',
        proofFile: null,
        proofPreviewUrl: '',
        proofVerifying: false,
        proofVerification: null,
        proofVerifyError: ''
      }))
    );
    setConfirmKey(`cfm-${session._id || session.sessionCode}-${Date.now()}`);
  }

  async function handleSubmitForAi() {
    if (!selectedProjectId) {
      setError('You must select an assigned project before submitting audio.');
      return;
    }
    const fileErr = isValidAudioFile(audioFile);
    if (fileErr) {
      setError(fileErr);
      return;
    }

    setProcessing(true);
    setError('');
    setSuccessMessage('');

    try {
      let sessionToProcess = activeSession;
      if (!sessionToProcess) {
        setStatusMessage('Uploading audio securely...');
        const uploadRes = await uploadAudioExpense({
          file: audioFile,
          projectId: selectedProjectId,
          idempotencyKey: uploadKey
        });
        sessionToProcess = uploadRes.session;
        setActiveSession(sessionToProcess);
      }

      setStatusMessage('Transcribing speech & extracting expenses with Gemini AI...');
      const processRes = await processAudioSession(sessionToProcess._id, {
        forceReprocess: sessionToProcess.status === 'failed'
      });
      hydrateReviewState(processRes.session);
      setStatusMessage('');
    } catch (err) {
      if (err.data?.session) {
        setActiveSession(err.data.session);
      }
      setStatusMessage('');
      setError(err.message || 'Failed to process audio expense.');
    } finally {
      setProcessing(false);
    }
  }

  async function handleRetryProcessing() {
    if (!activeSession?._id) return;
    setProcessing(true);
    setError('');
    setStatusMessage('Retrying AI transcription & extraction...');
    try {
      const processRes = await processAudioSession(activeSession._id, { forceReprocess: true });
      hydrateReviewState(processRes.session);
      setStatusMessage('');
    } catch (err) {
      if (err.data?.session) {
        setActiveSession(err.data.session);
      }
      setStatusMessage('');
      setError(err.message || 'Retry failed.');
    } finally {
      setProcessing(false);
    }
  }

  function updateDraftRow(index, field, value) {
    setDraftExpenses((prev) =>
      prev.map((row, idx) => {
        if (idx !== index) return row;
        const updated = { ...row, [field]: value };
        if ((field === 'amount' || field === 'currency') && updated.proofVerification) {
          const detected = Number(updated.proofVerification.detectedAmount);
          const expected = Math.round(Number(updated.amount) * 100) / 100;
          const amountVisible = Boolean(updated.proofVerification.amountVisible) && Number.isFinite(detected);
          const matches = amountVisible && Number.isFinite(expected) && Math.abs(detected - expected) < 0.01;
          updated.proofVerification = {
            ...updated.proofVerification,
            expectedAmount: expected,
            matches
          };
          updated.proofVerifyError = !amountVisible
            ? 'Could not read payment amount from uploaded proof.'
            : !matches
              ? `Proof shows ${formatCurrency(detected, updated.proofVerification.currency || updated.currency)} — does not match entered ${formatCurrency(expected, updated.currency)}.`
              : '';
        }
        return updated;
      })
    );
  }

  function addDraftRow() {
    if (draftExpenses.length >= MAX_EXPENSE_COUNT) {
      setError(`You can submit up to ${MAX_EXPENSE_COUNT} expenses at a time.`);
      return;
    }
    setDraftExpenses((prev) => [...prev, createEmptyExpenseRow()]);
  }

  function removeDraftRow(index) {
    revokeProofPreview(draftExpenses[index]?.proofPreviewUrl);
    setDraftExpenses((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function handleProofSelection(index, file) {
    if (!file) return;
    const extension = file.name.includes('.') ? `.${file.name.split('.').pop().toLowerCase()}` : '';
    const expectedMime = ALLOWED_PROOF_TYPES[extension];
    if (!expectedMime || (file.type && file.type !== expectedMime)) {
      setError('Payment proof must be a PDF, JPG, JPEG, PNG, or WEBP file.');
      return;
    }
    if (file.size === 0 || file.size > MAX_PROOF_BYTES) {
      setError('Payment proof must be a non-empty file no larger than 10 MB.');
      return;
    }

    const rowSnapshot = draftExpenses[index];
    const expectedAmount = Number(rowSnapshot?.amount);
    if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
      setError(`Row ${index + 1}: enter a valid amount before uploading payment proof.`);
      return;
    }

    revokeProofPreview(rowSnapshot?.proofPreviewUrl);
    const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : '';
    if (previewUrl) proofPreviewUrlsRef.current.add(previewUrl);
    setError('');
    setDraftExpenses((prev) =>
      prev.map((row, rowIndex) =>
        rowIndex === index
          ? {
              ...row,
              proofFile: file,
              proofPreviewUrl: previewUrl,
              proofVerifying: true,
              proofVerification: null,
              proofVerifyError: ''
            }
          : row
      )
    );

    try {
      const res = await verifyPaymentProof({
        file,
        expectedAmount,
        expectedCurrency: rowSnapshot?.currency || 'INR'
      });
      const verification = res?.verification || {};
      const detected = Number(verification.detectedAmount);
      const amountVisible = Boolean(verification.amountVisible) && Number.isFinite(detected);
      setDraftExpenses((prev) =>
        prev.map((row, rowIndex) => {
          if (rowIndex !== index || row.proofFile !== file) return row;
          const currentExpected = Math.round(Number(row.amount) * 100) / 100;
          const matches = amountVisible && Number.isFinite(currentExpected) && Math.abs(detected - currentExpected) < 0.01;
          const verifyError = !amountVisible
            ? 'Could not detect a paid amount in this proof image. Please upload a clearer payment screenshot.'
            : !matches
              ? `Proof shows ${formatCurrency(detected, verification.currency || row.currency)} — does not match entered ${formatCurrency(currentExpected, row.currency)}.`
              : '';
          return {
            ...row,
            proofVerifying: false,
            proofVerification: { ...verification, expectedAmount: currentExpected, matches },
            proofVerifyError: verifyError
          };
        })
      );
    } catch (err) {
      setDraftExpenses((prev) =>
        prev.map((row, rowIndex) =>
          rowIndex === index && row.proofFile === file
            ? {
                ...row,
                proofVerifying: false,
                proofVerification: null,
                proofVerifyError: err.message || 'Could not verify payment proof amount.'
              }
            : row
        )
      );
    }
  }

  function removeProof(index) {
    revokeProofPreview(draftExpenses[index]?.proofPreviewUrl);
    setDraftExpenses((prev) =>
      prev.map((row, rowIndex) =>
        rowIndex === index
          ? {
              ...row,
              proofFile: null,
              proofPreviewUrl: '',
              proofVerifying: false,
              proofVerification: null,
              proofVerifyError: ''
            }
          : row
      )
    );
  }

  async function handleConfirmExpenses() {
    if (!activeSession?._id) return;
    if (draftExpenses.length === 0) {
      setError('Keep or add at least one expense item before confirming.');
      return;
    }

    for (let i = 0; i < draftExpenses.length; i += 1) {
      const row = draftExpenses[i];
      if (!row.category.trim() || !row.description.trim()) {
        setError(`Row ${i + 1}: category and description are required.`);
        return;
      }
      const amt = Number(row.amount);
      if (!Number.isFinite(amt) || amt <= 0) {
        setError(`Row ${i + 1}: enter a valid amount greater than 0.`);
        return;
      }
      if (!/^[A-Za-z]{3}$/.test(row.currency.trim())) {
        setError(`Row ${i + 1}: enter a three-letter currency code.`);
        return;
      }
      if (!row.expenseDate || Number.isNaN(new Date(row.expenseDate).getTime())) {
        setError(`Row ${i + 1}: select a valid expense date.`);
        return;
      }
      if (!row.proofFile) {
        setError(`Row ${i + 1}: payment proof is mandatory before submitting to admin.`);
        return;
      }
      if (row.proofVerifying) {
        setError(`Row ${i + 1}: please wait for payment proof verification to finish.`);
        return;
      }
      if (row.proofVerifyError || !row.proofVerification?.matches) {
        setError(
          `Row ${i + 1}: ${row.proofVerifyError || 'uploaded payment proof amount must match the expense amount.'}`
        );
        return;
      }
    }

    setConfirming(true);
    setError('');
    try {
      const res = await confirmAudioSession(activeSession._id, {
        expenses: draftExpenses.map((row) => ({
          ...row,
          amount: Number(row.amount)
        })),
        confirmIdempotencyKey: confirmKey
      });

      const savedCount = res.expenses?.length || draftExpenses.length;
      const cleanupNote = res.session?.audioDeleted
        ? 'Temporary audio file deleted.'
        : 'Audio session archived.';

      setSuccessMessage(
        `Confirmed ${savedCount} expense record(s) under session ${res.session?.sessionCode} (Pending Admin Approval). ${cleanupNote}`
      );
      setActiveSession(null);
      clearProofPreviews();
      setDraftExpenses([]);
      setAudioFile(null);
      if (audioPreviewUrl) {
        URL.revokeObjectURL(audioPreviewUrl);
        setAudioPreviewUrl('');
      }
      if (onConfirmed) {
        await onConfirmed();
      }
    } catch (err) {
      setError(err.message || 'Failed to confirm expenses.');
    } finally {
      setConfirming(false);
    }
  }

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Mic size={18} />
          Voice Expense Submission (Tamil / Tanglish / English)
        </h2>
      </div>

      {projects.length === 0 ? (
        <div className="alert alert-warning">
          You are not assigned to any active projects yet. Ask an administrator to assign you to a project before submitting voice expenses.
        </div>
      ) : (
        <>
          <div className="voice-controls-grid">
            <div className="field">
              <label htmlFor="voice-project-select">Assigned Project</label>
              <select
                id="voice-project-select"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                disabled={processing || confirming || activeSession?.status === 'extracted'}
              >
                {projects.map((project) => (
                  <option key={project._id} value={project._id}>
                    {project.name} ({project.code}) — Remaining {formatCurrency(project.remainingBudget)}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>Record Audio (max 15 MB)</label>
              <div className={`voice-mic-stage${isRecording ? ' is-recording' : ''}`}>
                <div className="voice-wave-backdrop" aria-hidden="true">
                  <span className="wave-bar wave-bar-1" />
                  <span className="wave-bar wave-bar-2" />
                  <span className="wave-bar wave-bar-3" />
                  <span className="wave-bar wave-bar-4" />
                  <span className="wave-bar wave-bar-5" />
                  <span className="wave-bar wave-bar-6" />
                  <span className="wave-bar wave-bar-7" />
                </div>
                <button
                  type="button"
                  className={`voice-mic-circle${isRecording ? ' is-recording' : ''}`}
                  onClick={isRecording ? stopRecording : startRecording}
                  disabled={!isRecording && (processing || confirming)}
                  aria-label={
                    isRecording
                      ? `Stop recording (${recordingSeconds}s)`
                      : 'Start voice expense recording'
                  }
                  title={isRecording ? 'Click to stop recording' : 'Click to record audio'}
                >
                  {isRecording ? (
                    <Square size={26} fill="currentColor" />
                  ) : (
                    <Mic size={30} strokeWidth={2.3} />
                  )}
                  <span className="voice-mic-badge" aria-hidden="true">
                    <Volume2 size={14} />
                  </span>
                </button>
                <span className="voice-mic-hint">
                  {isRecording
                    ? `Recording (${recordingSeconds}s) — Tap icon to stop`
                    : 'Tap mic to record'}
                </span>
              </div>
            </div>
          </div>

          {audioFile && (
            <div className="audio-preview-box">
              <div className="audio-meta">
                <strong>Ready:</strong> {audioFile.name} ({Math.max(1, Math.round(audioFile.size / 1024))} KB)
              </div>
              {audioPreviewUrl && <audio controls src={audioPreviewUrl} className="audio-player" />}
              {!activeSession?.extractedExpenses?.length && (
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleSubmitForAi}
                    disabled={processing || isRecording}
                  >
                    <Sparkles size={15} />
                    {processing ? statusMessage || 'Processing...' : 'Submit for AI Processing'}
                  </button>
                  {activeSession?.status === 'failed' && (
                    <button
                      type="button"
                      className="btn"
                      onClick={handleRetryProcessing}
                      disabled={processing}
                    >
                      <RefreshCw size={15} />
                      Retry AI Processing
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {error && (
        <div className="alert alert-danger">
          <AlertTriangle size={15} /> {error}
        </div>
      )}

      {successMessage && (
        <div className="alert alert-success">
          <CheckCircle2 size={15} /> {successMessage}
        </div>
      )}

      {activeSession?.status === 'extracted' && (
        <div className="review-panel">
          <div className="review-header">
            <h3>Review &amp; Confirm Extracted Expenses</h3>
          </div>

          {activeSession.uncertainFlags?.length > 0 && (
            <div className="alert alert-warning">
              Uncertain audio details flagged: {activeSession.uncertainFlags.join('; ')}
            </div>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Description</th>
                  <th>Amount</th>
                  <th>Currency</th>
                  <th>Date</th>
                  <th>Payment</th>
                  <th>Payment Proof *</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {draftExpenses.map((row, index) => (
                  <tr key={index} className={row.uncertain ? 'row-uncertain' : ''}>
                    <td>
                      <input
                        type="text"
                        list="spendflow-categories"
                        value={row.category}
                        onChange={(e) => updateDraftRow(index, 'category', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        value={row.description}
                        onChange={(e) => updateDraftRow(index, 'description', e.target.value)}
                      />
                      {row.uncertain && row.uncertaintyReason && (
                        <div className="uncertainty-note">{row.uncertaintyReason}</div>
                      )}
                    </td>
                    <td>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={row.amount}
                        onChange={(e) => updateDraftRow(index, 'amount', e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        maxLength={3}
                        value={row.currency}
                        onChange={(e) => updateDraftRow(index, 'currency', e.target.value.toUpperCase())}
                      />
                    </td>
                    <td>
                      <input
                        type="date"
                        value={row.expenseDate}
                        onChange={(e) => updateDraftRow(index, 'expenseDate', e.target.value)}
                      />
                    </td>
                    <td>
                      <select
                        value={row.paymentType}
                        onChange={(e) => updateDraftRow(index, 'paymentType', e.target.value)}
                      >
                        <option value="Other">Other</option>
                        <option value="UPI / GPay">UPI / GPay</option>
                        <option value="Cash">Cash</option>
                        <option value="Bank Transfer">Bank Transfer</option>
                        <option value="Card">Card</option>
                      </select>
                    </td>
                    <td className="proof-upload-cell">
                      <input
                        id={`proof-input-${index}`}
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                        className="sr-only"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = '';
                          handleProofSelection(index, file);
                        }}
                        disabled={confirming}
                      />
                      {row.proofFile ? (
                        <div className="proof-selection">
                          {row.proofPreviewUrl && (
                            <img className="proof-image-preview" src={row.proofPreviewUrl} alt="Payment proof preview" />
                          )}
                          <span className="proof-filename" title={row.proofFile.name}>
                            {row.proofFile.name}
                          </span>
                          {!row.proofPreviewUrl && <span className="muted-text small-text">PDF ready</span>}
                          {row.proofVerifying && (
                            <span className="muted-text small-text">Verifying proof amount...</span>
                          )}
                          {!row.proofVerifying && row.proofVerification?.matches && (
                            <span className="proof-verify-ok">
                              Verified: {formatCurrency(row.proofVerification.detectedAmount, row.proofVerification.currency || row.currency)}
                              {row.proofVerification.paymentApp ? ` (${row.proofVerification.paymentApp})` : ''}
                            </span>
                          )}
                          {!row.proofVerifying && row.proofVerifyError && (
                            <span className="proof-verify-error">{row.proofVerifyError}</span>
                          )}
                          <div className="proof-row-actions">
                            <label className="btn btn-small" htmlFor={`proof-input-${index}`} aria-disabled={confirming}>
                              <Upload size={13} /> Replace
                            </label>
                            <button
                              type="button"
                              className="btn btn-small"
                              onClick={() => removeProof(index)}
                              disabled={confirming}
                            >
                              <X size={13} /> Remove
                            </button>
                          </div>
                        </div>
                      ) : (
                        <label className="btn btn-small" htmlFor={`proof-input-${index}`} aria-disabled={confirming}>
                          <Upload size={13} /> Upload proof *
                        </label>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-icon-danger"
                        onClick={() => removeDraftRow(index)}
                        title="Remove expense"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <datalist id="spendflow-categories">
            {COMMON_CATEGORIES.map((cat) => (
              <option key={cat} value={cat} />
            ))}
          </datalist>

          <div className="review-actions">
            <button
              type="button"
              className="btn"
              onClick={addDraftRow}
              disabled={confirming || draftExpenses.length >= MAX_EXPENSE_COUNT}
            >
              <Plus size={15} />
              Add Missing Expense
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleConfirmExpenses}
              disabled={confirming || draftExpenses.length === 0}
            >
              <Send size={15} />
              {confirming ? 'Saving Expenses...' : `Confirm & Submit (${draftExpenses.length})`}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

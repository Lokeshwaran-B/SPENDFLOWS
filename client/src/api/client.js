const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const TOKEN_KEY = 'spendflow_token';

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function createApiError(message, { status = 0, code = 'API_ERROR', data = {} } = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.data = data;
  return error;
}

export function formatAuthError(err, fallback = 'Authentication failed') {
  const code = err?.code || err?.data?.errorCode || '';
  if (code === 'NETWORK_ERROR') {
    return 'Network request failed. Check your internet connection and try again.';
  }
  if (code === 'BACKEND_UNAVAILABLE') {
    return 'Backend server is unavailable. Make sure the SpendFlow API server is running and try again.';
  }
  if (code === 'DATABASE_RECONNECTING') {
    return 'Database is reconnecting to MongoDB Atlas. Please wait a few seconds and try again.';
  }
  if (code === 'DATABASE_UNAVAILABLE') {
    return 'Database is unavailable. Check the MongoDB connection and try again.';
  }
  if (code === 'INVALID_CREDENTIALS' || err?.status === 401) {
    return err?.message || 'Invalid email or password';
  }
  return err?.message || fallback;
}

export async function apiRequest(path, options = {}) {
  const token = getStoredToken();
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers || {})
  };

  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers
    });
  } catch (_networkErr) {
    throw createApiError(
      'Network request failed. Check your internet connection and try again.',
      { status: 0, code: 'NETWORK_ERROR' }
    );
  }

  const rawText = await response.text().catch(() => '');
  let data = {};
  let parsedJson = false;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
      parsedJson = true;
    } catch {
      parsedJson = false;
    }
  }

  if (!response.ok) {
    if (!parsedJson && response.status >= 500) {
      throw createApiError(
        'Backend server is unavailable. Make sure the SpendFlow API server is running and try again.',
        { status: response.status, code: 'BACKEND_UNAVAILABLE' }
      );
    }

    const code =
      data.errorCode ||
      (response.status === 401 ? 'INVALID_CREDENTIALS' : response.status >= 500 ? 'SERVER_ERROR' : 'REQUEST_ERROR');

    throw createApiError(data.error || `Request failed with status ${response.status}`, {
      status: response.status,
      code,
      data
    });
  }

  return data;
}

export function fetchHealth() {
  return apiRequest('/api/health');
}

export function registerEmployee({ name, email, password, department }) {
  return apiRequest('/api/auth/employee/register', {
    method: 'POST',
    body: JSON.stringify({ name, email, password, department })
  });
}

export function loginEmployee({ email, password }) {
  return apiRequest('/api/auth/employee/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
}

export function loginAdmin({ email, password }) {
  return apiRequest('/api/auth/admin/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
}

export function fetchCurrentUser() {
  return apiRequest('/api/auth/me');
}

export function fetchAssignedProjects() {
  return apiRequest('/api/projects');
}

export function fetchEmployeeExpenses(filters = {}) {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value && value !== 'all') {
      params.set(key, value);
    }
  });
  const qs = params.toString();
  return apiRequest(`/api/expenses${qs ? `?${qs}` : ''}`);
}

export function fetchExpenseDetail(expenseId) {
  return apiRequest(`/api/expenses/${expenseId}`);
}

export async function fetchExpensePaymentProof(expenseId) {
  const token = getStoredToken();
  const response = await fetch(`${API_BASE}/api/expenses/${expenseId}/payment-proof`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Request failed with status ${response.status}`);
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const filename = disposition.match(/filename="([^"]+)"/i)?.[1] || `payment-proof-${expenseId}`;
  return {
    blob: await response.blob(),
    filename,
    mimeType: response.headers.get('Content-Type') || ''
  };
}

export async function downloadExpensePaymentProof(expenseId) {
  const { blob, filename } = await fetchExpensePaymentProof(expenseId);
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function uploadAudioExpense({ file, projectId, idempotencyKey }) {
  const formData = new FormData();
  formData.append('audio', file);
  formData.append('projectId', projectId);
  if (idempotencyKey) {
    formData.append('idempotencyKey', idempotencyKey);
  }
  return apiRequest('/api/audio-expenses/upload', {
    method: 'POST',
    body: formData,
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
  });
}

export function processAudioSession(sessionId, { forceReprocess = false } = {}) {
  return apiRequest(`/api/audio-expenses/${sessionId}/process`, {
    method: 'POST',
    body: JSON.stringify({ forceReprocess })
  });
}

export function verifyPaymentProof({ file, expectedAmount, expectedCurrency = 'INR' }) {
  const formData = new FormData();
  formData.append('proof', file);
  formData.append('expectedAmount', String(expectedAmount));
  formData.append('expectedCurrency', expectedCurrency || 'INR');
  return apiRequest('/api/audio-expenses/verify-proof', {
    method: 'POST',
    body: formData
  });
}

export function confirmAudioSession(sessionId, { expenses, confirmIdempotencyKey }) {
  const formData = new FormData();
  formData.append(
    'expenses',
    JSON.stringify(
      expenses.map((row) => ({
        category: row.category,
        description: row.description,
        amount: Number(row.amount),
        currency: row.currency,
        expenseDate: row.expenseDate,
        paymentType: row.paymentType,
        uncertain: row.uncertain,
        uncertaintyReason: row.uncertaintyReason
      }))
    )
  );
  formData.append('confirmIdempotencyKey', confirmIdempotencyKey || '');
  expenses.forEach((row, index) => {
    if (row.proofFile) {
      formData.append(`proof_${index}`, row.proofFile);
    }
  });
  return apiRequest(`/api/audio-expenses/${sessionId}/confirm`, {
    method: 'POST',
    body: formData
  });
}

export function fetchEmployeeAudioSessions() {
  return apiRequest('/api/audio-expenses');
}

export function fetchEmployeeAudioSessionDetail(sessionId) {
  return apiRequest(`/api/audio-expenses/${sessionId}`);
}

export function fetchAdminDashboard() {
  return apiRequest('/api/admin/dashboard');
}

export function fetchAdminExpenses(filters = {}) {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value && value !== 'all') {
      params.set(key, value);
    }
  });
  const qs = params.toString();
  return apiRequest(`/api/admin/expenses${qs ? `?${qs}` : ''}`);
}

export function approveAdminExpense(expenseId, note = '') {
  return apiRequest(`/api/admin/expenses/${expenseId}/approve`, {
    method: 'PATCH',
    body: JSON.stringify({ note })
  });
}

export function rejectAdminExpense(expenseId, rejectionReason) {
  return apiRequest(`/api/admin/expenses/${expenseId}/reject`, {
    method: 'PATCH',
    body: JSON.stringify({ rejectionReason })
  });
}

export function bulkReviewAdminExpenses({ expenseIds, decision, rejectionReason = '', note = '' }) {
  return apiRequest('/api/admin/expenses/bulk-review', {
    method: 'PATCH',
    body: JSON.stringify({ expenseIds, decision, rejectionReason, note })
  });
}

export function fetchAdminAudioSessionDetail(sessionId) {
  return apiRequest(`/api/admin/audio-expenses/${sessionId}`);
}

export function createAdminProject(payload) {
  return apiRequest('/api/admin/projects', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export function assignEmployeesToProject(projectId, assignedEmployees) {
  return apiRequest(`/api/admin/projects/${projectId}/assign`, {
    method: 'PATCH',
    body: JSON.stringify({ assignedEmployees })
  });
}

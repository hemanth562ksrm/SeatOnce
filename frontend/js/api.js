import { getToken, clearSession } from './auth.js';

export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export function mapErrorMessage(status, data, path) {
  if (status === 400) {
    if (data && Array.isArray(data.details) && data.details.length > 0) {
      return data.details
        .map((d) => (d.path ? `${d.path}: ${d.message}` : d.message))
        .join('; ');
    }
    return (data && data.error) || 'Invalid request';
  }
  if (status === 401) {
    if ((path === '/auth/login' || path === '/api/auth/login') && data && data.error) {
      return data.error;
    }
    return 'Please log in again';
  }
  if (status === 403) {
    return (data && data.error) || 'You do not have permission for this action';
  }
  if (status === 404) {
    return (data && data.error) || 'Not found';
  }
  if (status === 409) {
    if (
      data &&
      (data.code === 'EMAIL_EXISTS' ||
        data.code === 'SEAT_TAKEN' ||
        data.code === 'SEAT_UNAVAILABLE' ||
        data.code === 'CAPACITY_BELOW_IN_USE' ||
        data.code === 'EVENT_HAS_RESERVATIONS' ||
        data.code === 'SEAT_IN_USE')
    ) {
      return data.error;
    }
    return 'Not enough seats left';
  }
  if (status === 410) {
    return 'Your hold expired';
  }
  if (status === 422) {
    return 'Idempotency key conflict';
  }
  if (status === 429) {
    return (data && data.error) || 'Too many requests, please try again shortly';
  }
  return (data && data.error) || `Request failed (${status})`;
}

export async function apiRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = options.signal ? null : new AbortController();
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), options.timeoutMs || 25000)
    : null;

  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers,
      signal: options.signal || controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new ApiError(408, 'Request timed out. Please try again.', null);
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
  const data = await res.json().catch(() => ({}));

  if (res.status === 401) {
    clearSession();
    const isAuthPage =
      window.location.pathname === '/login.html' ||
      window.location.pathname === '/login';
    const isLoginCall = path === '/auth/login' || path === '/api/auth/login';
    if (!isAuthPage || !isLoginCall) {
      window.location.replace('/login.html');
    }
    throw new ApiError(401, mapErrorMessage(401, data, path), data);
  }

  if (!res.ok) {
    throw new ApiError(res.status, mapErrorMessage(res.status, data, path), data);
  }

  return data;
}

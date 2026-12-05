import { apiRequest } from './api.js';
import { clearSession, renderNavbar } from './auth.js';
import { setButtonLoading, showToast, svgIcon } from './ui.js';

renderNavbar('login');

const verifyingBox = document.getElementById('reset-verifying');
const invalidBox = document.getElementById('reset-invalid');
const invalidMsg = document.getElementById('reset-invalid-msg');
const alertBox = document.getElementById('reset-alert');
const successBox = document.getElementById('reset-success');
const successMsg = document.getElementById('reset-success-msg');
const form = document.getElementById('reset-form');
const passwordInput = document.getElementById('reset-password');
const confirmInput = document.getElementById('reset-confirm');
const passwordError = document.getElementById('reset-password-error');
const confirmError = document.getElementById('reset-confirm-error');
const submitBtn = document.getElementById('reset-submit');

const params = new URLSearchParams(window.location.search);
const token = (params.get('token') || '').trim();

function setFieldError(input, errEl, msg) {
  if (!msg) {
    input.removeAttribute('aria-invalid');
    errEl.textContent = '';
    errEl.classList.add('hidden');
    return;
  }
  input.setAttribute('aria-invalid', 'true');
  errEl.textContent = '';
  errEl.appendChild(
    svgIcon('M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', { size: 16 })
  );
  errEl.appendChild(document.createTextNode(msg));
  errEl.classList.remove('hidden');
}

function setAlert(msg) {
  if (!msg) {
    alertBox.textContent = '';
    alertBox.classList.add('hidden');
    return;
  }
  alertBox.textContent = '';
  alertBox.appendChild(svgIcon('M12 8v4m0 4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', { size: 16 }));
  alertBox.appendChild(document.createTextNode(` ${msg}`));
  alertBox.classList.remove('hidden');
}

function showInvalidState(msg) {
  verifyingBox.classList.add('hidden');
  form.classList.add('hidden');
  invalidMsg.textContent = msg || 'This password reset link is invalid or has expired.';
  invalidBox.classList.remove('hidden');
}

async function validateTokenOnLoad() {
  if (!token || token.length < 32) {
    showInvalidState('Missing or invalid password reset token. Please request a new reset link.');
    return;
  }
  try {
    await apiRequest(`/api/auth/reset-password/validate?token=${encodeURIComponent(token)}`);
    verifyingBox.classList.add('hidden');
    form.classList.remove('hidden');
    passwordInput.focus();
  } catch (err) {
    showInvalidState(err.message || 'This password reset link is invalid or has expired.');
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setAlert('');

  const password = passwordInput.value;
  const confirmPassword = confirmInput.value;

  const passwordValid = password.length >= 8 && password.length <= 128;
  const confirmValid = password === confirmPassword && confirmPassword.length >= 8;

  setFieldError(
    passwordInput,
    passwordError,
    passwordValid ? '' : 'Password must be between 8 and 128 characters.'
  );
  setFieldError(
    confirmInput,
    confirmError,
    confirmValid ? '' : 'Passwords do not match.'
  );

  if (!passwordValid || !confirmValid) return;

  setButtonLoading(submitBtn, true, 'Resetting password...');
  try {
    const res = await apiRequest('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password, confirmPassword }),
    });
    clearSession();
    form.classList.add('hidden');
    successMsg.textContent =
      res.message || 'Your password has been reset successfully. Please log in with your new password.';
    successBox.classList.remove('hidden');
    showToast('Password updated. You can now log in.');
  } catch (err) {
    if (err.status === 400 && /invalid|expired/i.test(err.message || '')) {
      showInvalidState(err.message);
    } else {
      setAlert(err.message || 'Unable to reset password.');
    }
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

validateTokenOnLoad();

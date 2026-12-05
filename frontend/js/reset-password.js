import { apiRequest } from './api.js';
import { clearSession, renderNavbar } from './auth.js';
import {
  bindPasswordToggle,
  setButtonLoading,
  setFieldError,
  setFormBanner,
  showToast,
  validateStrongPassword,
} from './ui.js';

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

bindPasswordToggle(passwordInput, document.getElementById('toggle-reset-password'));
bindPasswordToggle(confirmInput, document.getElementById('toggle-reset-confirm'));

const params = new URLSearchParams(window.location.search);
const token = (params.get('token') || '').trim();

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
  setFormBanner(alertBox, '');

  const password = passwordInput.value;
  const confirmPassword = confirmInput.value;

  const passwordErrMsg = validateStrongPassword(password);
  const confirmValid = password === confirmPassword && confirmPassword.length > 0;

  setFieldError(passwordInput, passwordError, passwordErrMsg);
  setFieldError(confirmInput, confirmError, confirmValid ? '' : 'Passwords do not match.');

  if (passwordErrMsg || !confirmValid) return;

  setButtonLoading(submitBtn, true, 'Resetting password...');
  try {
    const res = await apiRequest('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password, confirmPassword }),
    });
    clearSession();
    form.classList.add('hidden');
    successMsg.textContent =
      res.message || 'Your password has been reset successfully. Redirecting to login...';
    successBox.classList.remove('hidden');
    showToast('Password updated. Redirecting to login...');
    setTimeout(() => {
      window.location.replace('/login.html?reset=success');
    }, 900);
  } catch (err) {
    if (err.status === 400 && /invalid|expired/i.test(err.message || '')) {
      showInvalidState(err.message);
    } else {
      setFormBanner(alertBox, err.message || 'Unable to reset password.');
    }
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

validateTokenOnLoad();

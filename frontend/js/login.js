import { apiRequest } from './api.js';
import { getHomeForRole, setSession, verifyAndRestoreSession, renderNavbar } from './auth.js';
import {
  bindPasswordToggle,
  setButtonLoading,
  setFieldError,
  setFormBanner,
  showToast,
} from './ui.js';

verifyAndRestoreSession({ redirectIfAuthenticated: true });
renderNavbar('login');

const form = document.getElementById('login-form');
const emailInput = document.getElementById('login-email');
const passwordInput = document.getElementById('login-password');
const rememberInput = document.getElementById('login-remember');
const submitBtn = document.getElementById('login-submit');
const alertBox = document.getElementById('login-alert');
const successBox = document.getElementById('login-success');
const emailError = document.getElementById('login-email-error');
const passwordError = document.getElementById('login-password-error');

bindPasswordToggle(passwordInput, document.getElementById('toggle-login-password'));

const params = new URLSearchParams(window.location.search);
if (params.get('registered') === '1') {
  setFormBanner(successBox, 'Account created successfully. Please log in to continue.', 'success');
} else if (params.get('reset') === 'success') {
  setFormBanner(successBox, 'Your password has been reset successfully. Please log in with your new password.', 'success');
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setFormBanner(alertBox, '');
  setFormBanner(successBox, '');

  const email = emailInput.value.trim();
  const password = passwordInput.value;
  const rememberMe = Boolean(rememberInput?.checked);

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  setFieldError(emailInput, emailError, emailValid ? '' : 'Enter a valid email address.');
  setFieldError(
    passwordInput,
    passwordError,
    password.length >= 8 ? '' : 'Password must be at least 8 characters.'
  );

  if (!emailValid || password.length < 8) return;

  setButtonLoading(submitBtn, true, 'Logging in...');
  try {
    const data = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, rememberMe }),
    });
    setSession({ ...data, rememberMe });
    window.location.replace(getHomeForRole(data.user));
  } catch (err) {
    setFormBanner(alertBox, err.message);
    showToast(err.message, 'error');
    setButtonLoading(submitBtn, false);
  }
});

import { apiRequest } from './api.js';
import { verifyAndRestoreSession, renderNavbar } from './auth.js';
import {
  bindPasswordToggle,
  setButtonLoading,
  setFieldError,
  setFormBanner,
  showToast,
  validateStrongPassword,
} from './ui.js';

verifyAndRestoreSession({ redirectIfAuthenticated: true });
renderNavbar('signup');

const form = document.getElementById('signup-form');
const nameInput = document.getElementById('signup-name');
const emailInput = document.getElementById('signup-email');
const passwordInput = document.getElementById('signup-password');
const confirmInput = document.getElementById('signup-confirm');
const submitBtn = document.getElementById('signup-submit');
const alertBox = document.getElementById('signup-alert');
const nameError = document.getElementById('signup-name-error');
const emailError = document.getElementById('signup-email-error');
const passwordError = document.getElementById('signup-password-error');
const confirmError = document.getElementById('signup-confirm-error');

bindPasswordToggle(passwordInput, document.getElementById('toggle-signup-password'));
bindPasswordToggle(confirmInput, document.getElementById('toggle-signup-confirm'));

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setFormBanner(alertBox, '');

  const name = nameInput.value.trim();
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  const confirmPassword = confirmInput.value;

  const nameValid = name.length >= 1;
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const passwordErrMsg = validateStrongPassword(password);
  const confirmValid = password === confirmPassword && confirmPassword.length > 0;

  setFieldError(nameInput, nameError, nameValid ? '' : 'Enter your full name.');
  setFieldError(emailInput, emailError, emailValid ? '' : 'Enter a valid email address.');
  setFieldError(passwordInput, passwordError, passwordErrMsg);
  setFieldError(confirmInput, confirmError, confirmValid ? '' : 'Passwords do not match.');

  if (!nameValid || !emailValid || passwordErrMsg || !confirmValid) return;

  setButtonLoading(submitBtn, true, 'Creating account...');
  try {
    await apiRequest('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ name, email, password, confirmPassword }),
    });
    showToast('Account created! Please log in.');
    window.location.replace('/login.html?registered=1');
  } catch (err) {
    setFormBanner(alertBox, err.message);
    showToast(err.message, 'error');
    setButtonLoading(submitBtn, false);
  }
});

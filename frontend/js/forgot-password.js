import { apiRequest } from './api.js';
import { renderNavbar } from './auth.js';
import { setButtonLoading, setFieldError, setFormBanner } from './ui.js';

renderNavbar('login');

const form = document.getElementById('forgot-form');
const emailInput = document.getElementById('forgot-email');
const emailError = document.getElementById('forgot-email-error');
const submitBtn = document.getElementById('forgot-submit');
const alertBox = document.getElementById('forgot-alert');
const successBox = document.getElementById('forgot-success');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setFormBanner(alertBox, '');
  setFormBanner(successBox, '');

  const email = emailInput.value.trim();
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  setFieldError(emailInput, emailError, valid ? '' : 'Enter a valid email address.');
  if (!valid) return;

  setButtonLoading(submitBtn, true, 'Sending reset link...');
  try {
    const res = await apiRequest('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    setFormBanner(
      successBox,
      res.message ||
        'If an account matches that email address, password reset instructions have been sent.',
      'success'
    );
    form.reset();
  } catch (err) {
    setFormBanner(alertBox, err.message || 'Unable to process password reset request.');
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

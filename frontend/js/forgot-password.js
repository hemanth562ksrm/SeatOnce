import { apiRequest } from './api.js';
import { renderNavbar } from './auth.js';
import { setButtonLoading, svgIcon } from './ui.js';

renderNavbar('login');

const form = document.getElementById('forgot-form');
const emailInput = document.getElementById('forgot-email');
const emailError = document.getElementById('forgot-email-error');
const submitBtn = document.getElementById('forgot-submit');
const alertBox = document.getElementById('forgot-alert');
const successBox = document.getElementById('forgot-success');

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

function setSuccess(msg) {
  if (!msg) {
    successBox.textContent = '';
    successBox.classList.add('hidden');
    return;
  }
  successBox.textContent = '';
  successBox.appendChild(svgIcon('M20 6L9 17l-5-5', { size: 16 }));
  successBox.appendChild(document.createTextNode(` ${msg}`));
  successBox.classList.remove('hidden');
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setAlert('');
  setSuccess('');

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
    setSuccess(
      res.message ||
        'If an account matches that email address, password reset instructions have been sent.'
    );
    form.reset();
  } catch (err) {
    setAlert(err.message || 'Unable to process password reset request. Please try again later.');
  } finally {
    setButtonLoading(submitBtn, false);
  }
});

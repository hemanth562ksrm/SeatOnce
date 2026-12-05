import { apiRequest } from './api.js';
import { getHomeForRole, isLoggedIn, setSession, renderNavbar } from './auth.js';
import { setButtonLoading, showToast, svgIcon } from './ui.js';

if (isLoggedIn()) {
  window.location.replace(getHomeForRole());
}

renderNavbar('login');

const form = document.getElementById('login-form');
const emailInput = document.getElementById('login-email');
const passwordInput = document.getElementById('login-password');
const rememberInput = document.getElementById('login-remember');
const submitBtn = document.getElementById('login-submit');
const alertBox = document.getElementById('login-alert');
const emailError = document.getElementById('login-email-error');
const passwordError = document.getElementById('login-password-error');
const forgotToggle = document.getElementById('forgot-toggle');
const forgotPanel = document.getElementById('forgot-panel');
const forgotEmail = document.getElementById('forgot-email');
const forgotSubmit = document.getElementById('forgot-submit');
const forgotResult = document.getElementById('forgot-result');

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

function setFormAlert(msg) {
  if (!msg) {
    alertBox.textContent = '';
    alertBox.classList.add('hidden');
    return;
  }
  alertBox.textContent = '';
  alertBox.appendChild(
    svgIcon('M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', { size: 16 })
  );
  alertBox.appendChild(document.createTextNode(msg));
  alertBox.classList.remove('hidden');
}

forgotToggle?.addEventListener('click', () => {
  forgotPanel.classList.toggle('hidden');
  if (!forgotPanel.classList.contains('hidden')) {
    forgotEmail.value = emailInput.value.trim();
    forgotEmail.focus();
  }
});

forgotSubmit?.addEventListener('click', async () => {
  const email = forgotEmail.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    forgotResult.textContent = 'Enter a valid email address first.';
    return;
  }
  setButtonLoading(forgotSubmit, true, 'Checking...');
  try {
    const res = await apiRequest('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    forgotResult.textContent = res.message;
  } catch (err) {
    forgotResult.textContent = err.message;
  } finally {
    setButtonLoading(forgotSubmit, false);
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setFormAlert('');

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
    setFormAlert(err.message);
    showToast(err.message, 'error');
    setButtonLoading(submitBtn, false);
  }
});

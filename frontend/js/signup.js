import { apiRequest } from './api.js';
import { getHomeForRole, isLoggedIn, setSession, renderNavbar } from './auth.js';
import { setButtonLoading, showToast, svgIcon } from './ui.js';

if (isLoggedIn()) {
  window.location.replace(getHomeForRole());
}

renderNavbar('signup');

const form = document.getElementById('signup-form');
const nameInput = document.getElementById('signup-name');
const emailInput = document.getElementById('signup-email');
const passwordInput = document.getElementById('signup-password');
const submitBtn = document.getElementById('signup-submit');
const alertBox = document.getElementById('signup-alert');
const nameError = document.getElementById('signup-name-error');
const emailError = document.getElementById('signup-email-error');
const passwordError = document.getElementById('signup-password-error');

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

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setFormAlert('');

  const name = nameInput.value.trim();
  const email = emailInput.value.trim();
  const password = passwordInput.value;

  const nameValid = name.length >= 1;
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const passwordValid = password.length >= 8;

  setFieldError(nameInput, nameError, nameValid ? '' : 'Enter your name.');
  setFieldError(emailInput, emailError, emailValid ? '' : 'Enter a valid email address.');
  setFieldError(
    passwordInput,
    passwordError,
    passwordValid ? '' : 'Password must be at least 8 characters.'
  );

  if (!nameValid || !emailValid || !passwordValid) return;

  setButtonLoading(submitBtn, true, 'Creating account...');
  try {
    const data = await apiRequest('/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });
    setSession(data);
    window.location.replace(getHomeForRole(data.user));
  } catch (err) {
    setFormAlert(err.message);
    showToast(err.message, 'error');
    setButtonLoading(submitBtn, false);
  }
});

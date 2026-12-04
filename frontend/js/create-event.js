import { apiRequest } from './api.js';
import { requireAuth, renderNavbar } from './auth.js';
import { setButtonLoading, showToast, svgIcon } from './ui.js';

if (!requireAuth()) {
  throw new Error('Unauthorized');
}

renderNavbar('create-event');

const form = document.getElementById('create-event-form');
const nameInput = document.getElementById('event-name');
const capacityInput = document.getElementById('event-capacity');
const submitBtn = document.getElementById('create-event-submit');
const alertBox = document.getElementById('create-alert');
const nameError = document.getElementById('event-name-error');
const capacityError = document.getElementById('event-capacity-error');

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
  const rawCap = capacityInput.value.trim();
  const capacity = Number(rawCap);
  const capValid = rawCap !== '' && Number.isInteger(capacity) && capacity >= 1 && capacity <= 100000;
  const nameValid = name.length >= 3 && name.length <= 100;

  setFieldError(nameInput, nameError, nameValid ? '' : 'Event name must be between 3 and 100 characters.');
  setFieldError(
    capacityInput,
    capacityError,
    capValid ? '' : 'Capacity must be an integer between 1 and 100,000.'
  );

  if (!nameValid || !capValid) return;

  setButtonLoading(submitBtn, true, 'Creating...');
  try {
    const created = await apiRequest('/events', {
      method: 'POST',
      body: JSON.stringify({ name, capacity }),
    });
    window.location.replace(`/event.html?id=${encodeURIComponent(created.id)}`);
  } catch (err) {
    setFormAlert(err.message);
    showToast(err.message, 'error');
    setButtonLoading(submitBtn, false);
  }
});

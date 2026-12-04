import { apiRequest } from './api.js';
import { requireAdmin, renderNavbar } from './auth.js';
import { isValidHttpUrl, setButtonLoading, showToast, svgIcon } from './ui.js';

if (!requireAdmin()) {
  throw new Error('Forbidden');
}

renderNavbar('create-event');

const form = document.getElementById('create-event-form');
const nameInput = document.getElementById('event-name');
const capacityInput = document.getElementById('event-capacity');
const dateInput = document.getElementById('event-date');
const locationInput = document.getElementById('event-location');
const imageInput = document.getElementById('event-image-url');
const submitBtn = document.getElementById('create-event-submit');
const alertBox = document.getElementById('create-alert');

const nameError = document.getElementById('event-name-error');
const capacityError = document.getElementById('event-capacity-error');
const dateError = document.getElementById('event-date-error');
const locationError = document.getElementById('event-location-error');
const imageError = document.getElementById('event-image-error');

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
  const rawDate = dateInput.value.trim();
  const location = locationInput.value.trim();
  const imageUrl = imageInput.value.trim();

  const nameValid = name.length >= 3 && name.length <= 100;
  const capValid = rawCap !== '' && Number.isInteger(capacity) && capacity >= 1 && capacity <= 100000;
  const dateValid = !rawDate || !Number.isNaN(Date.parse(rawDate));
  const locValid = !location || (location.length >= 2 && location.length <= 120);
  const imageValid = !imageUrl || isValidHttpUrl(imageUrl);

  setFieldError(nameInput, nameError, nameValid ? '' : 'Event name must be between 3 and 100 characters.');
  setFieldError(capacityInput, capacityError, capValid ? '' : 'Capacity must be an integer between 1 and 100,000.');
  setFieldError(dateInput, dateError, dateValid ? '' : 'Enter a valid date and time.');
  setFieldError(locationInput, locationError, locValid ? '' : 'Location must be between 2 and 120 characters.');
  setFieldError(imageInput, imageError, imageValid ? '' : 'Image URL must start with http:// or https://.');

  if (!nameValid || !capValid || !dateValid || !locValid || !imageValid) return;

  const payload = { name, capacity };
  if (rawDate) payload.event_date = new Date(rawDate).toISOString();
  if (location) payload.location = location;
  if (imageUrl) payload.image_url = imageUrl;

  setButtonLoading(submitBtn, true, 'Creating...');
  try {
    await apiRequest('/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    window.location.replace('/admin.html');
  } catch (err) {
    setFormAlert(err.message);
    showToast(err.message, 'error');
    setButtonLoading(submitBtn, false);
  }
});

import { apiRequest } from './api.js';
import { EVENT_MANAGER_ROLES, getUser, requireRoles, renderAppShell } from './auth.js';
import { applyEventImage, isValidHttpUrl, setButtonLoading, showToast } from './ui.js';

if (!requireRoles(...EVENT_MANAGER_ROLES)) {
  throw new Error('Forbidden');
}

renderAppShell({
  activeKey: 'add-event',
  pageTitle: 'Create Event',
  welcomeSubtitle: `Organizing as ${getUser()?.name || 'Admin'}`,
});

const form = document.getElementById('create-event-form');
const nameInput = document.getElementById('ce-name');
const catInput = document.getElementById('ce-category');
const capInput = document.getElementById('ce-capacity');
const priceInput = document.getElementById('ce-price');
const locInput = document.getElementById('ce-location');
const venueInput = document.getElementById('ce-venue');
const dateInput = document.getElementById('ce-date');
const endDateInput = document.getElementById('ce-end-date');
const descInput = document.getElementById('ce-description');
const imageInput = document.getElementById('ce-image');
const fileInput = document.getElementById('ce-image-file');
const previewImg = document.getElementById('ce-preview');
const submitBtn = document.getElementById('ce-submit');
const alertBox = document.getElementById('ce-alert');

imageInput.addEventListener('input', () => {
  const val = imageInput.value.trim();
  applyEventImage(previewImg, isValidHttpUrl(val) ? val : '', nameInput.value.trim());
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    showToast('Image must be <= 2 MB.', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const uploaded = await apiRequest('/api/events/upload-image', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, dataUrl: reader.result }),
      });
      imageInput.value = uploaded.image_url;
      applyEventImage(previewImg, uploaded.image_url, nameInput.value.trim());
      showToast('Image uploaded!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  reader.readAsDataURL(file);
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  alertBox.classList.add('hidden');

  const name = nameInput.value.trim();
  const capacity = Number(capInput.value);
  const priceRupees = Number(priceInput.value || 0);
  const basePriceCents = Math.max(0, Math.round(priceRupees * 100));
  const imageUrl = imageInput.value.trim();

  if (name.length < 3) {
    alertBox.textContent = 'Event name must be at least 3 characters.';
    alertBox.classList.remove('hidden');
    return;
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000) {
    alertBox.textContent = 'Capacity must be an integer between 1 and 100,000.';
    alertBox.classList.remove('hidden');
    return;
  }
  if (imageUrl && !isValidHttpUrl(imageUrl)) {
    alertBox.textContent = 'Image URL must start with http://, https://, or /images/.';
    alertBox.classList.remove('hidden');
    return;
  }

  setButtonLoading(submitBtn, true, 'Creating...');
  try {
    const ev = await apiRequest('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        name,
        capacity,
        category: catInput.value,
        location: locInput.value.trim() || null,
        venue: venueInput.value.trim() || null,
        description: descInput.value.trim() || null,
        image_url: imageUrl || null,
        event_date: dateInput.value ? new Date(dateInput.value).toISOString() : null,
        end_date: endDateInput.value ? new Date(endDateInput.value).toISOString() : null,
        base_price_cents: basePriceCents,
      }),
    });
    showToast(`Event "${ev.name}" created!`, 'success');
    window.location.href = `/event.html?id=${encodeURIComponent(ev.id)}`;
  } catch (err) {
    alertBox.textContent = err.message;
    alertBox.classList.remove('hidden');
    setButtonLoading(submitBtn, false);
  }
});

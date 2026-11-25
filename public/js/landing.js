import { $, loadName, saveName, userId } from './lib.js';

const form = $('#entry-form');
const nameInput = $('#display-name');
const codeInput = $('#room-code');
const errorEl = $('#landing-error');
const createBtn = $('#create-btn');
const joinBtn = $('#join-btn');

const savedName = loadName();
if (savedName) nameInput.value = savedName;

if (!savedName) {
  nameInput.focus();
} else if (!matchRoomLink(location.search)) {
  codeInput.focus();
}

function showError(message) {
  errorEl.textContent = message;
  errorEl.hidden = false;
}

function clearError() {
  errorEl.hidden = true;
  errorEl.textContent = '';
}

function normalizeCode(raw) {
  const linkMatch = String(raw).match(/\/r\/([a-z0-9]{4,8})/i);
  if (linkMatch) return linkMatch[1].toUpperCase();
  return String(raw).replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 6);
}

function matchRoomLink() {
  const match = location.search.match(/[?&]code=([a-z0-9]{4,8})/i);
  return match ? match[1].toUpperCase() : '';
}

const presetCode = matchRoomLink();
if (presetCode) codeInput.value = presetCode;

nameInput.addEventListener('input', clearError);
codeInput.addEventListener('input', () => {
  const normalized = normalizeCode(codeInput.value);
  if (codeInput.value !== normalized) codeInput.value = normalized;
  clearError();
});

codeInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  joinBtn.click();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearError();

  const name = nameInput.value.replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) {
    showError('Please tell us your name first.');
    nameInput.focus();
    return;
  }

  const intent = event.submitter?.value === 'join' ? 'join' : 'create';
  saveName(name);

  if (intent === 'join') {
    const code = normalizeCode(codeInput.value);
    if (code.length !== 6) {
      showError('Room codes are six characters long. Check the link and try again.');
      codeInput.focus();
      return;
    }
    location.href = `/r/${code}`;
    return;
  }

  createBtn.classList.add('is-loading');
  joinBtn.disabled = true;

  try {
    const response = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, userId: userId() }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.code) {
      throw new Error(data.error || 'Could not create the room. Please try again.');
    }
    location.href = `/r/${data.code}`;
  } catch (error) {
    createBtn.classList.remove('is-loading');
    joinBtn.disabled = false;
    showError(error.message || 'Could not reach the server. Please try again.');
  }
});

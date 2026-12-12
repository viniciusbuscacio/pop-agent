/* global document, localStorage */
import { popTarget } from './target.mjs';

const byId = (id) => document.getElementById(id);
const key = 'pop-destination';
let destination = null;

function show(editing, message) {
  byId('address').value = destination ?? '';
  byId('destination').textContent = destination ?? '';
  byId('setup').hidden = !editing;
  byId('saved').hidden = editing;
  if (destination && !editing) byId('open').href = destination;
  else byId('open').removeAttribute('href');
  byId('status').textContent = message;
}

try {
  const saved = localStorage.getItem(key);
  destination = popTarget(saved);
  if (saved !== null && !destination) localStorage.removeItem(key);
  show(!destination, destination ? 'Address saved. Server status not checked.' : 'No valid address configured.');
} catch {
  show(true, 'Local storage unavailable. Open your Pop address directly in Edge.');
}

byId('setup').addEventListener('submit', (event) => {
  event.preventDefault();
  const url = popTarget(byId('address').value);
  if (!url) {
    byId('status').textContent = 'Not saved. Use an HTTPS origin or /chat/chat-… address for your own Pop server.';
    byId('address').focus();
    return;
  }
  try {
    localStorage.setItem(key, url);
  } catch {
    byId('status').textContent = 'Could not save the address on this device.';
    return;
  }
  destination = url;
  show(false, 'Address saved. Server status not checked.');
  byId('open').focus();
});

byId('cancel').onclick = () => show(!destination, 'Edit cancelled.');
byId('change').onclick = () => {
  show(true, 'Edit your saved address.');
  byId('address').focus();
};
byId('forget').onclick = () => {
  try {
    localStorage.removeItem(key);
  } catch {
    byId('status').textContent = 'Could not forget the address on this device.';
    return;
  }
  destination = null;
  show(true, 'Saved address removed. This does not sign you out of Pop.');
  byId('address').focus();
};

byId('chat').onclick = () => {
  if (!destination) return;
  byId('origin').textContent = new URL(destination).origin;
  byId('view').src = destination;
  document.querySelector('main').hidden = true;
  byId('conversation').hidden = false;
};
byId('back').onclick = () => {
  byId('view').removeAttribute('src');
  byId('conversation').hidden = true;
  document.querySelector('main').hidden = false;
};

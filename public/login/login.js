// The door for people who arrive on the website.
//
// Inside Telegram there is no login: the client already knows who you are from
// the signed payload, so this module is only wired up when the game is opened
// in a normal browser tab. "Play without an account" is a real choice and is
// remembered, otherwise the door would keep asking.

const SESSION_KEY = 'zendrift_session';
const GUEST_KEY = 'zendrift_guest';

export function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.token && parsed.playerId ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSession(value) {
  try {
    if (value) {
      localStorage.setItem(SESSION_KEY, JSON.stringify(value));
      localStorage.removeItem(GUEST_KEY);
    } else {
      localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    /* private mode */
  }
}

/** True when this browser chose to play without an account. */
export function isGuest() {
  try {
    return localStorage.getItem(GUEST_KEY) === '1';
  } catch {
    return false;
  }
}

export function createLogin({ root, statusEl, onSignedIn }) {
  const email = root.querySelector('#loginEmail');
  const password = root.querySelector('#loginPassword');
  const btnSignIn = root.querySelector('#btnSignIn');
  const btnRegister = root.querySelector('#btnRegister');
  const btnGuest = root.querySelector('#btnGuest');

  let busy = false;

  function say(message) {
    if (statusEl) statusEl.textContent = message;
  }

  async function call(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'That did not work');
    return data;
  }

  async function submit(kind) {
    if (busy) return;
    const mail = (email.value || '').trim();
    const pass = password.value || '';

    // validate before the server is bothered: a clear sentence beats a 400
    if (!mail || !pass) {
      say('Enter an email and a password.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mail)) {
      say('That does not look like an email address.');
      email.focus();
      return;
    }
    if (pass.length < 8) {
      say('A password needs at least 8 characters.');
      password.focus();
      return;
    }
    busy = true;
    btnSignIn.disabled = true;
    btnRegister.disabled = true;
    say(kind === 'register' ? 'Creating your account…' : 'Signing in…');
    try {
      const data = await call(`/api/auth/${kind === 'register' ? 'register' : 'login'}`, {
        email: mail,
        password: pass,
      });
      writeSession({ token: data.token, playerId: data.playerId });
      say('');
      onSignedIn?.(data);
    } catch (err) {
      say(err.message || 'Could not sign in.');
    } finally {
      busy = false;
      btnSignIn.disabled = false;
      btnRegister.disabled = false;
    }
  }

  btnSignIn.addEventListener('click', () => submit('login'));
  btnRegister.addEventListener('click', () => submit('register'));
  btnGuest.addEventListener('click', () => {
    writeSession(null);
    try {
      localStorage.setItem(GUEST_KEY, '1');
    } catch {
      /* private mode */
    }
    // The next screen waits on the server for the hero. With a slow or missing
    // database that is a few seconds of nothing, so say something first.
    say('Opening your hero…');
    onSignedIn?.(null);
  });
  password.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit('login');
  });

  return {
    focus() {
      email.value = '';
      password.value = '';
      say('');
      setTimeout(() => email.focus(), 80);
    },
  };
}

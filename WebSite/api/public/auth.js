const form = document.querySelector('[data-auth]');
const message = document.querySelector('.auth-message');
const birthdate = form.elements.namedItem('birthdate');
if (birthdate) birthdate.max = new Date().toISOString().slice(0, 10);
const identityLabel = document.querySelector('#login-identity-label');
document.querySelectorAll('[data-login-mode]').forEach(button => {
  button.addEventListener('click', () => {
    const isAdmin = button.dataset.loginMode === 'admin';
    document.querySelectorAll('[data-login-mode]').forEach(option => {
      const selected = option === button;
      option.classList.toggle('is-selected', selected);
      option.setAttribute('aria-pressed', String(selected));
    });
    identityLabel.textContent = isAdmin ? 'Admin username' : 'Email address';
    form.elements.namedItem('email').placeholder = isAdmin ? 'admin' : 'you@example.com';
    form.elements.namedItem('email').value = '';
    message.textContent = '';
  });
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  message.textContent = '';
  try {
    const data = Object.fromEntries(new FormData(form));
    const response = await fetch(`/api/auth/${form.dataset.auth}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!result.success) throw new Error(result.error || 'Unable to sign in');
    if (form.dataset.auth === 'forgot-password' || form.dataset.auth === 'reset-password') {
      message.textContent = result.data.message;
      if (form.dataset.auth === 'forgot-password') form.reset();
      return;
    }
    const next = new URLSearchParams(location.search).get('next');
    if (result.data.role === 'admin') location.href = '/admin.html';
    else if (form.dataset.auth === 'login' && ['orders', 'chat', 'account', 'settings', 'password'].includes(next)) location.href = `/#${next}`;
    else location.href = '/#shop';
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

const resetToken = form.elements.namedItem('token');
if (resetToken) {
  resetToken.value = new URLSearchParams(location.hash.slice(1)).get('token') || '';
  if (resetToken.value) history.replaceState(null, '', location.pathname);
}
if (resetToken && !resetToken.value) message.textContent = 'This reset link is missing its token. Request a new link.';

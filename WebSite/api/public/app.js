const $ = s => document.querySelector(s);
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const tk = n => '৳' + Number(n).toLocaleString('en-BD');
const imageSrc = value => {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value, location.origin);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.origin === location.origin ? `${url.pathname}${url.search}${url.hash}` : url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
};
const load = () => {
  try {
    const rows = JSON.parse(localStorage.cart);
    if (!Array.isArray(rows)) return [];
    return rows.filter(item => item && Number.isInteger(Number(item.id)) && Number.isInteger(Number(item.qty)) && item.qty > 0)
      .map(item => {
        const stock = Number.isInteger(item.stock) ? item.stock : Number.isInteger(item.max) ? item.max : 20;
        return { ...item, id: Number(item.id), qty: Number(item.qty), stock, active: item.active !== false, max: Math.min(stock, 20) };
      });
  } catch { return []; }
};
let cart = load(), user = null, shown = [], build = null, filter = {}, page = 1, chatConversationId = null, chatTimer;
let builderProducts = [], manualBuild = null, builderMode = 'custom', manualCheckSequence = 0, pendingSavedBuild = null;
let stripeClient = null, stripeElements = null;

async function api(path, method = 'GET', body, headers = {}) {
  const res = await fetch('/api/' + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({ error: res.status === 429 ? 'Too many attempts. Try again later.' : 'Request failed' }));
  if (!json.success) throw new Error(json.error);
  return json.data;
}
const say = t => { $('#msg').textContent = t; };
const save = () => {
  if (cart.length) localStorage.cart = JSON.stringify(cart);
  else localStorage.removeItem('cart');
  delete localStorage.key;
  nav();
};
function setServerCart(data) {
  cart = data.items.map(item => ({
    id: item.id,
    name: item.name,
    price: item.price,
    image_url: item.image_url,
    stock: item.stock,
    active: item.active,
    max: Math.min(item.stock, 20),
    qty: item.quantity,
  }));
  nav();
}
async function refreshCart() {
  if (user) setServerCart(await api('cart'));
  return cart;
}
async function mergeGuestCart() {
  const pending = load();
  for (const guestItem of pending) {
    try {
      const current = cart.find(item => item.id === guestItem.id);
      setServerCart(await api('cart/items', 'POST', {
        productId: guestItem.id,
        quantity: (current?.qty || 0) + guestItem.qty,
      }));
      pending.splice(pending.indexOf(guestItem), 1);
      if (pending.length) localStorage.cart = JSON.stringify(pending);
      else localStorage.removeItem('cart');
    } catch (error) {
      say(`Could not sync a saved cart item: ${error.message}`);
      break;
    }
  }
}
function showStripePayment(payment) {
  if (!window.Stripe) throw new Error('Stripe.js did not load. Check your connection and try again.');
  stripeClient = window.Stripe(payment.publishable_key);
  stripeElements = stripeClient.elements({ clientSecret: payment.client_secret });
  $('#app').innerHTML = `<section class="stripe-payment"><span class="auth-eyebrow">SECURE PAYMENT</span><h1>Pay for order #${esc(payment.orderId)}</h1>
    <p>Total: <strong>${tk(payment.total)}</strong></p><form data-form="stripe-payment" class="card">
      <div id="stripe-payment-element"></div><button>Pay securely</button>
    </form></section>`;
  stripeElements.create('payment').mount('#stripe-payment-element');
}
async function completeStripeRedirect() {
  const clientSecret = new URLSearchParams(location.search).get('payment_intent_client_secret');
  const publishableKey = sessionStorage.getItem('stripePublishableKey');
  if (!clientSecret || !publishableKey || !window.Stripe) return;

  const { paymentIntent, error } = await window.Stripe(publishableKey).retrievePaymentIntent(clientSecret);
  sessionStorage.removeItem('stripePublishableKey');
  history.replaceState(null, '', `${location.pathname}${location.hash || '#orders'}`);
  if (error) {
    localStorage.removeItem('key');
    say(error.message);
    location.hash = 'cart';
  } else if (['succeeded', 'processing'].includes(paymentIntent?.status)) {
    cart = [];
    localStorage.removeItem('cart');
    delete localStorage.key;
    nav();
    say('Payment received. Your order is awaiting fulfillment.');
    location.hash = 'orders';
  } else {
    localStorage.removeItem('key');
    say('Payment did not complete. Start checkout again to retry.');
    location.hash = 'cart';
  }
}
function nav() {
  const count = cart.reduce((s, i) => s + i.qty, 0);
  $('#nav').innerHTML = `<a href="#shop">Shop</a>${user?.role === 'admin' ? '<a href="/admin.html#chat">Chat</a>' : '<a href="#chat">Chat</a>'}<a href="#builder">PC Builder</a><a href="#cart">Cart (${count})</a>` +
    (user ? `<a href="#orders">Orders</a>${user.role === 'admin' ? '<a href="/admin.html">Admin</a>' : ''}<a class="nav-account" href="#account" aria-label="Account profile" title="Account"><span class="nav-profile-avatar" aria-hidden="true">${esc((user.name || 'A').slice(0, 1).toUpperCase())}</span><span class="nav-account-name">${esc(user.name || 'Account')}</span></a><a class="nav-settings" href="#settings" aria-label="Settings" title="Settings">⚙</a><a href="#logout">Log out</a>` : '<a href="/login.html">Log in</a>');
}
async function add(p) {
  if (!p) throw new Error('Product is no longer available');
  const item = cart.find(i => i.id === p.id);
  const max = Math.min(p.stock ?? 20, 20);
  const quantity = (item?.qty || 0) + 1;
  if (quantity > max) throw new Error(`Only ${max} in stock`);
  if (user) {
    setServerCart(await api('cart/items', 'POST', { productId: p.id, quantity }));
    delete localStorage.key;
  } else {
    if (item) item.qty = quantity;
    else cart.push({ id: p.id, name: p.name, price: p.price, stock: p.stock, active: true, max, qty: 1 });
    save();
  }
  say(`Added ${p.name} to cart`);
}
const field = (name, label, type = 'text', value = '') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}"></label>`;
const select = (name, label, options) => `<label>${label}<select name="${name}">${options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
const orderStatusLabel = {
  pending: 'Awaiting payment',
  paid: 'Payment received',
  processing: 'Processing',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};
const orderTimeline = events => `<ol class="order-timeline">${events.map(event => `<li class="order-timeline-event">
  <span class="order-timeline-marker" aria-hidden="true"></span>
  <div><strong>${esc(orderStatusLabel[event.status] || event.status)}</strong>
    <time datetime="${esc(event.changed_at)}">${new Date(event.changed_at).toLocaleString()}</time>
    ${event.note ? `<small>${esc(event.note)}</small>` : ''}
  </div>
</li>`).join('')}</ol>`;
const cats = ['cpu', 'motherboard', 'ram', 'gpu', 'storage', 'psu', 'case', 'monitor', 'mouse', 'keyboard'].map(c => [c, c.toUpperCase()]);
const builderCategories = [
  ['cpu', 'Processor', true],
  ['motherboard', 'Motherboard', true],
  ['ram', 'Memory', true],
  ['gpu', 'Graphics card', false],
  ['storage', 'Storage', true],
  ['psu', 'Power supply', true],
  ['case', 'Case', true],
  ['monitor', 'Monitor', false],
  ['mouse', 'Mouse', false],
  ['keyboard', 'Keyboard', false],
];
const orderCard = (o, actions, reviewable = false) => `<div class="card"><h3>Order ${o.id}: ${esc(orderStatusLabel[o.status] || o.status)}</h3><p>${new Date(o.created_at).toLocaleString()}<br>${esc(o.shipping_address)}</p>
  <section class="order-tracking"><h4>Status timeline</h4>${orderTimeline(o.timeline || [])}</section>
  ${o.items.map(i => `<div class="line"><span>${esc(i.name)} × ${i.quantity}</span><span>${tk(i.price * i.quantity)}</span></div>${reviewable ? `<form data-form="review" data-product-id="${i.product_id}" class="review-form"><label>Rate ${esc(i.name)}<select name="rating" required><option value="">Choose a rating</option><option value="5">5 — Excellent</option><option value="4">4 — Good</option><option value="3">3 — Okay</option><option value="2">2 — Poor</option><option value="1">1 — Very poor</option></select></label><label>Comment (optional)<textarea name="body" maxlength="1000" rows="2" placeholder="Share your experience"></textarea></label><button>Send feedback</button></form>` : ''}`).join('')}<h3>${tk(o.total)}</h3>${actions}</div>`;
const button = (act, id, text, extra = '') => `<button data-act="${act}" data-id="${id}" ${extra}>${text}</button>`;
const savedBuildRows = builds => builds.length ? builds.map(saved => `<article class="saved-build-row">
  <div><h3>${esc(saved.name)}</h3><small>${saved.use_case ? esc(saved.use_case) : 'Use case not specified'} · ${tk(saved.total)}</small>
    <p>${saved.items.map(item => esc(item.name)).join(' · ')}</p></div>
  <div>${button('loadSavedBuild', saved.id, 'Load into builder', 'type="button"')} ${button('deleteSavedBuild', saved.id, 'Delete', 'type="button"')}</div>
</article>`).join('') : '<p>No saved builds yet.</p>';

const views = {
  async shop() {
    shown = await api('products?' + new URLSearchParams({ ...filter, page }));
    return `<section class="shop-hero"><div><h1>Build something powerful.</h1><p>Shop compatible parts, or <a href="#builder">let the PC Builder pick a set for your budget</a>.</p></div></section>
    <form data-form="filter" class="filter-panel">${field('q', 'Search', 'search', filter.q)}${select('category', 'Category', [['', 'All'], ...cats])}
    ${field('minPrice', 'Min price', 'number', filter.minPrice)}${field('maxPrice', 'Max price', 'number', filter.maxPrice)}
    ${select('minRating', 'Rating', [['', 'Any'], ['4', '4 and up']])}${select('sort', 'Sort', [['', 'Newest'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['rating', 'Top rated']])}<button>Search</button></form>
    <div class="grid">${shown.map(p => {
      const detailsUrl = `/product.html?id=${encodeURIComponent(p.id)}`, image = imageSrc(p.image_url);
      return `<article class="card product-card"><a class="product-image-link" href="${detailsUrl}">${image ? `<img class="product-thumbnail" src="${esc(image)}" alt="${esc(p.name)}" loading="lazy">` : ''}<div class="product-art"${image ? ' hidden' : ''}>${esc(p.category.toUpperCase().slice(0, 3))}</div></a><div class="product-info"><small class="product-category">${esc(p.category.toUpperCase())}</small><h3><a class="product-title" href="${detailsUrl}">${esc(p.name)}</a></h3><div class="product-meta"><div><span class="product-price">${tk(p.price)}</span><span class="${p.stock ? 'stock' : ''}">${p.stock ? p.stock + ' in stock' : 'Out of stock'}</span><span class="product-rating">${esc(p.rating)}</span></div>${button('add', p.id, 'Add to cart', p.stock ? '' : 'disabled')}</div></div></article>`;
    }).join('') || '<p>No parts match. Clear a filter and search again.</p>'}</div>
    <div class="pagination">${button('page', -1, 'Previous', page > 1 ? '' : 'disabled')} ${button('page', 1, 'Next', shown.length < 12 ? 'disabled' : '')}</div>`;
  },
  async builder() {
    builderProducts = await api('builder/products');
    const savedBuilds = user ? await api('builds') : [];
    const options = category => builderProducts.filter(product => product.category === category)
      .map(product => `<option value="${product.id}">${esc(product.name)} — ${tk(product.price)}${product.stock ? '' : ' — Out of stock'}</option>`).join('');
    const savedBuildsSection = user
      ? `<section class="saved-builds card"><div class="builder-section-heading"><div><h2>Saved builds</h2><p>Load a previous configuration or remove one you no longer need.</p></div></div>
          <div id="saved-build-list">${savedBuildRows(savedBuilds)}</div>
        </section>`
      : '<section class="saved-builds card"><h2>Saved builds</h2><p><a href="/login.html">Sign in</a> to save and load your configurations.</p></section>';
    return `<section class="builder-hero"><span class="auth-eyebrow">PC BUILDER</span><h1>Plan your next build.</h1><p>Choose every component yourself or get a spec-checked recommendation for your budget.</p></section>
      ${savedBuildsSection}
      <div class="builder-modes" role="tablist" aria-label="PC builder mode">
        <button type="button" role="tab" data-builder-mode="custom" aria-selected="true">Build your own</button>
        <button type="button" role="tab" data-builder-mode="suggested" aria-selected="false">Smart suggestions</button>
      </div>
      <section id="builder-custom" class="builder-mode-panel">
        <div class="builder-section-heading"><div><h2>Choose your components</h2><p>Prices update as you select parts. Compatibility is checked automatically.</p></div><span class="builder-count"><b id="manual-item-count">0</b> / 10 selected</span></div>
        <div class="builder-layout">
          <form id="custom-build" class="component-select-card"><div class="component-select-grid">
            ${builderCategories.map(([category, label, required]) => `<label class="component-field"><span>${label}<small>${required ? 'Required' : 'Optional'}</small></span><select name="${category}"><option value="">Choose ${label.toLowerCase()}</option>${options(category)}</select></label>`).join('')}
          </div></form>
          <aside class="build-summary-card"><span class="auth-eyebrow">YOUR BUILD</span><strong id="manual-total" class="build-total">${tk(0)}</strong><span class="summary-caption">Estimated component total</span>
            <div id="manual-selected" class="manual-selected"><p>Select parts to start your build.</p></div>
            <div id="manual-compatibility" class="compatibility-state">Select components to check compatibility.</div>
            <div id="manual-suggestions" class="builder-suggestions" hidden>
              ${button('suggestManualBuild', 0, 'Suggest compatible components', 'type="button"')}
              <div id="manual-suggestions-results" aria-live="polite"></div>
            </div>
            ${button('addManualBuild', 0, 'Add compatible build to cart', 'disabled')}
            ${user ? `<form data-form="save-build" data-source="custom" class="saved-build-form">
              <label>Build name<input name="name" maxlength="80" required></label>
              ${select('useCase', 'Use case (optional)', [['', 'Not specified'], ['gaming', 'Gaming'], ['productivity', 'Productivity'], ['office', 'Office']])}
              <button disabled>Save current build</button>
            </form>` : '<p><a href="/login.html">Sign in</a> to save this build.</p>'}
          </aside>
        </div>
      </section>
      <section id="builder-suggested" class="builder-mode-panel" hidden>
        <div class="builder-section-heading"><div><h2>Get a spec-matched recommendation</h2><p>We check socket, memory type, case fit, integrated graphics, and PSU headroom.</p></div></div>
        <form data-form="build" class="suggestion-controls">
          <label>Your budget (BDT)<input name="budget" type="number" min="1" step="1" value="120000" required></label>
          ${select('useCase', 'Primary use', [['gaming', 'Gaming'], ['productivity', 'Work & productivity'], ['office', 'Everyday / office']])}
          ${select('priority', 'Build priority', [['performance', 'Highest performance in budget'], ['value', 'Best performance per taka']])}
          <button>Find my build</button>
        </form>
        <div id="result" class="suggestion-result"><div class="builder-empty"><strong>Ready when you are.</strong><span>Set your budget and preferences to get a compatible build.</span></div></div>
      </section>`;
  },
  async cart() {
    if (user) await refreshCart();
    if (!cart.length) return '<h1>Your cart is empty</h1><p><a href="#shop">Browse parts</a></p>';
    const unavailable = cart.some(item => item.active === false || item.qty > item.stock);
    return `<h1>Cart</h1><div class="card">${cart.map(i => `<div class="line"><span>${esc(i.name)}<br>${tk(i.price)}${i.active === false || !i.stock ? '<br><small>Unavailable</small>' : i.qty > i.stock ? `<br><small>Only ${i.stock} in stock</small>` : ''}</span><span>${button('less', i.id, '−', 'aria-label="Remove one"')} ${i.qty} ${button('more', i.id, '+', `aria-label="Add one" ${i.qty >= Math.min(i.stock, 20) || i.active === false ? 'disabled' : ''}`)} ${button('removeCartItem', i.id, 'Remove')}</span></div>`).join('')}
    <h3>Estimated total ${tk(cart.reduce((s, i) => s + i.price * i.qty, 0))}</h3><p>The final total uses current store prices.</p>
    ${unavailable ? '<p role="alert">Update or remove unavailable items before checkout.</p>' : ''}
    ${button('clearCart', 0, 'Clear cart')}</div>
    <form data-form="checkout" class="row">${field('name', 'Full name')}${field('phone', 'Phone', 'tel')}${field('street', 'Delivery address')}${select('method', 'Delivery', [['Home delivery', 'Home delivery'], ['Store pickup', 'Store pickup']])}<button ${unavailable ? 'disabled' : ''}>Place order</button></form>`;
  },
  async orders() {
    const list = await api('orders');
    return '<h1>Your orders</h1>' + (list.map(o => orderCard(o, o.status === 'pending' ? button('cancel', o.id, 'Cancel order') : '', o.status === 'delivered')).join('') || '<p>No orders yet.</p>');
  },
  async account() {
    const account = await api('account');
    return `<section class="account-settings"><span class="auth-eyebrow">YOUR ACCOUNT</span><h1>Account details</h1><p>Review the profile and contact details saved to your account.</p>
      <dl class="account-details card">
        <div><dt>Name</dt><dd>${esc(`${account.firstName} ${account.lastName}`)}</dd></div>
        <div><dt>Email</dt><dd>${esc(account.email)}</dd></div>
        <div><dt>Phone number</dt><dd>${esc(account.phone || 'Not provided')}</dd></div>
        <div><dt>Address</dt><dd>${esc(account.address || 'Not provided')}</dd></div>
        <div><dt>Birthdate</dt><dd>${esc(account.birthdate || 'Not provided')}</dd></div>
      </dl>
      <div class="account-actions"><a class="button-link" href="#settings">Edit account details</a><a class="button-link" href="#password">Change password</a><a class="button-link" href="#builder">Saved builds</a></div>
    </section>`;
  },
  async settings() {
    const account = await api('account');
    return `<section class="account-settings"><span class="auth-eyebrow">YOUR ACCOUNT</span><h1>Profile settings</h1><p>Enter your current password to save changes to your account details.</p>
      <form data-form="account" class="account-settings-form card">
        <label>First name<input name="firstName" maxlength="80" value="${esc(account.firstName)}" autocomplete="given-name" required></label>
        <label>Last name<input name="lastName" maxlength="80" value="${esc(account.lastName)}" autocomplete="family-name" required></label>
        <label>Email<input name="email" type="email" value="${esc(account.email)}" autocomplete="email" required></label>
        <label>Phone number<input name="phone" type="tel" maxlength="32" value="${esc(account.phone)}" autocomplete="tel"></label>
        <label class="account-wide-field">Address<textarea name="address" maxlength="500" rows="3" autocomplete="street-address">${esc(account.address)}</textarea></label>
        <label>Birthdate<input name="birthdate" type="date" value="${esc(account.birthdate)}"></label>
        <label class="account-wide-field">Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label>
        <button class="account-wide-field">Save account details</button>
      </form></section>`;
  },
  password() {
    return `<section class="account-settings"><span class="auth-eyebrow">ACCOUNT SECURITY</span><h1>Change password</h1><p>Verify your current password before choosing a new one.</p>
      <form data-form="password" class="account-settings-form card">
        <label class="account-wide-field">Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label>
        <label>New password<input name="newPassword" type="password" minlength="8" autocomplete="new-password" required></label>
        <label>Confirm new password<input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required></label>
        <button class="account-wide-field">Update password</button>
      </form></section>`;
  },
  async chat() {
    const conversation = await api('chat/conversation');
    chatConversationId = conversation.id;
    const messages = await api(`chat/conversations/${chatConversationId}/messages`);
    return `<section class="customer-chat"><div class="customer-chat-heading"><span class="auth-eyebrow">TEAMX SUPPORT</span><h1>Chat with our team</h1><p>Ask about products, orders, or building your PC. We’ll reply here.</p></div>
      <div class="customer-chat-panel"><div id="chat-messages" class="chat-messages">${chatMessages(messages)}</div>
      <form data-form="chat-send" class="chat-compose"><label class="visually-hidden" for="chat-input">Your message</label><textarea id="chat-input" name="body" maxlength="2000" rows="2" placeholder="Write your message…" required></textarea><button>Send message</button></form></div></section>`;
  },
  async logout() { await api('auth/logout', 'POST'); user = null; cart = load(); nav(); location.hash = 'shop'; return ''; },
};
async function render() {
  clearInterval(chatTimer);
  const name = location.hash.slice(1) || 'shop';
  if (!user && ['orders', 'chat', 'account', 'settings', 'password'].includes(name)) { location.href = `/login.html?next=${name}`; return; }
  if (user?.role === 'admin' && name === 'admin') { location.href = '/admin.html'; return; }
  const view = views[name] ? name : 'shop';
  try {
    const html = await views[view]();
    $('#app').innerHTML = html;
    if (view === 'shop') for (const [k, v] of Object.entries(filter)) { const el = $(`[name="${k}"]`); if (el) el.value = v; }
    if (view === 'builder') {
      setBuilderMode(builderMode);
      if (pendingSavedBuild) {
        const saved = pendingSavedBuild;
        const missing = [];
        for (const item of saved.items) {
          const control = $('#custom-build').elements.namedItem(item.category);
          if (Array.from(control.options).some(option => option.value === String(item.product_id))) {
            control.value = String(item.product_id);
          } else {
            missing.push(item.name);
          }
        }
        const useCaseControl = document.querySelector('[data-source="custom"] select[name="useCase"]');
        if (useCaseControl) useCaseControl.value = saved.use_case || '';
        pendingSavedBuild = null;
        if (missing.length) say(`Unavailable saved parts were skipped: ${missing.join(', ')}`);
      }
      updateManualBuild();
    }
    if (view === 'chat') chatTimer = setInterval(refreshChat, 5000);
  } catch (e) { say(e.message); }
}
function setBuilderMode(mode) {
  builderMode = mode;
  $('#builder-custom').hidden = mode !== 'custom';
  $('#builder-suggested').hidden = mode !== 'suggested';
  document.querySelectorAll('[data-builder-mode]').forEach(tab => {
    const selected = tab.dataset.builderMode === mode;
    tab.classList.toggle('is-selected', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
}
async function updateManualBuild() {
  const form = $('#custom-build');
  if (!form) return;
  const selectedParts = Object.fromEntries(builderCategories.map(([category]) => {
    const id = Number(form.elements.namedItem(category).value);
    return [category, builderProducts.find(product => product.id === id) || null];
  }));
  const chosen = Object.values(selectedParts).filter(Boolean);
  const total = chosen.reduce((sum, product) => sum + product.price, 0);
  const requiredCategories = builderCategories.filter(([, , required]) => required).map(([category]) => category);
  const missingRequired = requiredCategories.filter(category => !selectedParts[category]);
  $('#manual-item-count').textContent = chosen.length;
  $('#manual-total').textContent = tk(total);
  $('#manual-selected').innerHTML = chosen.map(product => `<div class="manual-part-row"><span>${esc(product.name)}</span><strong>${tk(product.price)}</strong></div>`).join('') || '<p>Select parts to start your build.</p>';

  const status = $('#manual-compatibility');
  const suggestions = $('#manual-suggestions');
  const addButton = document.querySelector('[data-act="addManualBuild"]');
  const saveButton = document.querySelector('[data-form="save-build"][data-source="custom"] button');
  const sequence = ++manualCheckSequence;
  suggestions.hidden = true;
  $('#manual-suggestions-results').innerHTML = '';
  if (saveButton) saveButton.disabled = chosen.length === 0;
  if (!chosen.length) {
    status.className = 'compatibility-state';
    status.textContent = 'Select components to check compatibility.';
    manualBuild = null;
    addButton.disabled = true;
    return;
  }

  manualBuild = { parts: selectedParts, total, compatible: false };
  status.className = 'compatibility-state is-checking';
  status.textContent = 'Checking component compatibility…';
  try {
    const result = await api('headline-feature/check', 'POST', { productIds: chosen.map(product => product.id) });
    if (sequence !== manualCheckSequence) return;
    const issues = result.problems;
    manualBuild = { parts: selectedParts, total, compatible: missingRequired.length === 0 && result.compatible };
    if (issues.length) {
      status.className = 'compatibility-state has-issues';
      status.innerHTML = `<strong>Needs attention</strong><ul>${issues.map(issue => `<li>${esc(issue)}</li>`).join('')}</ul>`;
      suggestions.hidden = false;
    } else if (missingRequired.length) {
      status.className = 'compatibility-state is-checking';
      status.textContent = `Choose ${missingRequired.map(category => builderCategories.find(item => item[0] === category)[1]).join(', ')} to complete your build.`;
    } else {
      status.className = 'compatibility-state is-compatible';
      status.textContent = 'All selected parts pass the compatibility checks.';
    }
    addButton.disabled = !manualBuild.compatible;
  } catch (error) {
    if (sequence !== manualCheckSequence) return;
    status.className = 'compatibility-state has-issues';
    status.textContent = error.message;
    addButton.disabled = true;
  }
}
function chatMessages(messages) {
  return messages.map(m => `<div class="chat-bubble ${m.sender_id === user.id ? 'is-mine' : ''}"><p>${esc(m.body)}</p><time>${new Date(m.created_at).toLocaleString()}</time></div>`).join('') || '<p class="chat-empty">Start the conversation by sending a message.</p>';
}
async function refreshChat() {
  if (location.hash !== '#chat' || !chatConversationId) return;
  try {
    const box = $('#chat-messages');
    if (!box) return;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 50;
    const messages = await api(`chat/conversations/${chatConversationId}/messages`);
    box.innerHTML = chatMessages(messages);
    if (atBottom) box.scrollTop = box.scrollHeight;
  } catch (error) { say(error.message); }
}
document.addEventListener('click', async e => {
  const mode = e.target.closest('[data-builder-mode]');
  if (mode) { setBuilderMode(mode.dataset.builderMode); return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const { act } = b.dataset, id = Number(b.dataset.id);
  try {
    say(''); b.disabled = true;
    if (act === 'add') { await add(shown.find(p => p.id === id)); b.disabled = false; return; }
    if (act === 'addBuild') {
      for (const product of Object.values(build.parts).filter(Boolean)) await add(product);
      location.hash = 'cart';
      return;
    }
    if (act === 'addManualBuild') {
      if (!manualBuild?.compatible) throw new Error('Complete and fix your build before adding it to the cart');
      for (const product of Object.values(manualBuild.parts).filter(Boolean)) await add(product);
      location.hash = 'cart';
      return;
    }
    if (act === 'loadSavedBuild') {
      pendingSavedBuild = await api(`builds/${id}`);
      builderMode = 'custom';
      if (location.hash === '#builder') await render();
      else location.hash = 'builder';
      return;
    }
    if (act === 'deleteSavedBuild') {
      await api(`builds/${id}`, 'DELETE');
      say('Saved build deleted.');
      try { $('#saved-build-list').innerHTML = savedBuildRows(await api('builds')); }
      catch (error) { say(`Build deleted, but the list could not be refreshed: ${error.message}`); }
      return;
    }
    if (act === 'suggestManualBuild') {
      const productIds = Object.values(manualBuild?.parts || {}).filter(Boolean).map(product => product.id);
      const { replacements } = await api('builder/suggestions', 'POST', { productIds });
      const results = $('#manual-suggestions-results');
      results.innerHTML = replacements.length
        ? `<div class="component-suggestions"><strong>Options that improve compatibility</strong>${replacements.map(({ category, action, products }) => {
          const label = builderCategories.find(item => item[0] === category)?.[1] || category;
          return `<section class="replacement-group"><h3>${action === 'add' ? 'Add' : 'Replace'} ${esc(label)}</h3>${products.map(product => `<article class="replacement-option"><div><strong>${esc(product.name)}</strong><span>${tk(product.price)}</span><small>${product.remainingIssues.length ? `Still needs attention: ${product.remainingIssues.map(esc).join('; ')}` : 'Resolves all current compatibility issues'}</small></div>${button('useBuilderSuggestion', product.id, action === 'add' ? 'Add part' : 'Use part', `type="button" data-category="${esc(category)}"`)}</article>`).join('')}</section>`;
        }).join('')}</div>`
        : '<div class="builder-no-suggestions">No single component change improves this combination. Try Smart suggestions for a compatible build.</div>';
      if (!replacements.length) results.insertAdjacentHTML('beforeend', '<button type="button" data-builder-mode="suggested">Get a complete suggested build</button>');
      b.disabled = false;
      return;
    }
    if (act === 'useBuilderSuggestion') {
      const control = $('#custom-build').elements.namedItem(b.dataset.category);
      control.value = String(id);
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (act === 'page') page += id;
    if (act === 'more' || act === 'less') {
      const item = cart.find(row => row.id === id);
      if (!item) throw new Error('Cart item not found');
      if (user) {
        const updated = act === 'less' && item.qty === 1
          ? await api(`cart/items/${id}`, 'DELETE')
          : await api(`cart/items/${id}`, 'PATCH', { quantity: item.qty + (act === 'more' ? 1 : -1) });
        setServerCart(updated);
        delete localStorage.key;
      } else {
        item.qty = Math.min(item.qty + (act === 'more' ? 1 : -1), item.max);
        cart = cart.filter(row => row.qty > 0);
        save();
      }
    }
    if (act === 'removeCartItem') {
      if (user) setServerCart(await api(`cart/items/${id}`, 'DELETE'));
      else { cart = cart.filter(item => item.id !== id); save(); }
      delete localStorage.key;
    }
    if (act === 'clearCart') {
      if (user) setServerCart(await api('cart/clear', 'POST'));
      else { cart = []; save(); }
    }
    if (act === 'cancel') await api(`orders/${id}/cancel`, 'POST');
    if (act === 'status') {
      const result = await api(`admin/orders/${id}`, 'PATCH', { status: b.dataset.status });
      say(result.emailStatus === 'sent'
        ? 'Order status updated and customer notified.'
        : result.emailStatus === 'not_configured'
          ? 'Order status updated; email is not configured.'
          : 'Order status updated, but email delivery failed.');
    }
    await render();
  } catch (err) { say(err.message); b.disabled = false; }
});
document.addEventListener('error', e => {
  if (e.target.matches('img.product-thumbnail')) {
    e.target.hidden = true;
    const placeholder = e.target.parentElement.querySelector('.product-art');
    if (placeholder) placeholder.hidden = false;
  }
}, true);
document.addEventListener('change', e => {
  if (e.target.closest('#custom-build')) updateManualBuild();
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, kind = form.dataset.form, data = Object.fromEntries(new FormData(form)), btn = form.querySelector('button');
  try {
    say(''); btn.disabled = true;
    if (kind === 'filter') { filter = Object.fromEntries(Object.entries(data).filter(([, v]) => v)); page = 1; await render(); }
    if (kind === 'build') {
      const result = $('#result');
      result.innerHTML = '<div class="builder-loading">Comparing compatible component combinations…</div>';
      const budget = Number(data.budget);
      build = await api('headline-feature/suggest', 'POST', {
        budget, useCase: data.useCase, priority: data.priority,
      });
      build.useCase = data.useCase;
      const names = { gaming: 'Gaming', productivity: 'Work & productivity', office: 'Everyday / office' };
      const priority = data.priority === 'value' ? 'Best value' : 'Highest performance';
      const rows = Object.entries(build.parts).filter(([, product]) => product)
        .map(([category, product]) => {
          const spec = [product.specs.socket, product.specs.ramType, product.specs.form,
            product.specs.wattage && `${product.specs.wattage}W PSU`,
            product.specs.watts && `${product.specs.watts}W`,
            product.specs.score && `Score ${product.specs.score}`].filter(Boolean).join(' · ');
          return `<article class="suggested-part"><span class="product-category">${esc(category.toUpperCase())}</span><strong>${esc(product.name)}</strong><small>${esc(spec)}</small><b>${tk(product.price)}</b></article>`;
        }).join('');
      result.innerHTML = `<article class="suggestion-card"><div class="suggestion-card-heading"><div><span class="auth-eyebrow">${esc(names[data.useCase])} · ${esc(priority)}</span><h3>Your recommended build</h3></div><span class="builder-compatible-pill">✓ Spec checked</span></div>
        <div class="suggestion-metrics"><div><span>Build total</span><strong>${tk(build.total)}</strong></div><div><span>Budget remaining</span><strong>${tk(Math.max(0, budget - build.total))}</strong></div><div><span>Performance score</span><strong>${Math.round(build.score)}<small> / 100</small></strong></div>${data.priority === 'value' ? `<div><span>Value score</span><strong>${build.valueRatio.toFixed(2)}<small> / ৳1k</small></strong></div>` : ''}</div>
        <div class="suggested-parts-grid">${rows}</div>
        <p class="suggestion-note">Every part is checked for socket, memory, graphics, case fit, and power headroom. ${data.priority === 'value' ? 'Value mode balances the performance score against the total price.' : 'Performance mode maximizes the use-case score within your budget.'}</p>
        ${button('addBuild', 0, 'Add complete build to cart')}
        ${user ? `<form data-form="save-build" data-source="suggested" class="saved-build-form">
          <label>Build name<input name="name" maxlength="80" required></label>
          <label>Use case<select name="useCase"><option value="">Not specified</option><option value="gaming" ${build.useCase === 'gaming' ? 'selected' : ''}>Gaming</option><option value="productivity" ${build.useCase === 'productivity' ? 'selected' : ''}>Productivity</option><option value="office" ${build.useCase === 'office' ? 'selected' : ''}>Office</option></select></label>
          <button>Save recommendation</button>
        </form>` : '<p><a href="/login.html">Sign in</a> to save this recommendation.</p>'}
        </article>`;
    }
    if (kind === 'save-build') {
      const productIds = form.dataset.source === 'custom'
        ? builderCategories.map(([category]) => Number($('#custom-build').elements.namedItem(category).value)).filter(Boolean)
        : Object.values(build?.parts || {}).filter(Boolean).map(product => product.id);
      if (!productIds.length) throw new Error('Choose at least one component to save');
      const saved = await api('builds', 'POST', {
        name: data.name,
        useCase: data.useCase || null,
        productIds,
      });
      say(`Saved "${saved.name}".`);
      form.reset();
      try { $('#saved-build-list').innerHTML = savedBuildRows(await api('builds')); }
      catch (error) { say(`Build saved, but the list could not be refreshed: ${error.message}`); }
      return;
    }
    if (kind === 'chat-send') {
      const body = String(data.body || '').trim();
      if (!body) throw new Error('Write a message before sending');
      await api(`chat/conversations/${chatConversationId}/messages`, 'POST', { body });
      form.reset();
      await refreshChat();
    }
    if (kind === 'review') {
      await api(`products/${form.dataset.productId}/reviews`, 'POST', { rating: Number(data.rating), body: data.body || '' });
      say('Thanks for sharing your feedback.');
      await render();
      return;
    }
    if (kind === 'checkout') {
      if (!user) { location.href = '/login.html?next=orders'; return; }
      if (!data.name || !data.phone || !data.street) throw new Error('Enter your name, phone and address');
      localStorage.key ||= Date.now() + '-' + Math.random().toString(36).slice(2);
      const payment = await api('checkout/create-payment-intent', 'POST', {
        address: `${data.name}, ${data.phone}, ${data.street} (${data.method})`,
      }, { 'Idempotency-Key': localStorage.key });
      sessionStorage.setItem('stripePublishableKey', payment.publishable_key);
      showStripePayment(payment);
      return;
    }
    if (kind === 'stripe-payment') {
      const { error, paymentIntent } = await stripeClient.confirmPayment({
        elements: stripeElements,
        confirmParams: { return_url: `${location.origin}/#orders` },
        redirect: 'if_required',
      });
      if (error) {
        localStorage.removeItem('key');
        sessionStorage.removeItem('stripePublishableKey');
        stripeClient = null;
        stripeElements = null;
        say(`${error.message} Start checkout again to retry.`);
        location.hash = 'cart';
        await render();
        return;
      }
      if (!['succeeded', 'processing'].includes(paymentIntent?.status)) {
        throw new Error('Payment has not completed. Please try again.');
      }
      cart = [];
      localStorage.removeItem('cart');
      delete localStorage.key;
      nav();
      sessionStorage.removeItem('stripePublishableKey');
      stripeClient = null;
      stripeElements = null;
      say('Payment received. Your order is being processed.');
      location.hash = 'orders';
      await render();
      return;
    }
    if (kind === 'account') {
      const updated = await api('account', 'PATCH', data);
      user = { ...user, name: updated.name, email: updated.email };
      nav();
      say('Your account details have been saved.');
      await render();
      return;
    }
    if (kind === 'password') {
      if (data.newPassword !== data.confirmPassword) throw new Error('New password and confirmation do not match');
      await api('account/password', 'PATCH', data);
      form.reset();
      say('Your password has been changed.');
    }
  } catch (err) {
    if (kind === 'build') $('#result').innerHTML = `<div class="builder-error" role="alert">${esc(err.message)}</div>`;
    else say(err.message);
  }
  finally { btn.disabled = false; }
});
addEventListener('hashchange', () => { say(''); render(); });
(async () => {
  user = await api('auth/me').catch(() => null);
  if (user) {
    try {
      setServerCart(await api('cart'));
      await mergeGuestCart();
    } catch (error) {
      cart = [];
      say(error.message);
    }
  } else {
    cart = load();
  }
  await completeStripeRedirect();
  nav();
  render();
})();

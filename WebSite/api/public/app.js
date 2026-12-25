const $ = s => document.querySelector(s);
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const tk = n => '৳' + Number(n).toLocaleString('en-BD');
const load = () => { try { return JSON.parse(localStorage.cart) || []; } catch { return []; } };
let cart = load(), user = null, shown = [], build = null, filter = {}, page = 1, chatConversationId = null, chatTimer;
let builderProducts = [], manualBuild = null, builderMode = 'custom', manualCheckSequence = 0;

async function api(path, method = 'GET', body, headers = {}) {
  const res = await fetch('/api/' + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({ error: res.status === 429 ? 'Too many attempts. Try again later.' : 'Request failed' }));
  if (!json.success) throw new Error(json.error);
  return json.data;
}
const say = t => { $('#msg').textContent = t; };
const save = () => { localStorage.cart = JSON.stringify(cart); delete localStorage.key; nav(); };
function nav() {
  const count = cart.reduce((s, i) => s + i.qty, 0);
  $('#nav').innerHTML = `<a href="#shop">Shop</a>${user?.role === 'admin' ? '<a href="/admin.html#chat">Chat</a>' : '<a href="#chat">Chat</a>'}<a href="#builder">PC Builder</a><a href="#cart">Cart (${count})</a>` +
    (user ? `<a href="#orders">Orders</a>${user.role === 'admin' ? '<a href="/admin.html">Admin</a>' : ''}<a class="nav-account" href="#account" aria-label="Account profile" title="Account"><span class="nav-profile-avatar" aria-hidden="true">${esc((user.name || 'A').slice(0, 1).toUpperCase())}</span><span class="nav-account-name">${esc(user.name || 'Account')}</span></a><a class="nav-settings" href="#settings" aria-label="Settings" title="Settings">⚙</a><a href="#logout">Log out</a>` : '<a href="/login.html">Log in</a>');
}
function add(p) {
  const item = cart.find(i => i.id === p.id);
  const max = Math.min(p.stock ?? 20, 20);
  if (item) item.qty = Math.min(item.qty + 1, max); else cart.push({ id: p.id, name: p.name, price: p.price, max, qty: 1 });
  save(); say(`Added ${p.name} to cart`);
}
const field = (name, label, type = 'text', value = '') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}"></label>`;
const select = (name, label, options) => `<label>${label}<select name="${name}">${options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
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
const orderCard = (o, actions, reviewable = false) => `<div class="card"><h3>Order ${o.id}: ${o.status}</h3><p>${new Date(o.created_at).toLocaleString()}<br>${esc(o.shipping_address)}</p>
  ${o.items.map(i => `<div class="line"><span>${esc(i.name)} × ${i.quantity}</span><span>${tk(i.price * i.quantity)}</span></div>${reviewable ? `<form data-form="review" data-product-id="${i.product_id}" class="review-form"><label>Rate ${esc(i.name)}<select name="rating" required><option value="">Choose a rating</option><option value="5">5 — Excellent</option><option value="4">4 — Good</option><option value="3">3 — Okay</option><option value="2">2 — Poor</option><option value="1">1 — Very poor</option></select></label><label>Comment (optional)<textarea name="body" maxlength="1000" rows="2" placeholder="Share your experience"></textarea></label><button>Send feedback</button></form>` : ''}`).join('')}<h3>${tk(o.total)}</h3>${actions}</div>`;
const button = (act, id, text, extra = '') => `<button data-act="${act}" data-id="${id}" ${extra}>${text}</button>`;

const views = {
  async shop() {
    shown = await api('products?' + new URLSearchParams({ ...filter, page }));
    return `<section class="shop-hero"><div><h1>Build something powerful.</h1><p>Shop compatible parts, or <a href="#builder">let the PC Builder pick a set for your budget</a>.</p></div></section>
    <form data-form="filter" class="filter-panel">${field('q', 'Search', 'search', filter.q)}${select('category', 'Category', [['', 'All'], ...cats])}
    ${field('minPrice', 'Min price', 'number', filter.minPrice)}${field('maxPrice', 'Max price', 'number', filter.maxPrice)}
    ${select('minRating', 'Rating', [['', 'Any'], ['4', '4 and up']])}${select('sort', 'Sort', [['', 'Newest'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['rating', 'Top rated']])}<button>Search</button></form>
    <div class="grid">${shown.map(p => `<article class="card product-card"><div class="product-art">${esc(p.category.toUpperCase().slice(0, 3))}</div><div class="product-info"><small class="product-category">${esc(p.category.toUpperCase())}</small><h3>${esc(p.name)}</h3><div class="product-meta"><div><span class="product-price">${tk(p.price)}</span><span class="${p.stock ? 'stock' : ''}">${p.stock ? p.stock + ' in stock' : 'Out of stock'}</span><span class="product-rating">${esc(p.rating)}</span></div>${button('add', p.id, 'Add to cart', p.stock ? '' : 'disabled')}</div></div></article>`).join('') || '<p>No parts match. Clear a filter and search again.</p>'}</div>
    <div class="pagination">${button('page', -1, 'Previous', page > 1 ? '' : 'disabled')} ${button('page', 1, 'Next', shown.length < 12 ? 'disabled' : '')}</div>`;
  },
  async builder() {
    builderProducts = await api('builder/products');
    const options = category => builderProducts.filter(product => product.category === category)
      .map(product => `<option value="${product.id}">${esc(product.name)} — ${tk(product.price)}</option>`).join('');
    return `<section class="builder-hero"><span class="auth-eyebrow">PC BUILDER</span><h1>Plan your next build.</h1><p>Choose every component yourself or get a spec-checked recommendation for your budget.</p></section>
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
    if (!cart.length) return '<h1>Your cart is empty</h1><p><a href="#shop">Browse parts</a></p>';
    return `<h1>Cart</h1><div class="card">${cart.map(i => `<div class="line"><span>${esc(i.name)}<br>${tk(i.price)}</span><span>${button('less', i.id, '−', 'aria-label="Remove one"')} ${i.qty} ${button('more', i.id, '+', 'aria-label="Add one"')}</span></div>`).join('')}
    <h3>Estimated total ${tk(cart.reduce((s, i) => s + i.price * i.qty, 0))}</h3><p>The final total uses current store prices.</p></div>
    <form data-form="checkout" class="row">${field('name', 'Full name')}${field('phone', 'Phone', 'tel')}${field('street', 'Delivery address')}${select('method', 'Delivery', [['Home delivery', 'Home delivery'], ['Store pickup', 'Store pickup']])}<button>Place order</button></form>`;
  },
  async orders() {
    const list = await api('orders');
    return '<h1>Your orders</h1>' + (list.map(o => orderCard(o, o.status === 'pending' ? `${button('pay', o.id, 'Pay (test mode)')} ${button('cancel', o.id, 'Cancel order')}` : '', o.status === 'delivered')).join('') || '<p>No orders yet.</p>');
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
      <div class="account-actions"><a class="button-link" href="#settings">Edit account details</a><a class="button-link" href="#password">Change password</a></div>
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
  async logout() { await api('auth/logout', 'POST'); user = null; nav(); location.hash = 'shop'; return ''; },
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
    if (view === 'builder') { setBuilderMode(builderMode); updateManualBuild(); }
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
  const sequence = ++manualCheckSequence;
  suggestions.hidden = true;
  $('#manual-suggestions-results').innerHTML = '';
  if (!chosen.length) {
    status.className = 'compatibility-state';
    status.textContent = 'Select components to check compatibility.';
    manualBuild = null;
    addButton.disabled = true;
    return;
  }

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
    manualBuild = null;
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
    if (act === 'add') { add(shown.find(p => p.id === id)); b.disabled = false; return; }
    if (act === 'addBuild') { Object.values(build.parts).filter(Boolean).forEach(add); location.hash = 'cart'; return; }
    if (act === 'addManualBuild') {
      if (!manualBuild?.compatible) throw new Error('Complete and fix your build before adding it to the cart');
      Object.values(manualBuild.parts).filter(Boolean).forEach(add);
      location.hash = 'cart';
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
      const i = cart.find(x => x.id === id); i.qty = Math.min(i.qty + (act === 'more' ? 1 : -1), i.max);
      cart = cart.filter(x => x.qty > 0); save();
    }
    if (act === 'pay' || act === 'cancel') await api(`orders/${id}/${act}`, 'POST');
    if (act === 'status') await api(`admin/orders/${id}`, 'PATCH', { status: b.dataset.status });
    await render();
  } catch (err) { say(err.message); b.disabled = false; }
});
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
        ${button('addBuild', 0, 'Add complete build to cart')}</article>`;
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
      await api('checkout', 'POST', { items: cart.map(i => ({ productId: i.id, quantity: i.qty })), address: `${data.name}, ${data.phone}, ${data.street} (${data.method})` }, { 'Idempotency-Key': localStorage.key });
      cart = []; save(); location.hash = 'orders';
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
(async () => { user = await api('auth/me').catch(() => null); nav(); render(); })();

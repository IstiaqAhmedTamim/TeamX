const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const money = value => '৳' + Number(value).toLocaleString('en-BD');
const productId = Number(new URLSearchParams(location.search).get('id'));

async function api(path, method = 'GET', body) {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => ({ error: 'The server returned an invalid response' }));
  if (!result.success) throw new Error(result.error || 'Request failed');
  return result.data;
}

function imageSrc(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value, location.origin);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.origin === location.origin ? `${url.pathname}${url.search}${url.hash}` : url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
}

function formatSpec(value) {
  if (Array.isArray(value)) return value.join(', ');
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

async function addToCart(product) {
  try {
    const user = await api('auth/me').catch(() => null);
    if (user) {
      const current = await api('cart');
      const existing = current.items.find(item => item.id === product.id);
      const quantity = (existing?.quantity || 0) + 1;
      if (quantity > Math.min(product.stock, 20)) throw new Error(`Only ${product.stock} in stock`);
      await api('cart/items', 'POST', { productId: product.id, quantity });
    } else {
      let items = [];
      try {
        const saved = JSON.parse(localStorage.cart);
        if (Array.isArray(saved)) items = saved;
      } catch {}
      const max = Math.min(product.stock, 20);
      const item = items.find(row => row.id === product.id);
      if ((item?.qty || 0) + 1 > max) throw new Error(`Only ${max} in stock`);
      if (item) {
        item.name = product.name;
        item.price = product.price;
        item.stock = product.stock;
        item.active = true;
        item.max = max;
        item.qty += 1;
      } else {
        items.push({ id: product.id, name: product.name, price: product.price, stock: product.stock, active: true, max, qty: 1 });
      }
      localStorage.cart = JSON.stringify(items);
    }
    delete localStorage.key;
    location.href = '/#cart';
  } catch (error) {
    $('#product-message').textContent = error.message;
  }
}

async function renderProduct(message = '') {
  const root = $('#product-page');
  const notice = $('#product-message');
  notice.textContent = message;
  if (!Number.isInteger(productId) || productId < 1) {
    root.innerHTML = '<section class="card"><h1>Product not found</h1><p>Choose a product from the <a href="/#shop">store</a>.</p></section>';
    return;
  }

  try {
    const product = await api(`products/${productId}`);
    const [user, eligibility] = await Promise.all([
      api('auth/me').catch(() => null),
      api(`products/${productId}/review-eligibility`).catch(() => null),
    ]);
    const canReview = user?.role === 'customer' && eligibility?.eligible;
    const image = imageSrc(product.image_url);
    const specs = Object.entries(product.specs || {}).map(([key, value]) =>
      `<div><dt>${escapeHtml(key.replace(/([A-Z])/g, ' $1').replace(/^./, char => char.toUpperCase()))}</dt><dd>${escapeHtml(formatSpec(value))}</dd></div>`,
    ).join('');
    const reviews = product.reviews.map(review => `<article class="product-review">
      <div><strong>${escapeHtml(review.customer)}</strong><span>★ ${Number(review.rating)}/5</span></div>
      <p>${escapeHtml(review.body || 'No written comment.')}</p>
    </article>`).join('');
    document.title = `${product.name} | VoltForge`;
    root.innerHTML = `<nav class="product-breadcrumb"><a href="/#shop">Shop</a><span>›</span><span>${escapeHtml(product.category)}</span></nav>
      <section class="product-detail card">
        <div class="product-detail-media">
          ${image ? `<img id="product-image" src="${escapeHtml(image)}" alt="${escapeHtml(product.name)}">` : ''}
          <div class="product-detail-placeholder"${image ? ' hidden' : ''}>${escapeHtml(product.category.toUpperCase())}</div>
        </div>
        <div class="product-detail-info">
          <span class="product-category">${escapeHtml(product.category.toUpperCase())}</span>
          <h1>${escapeHtml(product.name)}</h1>
          <p class="product-detail-rating">★ ${Number(product.rating || 0).toFixed(1)} <span>(${product.reviews.length} reviews)</span></p>
          <strong class="product-detail-price">${money(product.price)}</strong>
          <p class="product-detail-stock">${product.stock ? `${product.stock} in stock` : 'Currently out of stock'}</p>
          <p class="product-detail-description">${escapeHtml(product.description || 'No description available.')}</p>
          <button type="button" id="add-product" ${product.stock ? '' : 'disabled'}>Add to cart</button>
        </div>
      </section>
      <section class="product-specifications card"><h2>Specifications</h2>
        ${specs ? `<dl>${specs}</dl>` : '<p>No specifications listed.</p>'}
      </section>
      <section class="product-reviews card"><h2>Customer reviews</h2>
        ${canReview ? `<form id="product-review-form" class="review-form">
          <label>Your rating<select name="rating" required><option value="">Choose a rating</option><option value="5">5 — Excellent</option><option value="4">4 — Good</option><option value="3">3 — Okay</option><option value="2">2 — Poor</option><option value="1">1 — Very poor</option></select></label>
          <label>Comment (optional)<textarea name="body" maxlength="1000" rows="3" placeholder="Share your experience"></textarea></label>
          <button>Submit review</button>
        </form>` : user?.role === 'customer'
          ? '<p>Reviews are available after a paid purchase of this product.</p>'
          : '<p><a href="/login.html">Sign in</a> with a customer account after purchasing to leave a review.</p>'}
        <div class="product-review-list">${reviews || '<p>No reviews yet.</p>'}</div>
      </section>`;

    $('#add-product').addEventListener('click', () => addToCart(product));
    $('#product-image')?.addEventListener('error', event => {
      event.target.hidden = true;
      $('.product-detail-placeholder').hidden = false;
    }, { once: true });
    $('#product-review-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector('button');
      button.disabled = true;
      try {
        const data = Object.fromEntries(new FormData(form));
        await api(`products/${productId}/reviews`, 'POST', { rating: Number(data.rating), body: data.body || '' });
        await renderProduct('Your review has been submitted.');
      } catch (error) {
        notice.textContent = error.message;
        button.disabled = false;
      }
    });
  } catch (error) {
    root.innerHTML = `<section class="card"><h1>Product unavailable</h1><p>${escapeHtml(error.message)}</p><a href="/#shop">Return to the store</a></section>`;
  }
}

renderProduct();

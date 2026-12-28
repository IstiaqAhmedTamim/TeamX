const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const money = value => '৳' + Number(value).toLocaleString('en-BD');
const categories = ['cpu', 'motherboard', 'ram', 'gpu', 'storage', 'psu', 'case', 'monitor', 'mouse', 'keyboard'];
const labels = { dashboard: 'Dashboard', products: 'Products', delivery: 'Delivery & orders', feedback: 'Feedback', chat: 'Customer chat' };
let adminUser, selectedConversation = null, chatPoll, unreadPoll;

function imageSrc(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value, location.origin);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.origin === location.origin ? `${url.pathname}${url.search}${url.hash}` : url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
}

async function api(path, method = 'GET', body) {
  const isFormData = body instanceof FormData;
  const response = await fetch(`/api/${path}`, {
    method,
    headers: isFormData ? {} : { 'Content-Type': 'application/json' },
    body: isFormData ? body : body && JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({ error: 'The server returned an invalid response' }));
  if (!result.success) throw Object.assign(new Error(result.error || 'Request failed'), { status: response.status });
  return result.data;
}

function notify(message, isError = false) {
  const element = $('#admin-message');
  element.textContent = message;
  element.classList.toggle('is-error', isError);
}

function stat(label, value, note, accent = '') {
  return `<article class="stat-card ${accent}"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`;
}

function orderRows(orders, showAction = false) {
  const nextStatus = { paid: 'processing', processing: 'shipped', shipped: 'delivered' };
  if (!orders.length) return '<div class="admin-empty"><strong>No orders to show</strong><span>New orders will appear here.</span></div>';
  return `<div class="table-wrap"><table><thead><tr><th>Order</th><th>Customer & delivery</th><th>Items</th><th>Total</th><th>Status</th>${showAction ? '<th></th>' : ''}</tr></thead><tbody>${orders.map(order => {
    const action = nextStatus[order.status];
    return `<tr><td><strong>#${order.id}</strong><small>${new Date(order.created_at).toLocaleDateString()}</small></td>
      <td>${escapeHtml(order.shipping_address)}</td>
      <td>${order.items.map(item => `${escapeHtml(item.name)} × ${item.quantity}`).join('<br>')}</td>
      <td><strong>${money(order.total)}</strong></td><td><span class="status-pill status-${escapeHtml(order.status)}">${escapeHtml(order.status)}</span></td>
      ${showAction ? `<td>${action ? `<button class="button-secondary" data-order-status="${action}" data-id="${order.id}">Mark ${action}</button>` : ''}</td>` : ''}</tr>`;
  }).join('')}</tbody></table></div>`;
}

async function dashboard() {
  const summary = await api('admin/summary');
  const pipeline = [
    ['Pending payment', summary.pending_orders, 'pipeline-pending'],
    ['Paid', summary.paid_orders, 'pipeline-paid'],
    ['Processing', summary.processing_orders, 'pipeline-processing'],
    ['Shipped', summary.shipped_orders, 'pipeline-shipped'],
    ['Delivered', summary.delivered_orders, 'pipeline-delivered'],
  ];
  const maxPipeline = Math.max(1, ...pipeline.map(([, count]) => Number(count)));
  $('#admin-content').innerHTML = `<section class="admin-page-heading"><div><span class="admin-eyebrow">OVERVIEW</span><h1>Good day, ${escapeHtml(adminUser.name || 'Admin')}.</h1><p>Here’s what’s happening with your store.</p></div><a class="button-link" href="/#shop">Open storefront</a></section>
    <div class="stat-grid">${stat('Total products', summary.total_products, `${summary.active_products} active listings`, 'stat-blue')}${stat('Open orders', summary.open_orders, `${summary.total_orders} all-time orders`, 'stat-amber')}${stat('Delivered', summary.delivered_orders, 'Orders completed', 'stat-green')}${stat('Sales revenue', money(summary.revenue), 'Paid and fulfilled orders', 'stat-purple')}</div>
    <section class="admin-card sales-summary"><div class="section-heading"><div><h2>Sales</h2><p>Totals use recorded paid dates; legacy payment dates may be unavailable.</p></div></div>
      <div class="stat-grid stat-grid-compact">
        ${stat('Today', money(summary.today_sales), `${Number(summary.today_orders).toLocaleString()} paid orders`, 'stat-green')}
        ${stat('This week', money(summary.week_sales), `${Number(summary.week_orders).toLocaleString()} paid orders`, 'stat-blue')}
        ${stat('This month', money(summary.month_sales), `${Number(summary.month_orders).toLocaleString()} paid orders`, 'stat-purple')}
      </div>
    </section>
    <div class="dashboard-grid"><section class="admin-card"><div class="section-heading"><div><h2>Recent orders</h2><p>Latest activity from your customers</p></div><a href="#delivery">View all</a></div>${orderRows(summary.recentOrders)}</section>
    <section class="admin-card quick-actions"><h2>Store health</h2><p>Keep an eye on inventory and customer support.</p>
      <div class="health-row"><span>Low-stock products</span><strong class="${Number(summary.low_stock) ? 'text-warning' : 'text-success'}">${summary.low_stock}</strong></div>
      <div class="health-row"><span>Customer feedback</span><strong>${summary.review_count}</strong></div>
      <div class="health-row"><span>Unread customer messages</span><strong class="${Number(summary.unread_messages) ? 'text-warning' : 'text-success'}">${summary.unread_messages}</strong></div>
      <a class="quick-link" href="#products">Manage products <span>→</span></a><a class="quick-link" href="#chat">Open customer chat <span>→</span></a></section></div>
    <section class="admin-card order-pipeline"><div class="section-heading"><div><h2>Order pipeline</h2><p>Live count of orders at each fulfillment stage</p></div><a href="#delivery">Manage deliveries</a></div>
      <div class="pipeline-grid">${pipeline.map(([label, count, tone]) => `<div class="pipeline-step ${tone}"><div><span>${label}</span><strong>${count}</strong></div><div class="pipeline-track"><i style="width:${Math.round(Number(count) / maxPipeline * 100)}%"></i></div></div>`).join('')}</div></section>`;
}

async function productsPage() {
  const products = await api('admin/products');
  $('#admin-content').innerHTML = `<section class="admin-page-heading"><div><span class="admin-eyebrow">CATALOG</span><h1>Product management</h1><p>Update prices, stock levels, and storefront availability.</p></div></section>
    <section class="admin-card"><div class="section-heading"><div><h2>All products</h2><p>${products.length} products in your catalog</p></div></div>
      <div class="admin-product-list">${products.map(product => {
    const image = imageSrc(product.image_url);
    const stock = Number(product.stock);
    return `<article class="admin-product-card">
      <div class="admin-product-overview">
        <div class="admin-product-image">${image ? `<img src="${escapeHtml(image)}" alt="">` : '<span>No image</span>'}</div>
        <div class="admin-product-meta"><span class="admin-eyebrow">${escapeHtml(product.category)}</span>
          <h3>${escapeHtml(product.name)}</h3><small>Product #${product.id} · <strong class="${stock < 5 ? 'text-warning' : ''}">${stock.toLocaleString()} in stock</strong></small>
        <form data-form="upload-image" data-id="${product.id}" class="product-image-upload">
          <label>Product image<input name="image" type="file" accept="image/png,image/jpeg,image/webp" required></label>
          <button class="button-secondary">Upload image</button>
        </form>
        </div>
      </div>
      <form data-form="edit" data-id="${product.id}" class="admin-product-edit">
        <label>Price (BDT)<input name="price" type="number" min="1" value="${product.price}" required></label>
        <label>Stock adjustment<input name="addStock" type="number" min="${-Math.min(stock, 100000)}" max="100000" step="1" value="0" required>
          <small>Use a negative number to remove stock.</small></label>
        <label class="availability-toggle"><input name="active" type="checkbox" ${product.active ? 'checked' : ''}> Available for sale</label>
        <label class="wide-field">Description<textarea name="description" maxlength="1000" rows="3">${escapeHtml(product.description)}</textarea></label>
        <button class="button-secondary">Save product</button>
      </form>
    </article>`;
  }).join('')}</div></section>
    <section class="admin-card create-product"><div class="section-heading"><div><h2>Add a product</h2><p>Required specs depend on the selected component type.</p></div></div>
      <form data-form="create" class="admin-form-grid">
        <label>Product name<input name="name" required></label>
        <label>Category<select name="category">${categories.map(category => `<option value="${category}">${category.toUpperCase()}</option>`).join('')}</select></label>
        <label>Price (BDT)<input name="price" type="number" min="1" required></label>
        <label>Starting stock<input name="stock" type="number" min="0" value="0" required></label>
        <label class="wide-field">Description<textarea name="description" maxlength="1000" rows="3"></textarea></label>
        <label class="wide-field">Compatibility specs (JSON)<textarea name="specs" rows="3" placeholder='{"socket":"AM5","watts":65,"score":70}' required></textarea></label>
        <button>Add product</button>
      </form>
    </section>`;
}

async function deliveryPage() {
  const orders = await api('admin/orders');
  const active = orders.filter(order => !['delivered', 'cancelled'].includes(order.status));
  $('#admin-content').innerHTML = `<section class="admin-page-heading"><div><span class="admin-eyebrow">FULFILLMENT</span><h1>Delivery & orders</h1><p>Review delivery details and move orders through each step.</p></div></section>
    <div class="stat-grid stat-grid-compact">${stat('Needs attention', orders.filter(order => order.status === 'pending' || order.status === 'paid').length, 'Pending or paid')}${stat('In progress', orders.filter(order => ['processing', 'shipped'].includes(order.status)).length, 'Processing or shipped')}${stat('Ready to ship', orders.filter(order => order.status === 'processing').length, 'Awaiting dispatch')}</div>
    <section class="admin-card"><div class="section-heading"><div><h2>Active deliveries</h2><p>${active.length} open orders</p></div></div>${orderRows(active, true)}</section>
    <section class="admin-card"><div class="section-heading"><div><h2>Completed & cancelled</h2><p>Order history</p></div></div>${orderRows(orders.filter(order => ['delivered', 'cancelled'].includes(order.status)))}</section>`;
}

async function feedbackPage() {
  const reviews = await api('admin/reviews');
  const average = reviews.length ? (reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length).toFixed(1) : '—';
  $('#admin-content').innerHTML = `<section class="admin-page-heading"><div><span class="admin-eyebrow">CUSTOMER VOICE</span><h1>Feedback</h1><p>Product ratings and comments shared by your customers.</p></div></section>
    <div class="stat-grid stat-grid-compact">${stat('Reviews', reviews.length, 'Latest customer feedback')}${stat('Average rating', reviews.length ? `★ ${average}` : '—', 'Across submitted reviews', 'stat-amber')}</div>
    <section class="admin-card"><div class="section-heading"><div><h2>Recent feedback</h2><p>Latest 200 product reviews</p></div></div>
      ${reviews.length ? `<div class="feedback-list">${reviews.map(review => `<article class="feedback-item"><div class="feedback-top"><div><strong>${escapeHtml(review.customer)}</strong><span>${escapeHtml(review.email)} · ${escapeHtml(review.product)}</span></div><b class="feedback-rating">★ ${review.rating}/5</b></div><p>${escapeHtml(review.body || 'No written comment provided.')}</p></article>`).join('')}</div>` : '<div class="admin-empty"><strong>No feedback yet</strong><span>Customer product reviews will appear here when submitted.</span></div>'}</section>`;
}

function renderMessages(messages) {
  return messages.map(message => `<article class="admin-chat-bubble ${message.sender_id === adminUser.id ? 'is-mine' : ''}"><p>${escapeHtml(message.body)}</p><time>${new Date(message.created_at).toLocaleString()}</time></article>`).join('') || '<div class="admin-empty"><strong>No messages yet</strong><span>Send a reply to start the conversation.</span></div>';
}

async function chatPage() {
  let conversations = await api('admin/conversations');
  if (!conversations.some(conversation => conversation.id === selectedConversation)) selectedConversation = conversations[0]?.id || null;
  let active = conversations.find(conversation => conversation.id === selectedConversation);
  const messages = active ? await api(`chat/conversations/${active.id}/messages`) : [];
  if (active) {
    conversations = await api('admin/conversations');
    active = conversations.find(conversation => conversation.id === selectedConversation);
  }
  const totalUnread = conversations.reduce((total, item) => total + Number(item.unread_count), 0);
  $('#chat-unread').textContent = totalUnread || '';
  $('#admin-content').innerHTML = `<section class="admin-chat-layout"><div class="admin-chat-list"><div class="chat-list-heading">CONVERSATIONS <span>${conversations.length}</span></div>
      ${conversations.length ? conversations.map(conversation => `<button class="conversation-item ${conversation.id === selectedConversation ? 'is-selected' : ''}" data-conversation="${conversation.id}"><span class="conversation-avatar">${escapeHtml(conversation.customer.slice(0, 1).toUpperCase())}</span><span class="conversation-summary"><strong>${escapeHtml(conversation.customer)}</strong><small>${escapeHtml(conversation.last_message || 'No messages yet')}</small></span>${Number(conversation.unread_count) ? `<b class="unread-badge">${conversation.unread_count}</b>` : ''}</button>`).join('') : '<div class="chat-list-empty">No customer conversations yet.</div>'}
      </div><div class="admin-chat-thread">${active ? `<div class="thread-heading"><span class="conversation-avatar">${escapeHtml(active.customer.slice(0, 1).toUpperCase())}</span><div><strong>${escapeHtml(active.customer)}</strong><small>${escapeHtml(active.email)}</small></div></div><div id="admin-chat-messages" class="admin-chat-messages">${renderMessages(messages)}</div><form data-form="admin-chat" class="admin-chat-compose"><label class="visually-hidden" for="admin-chat-input">Reply to customer</label><textarea id="admin-chat-input" name="body" maxlength="2000" rows="2" placeholder="Write a reply…" required></textarea><button>Send reply</button></form>` : '<div class="chat-thread-empty"><span>◌</span><h2>Your support inbox</h2><p>Choose a conversation to reply, or wait for a customer to get in touch.</p></div>'}</div></section>`;
}

async function renderSection(section = location.hash.slice(1) || 'dashboard') {
  clearInterval(chatPoll);
  const key = labels[section] ? section : 'dashboard';
  $('#admin-content').classList.toggle('chat-mode', key === 'chat');
  $('#admin-section-title').textContent = labels[key];
  document.querySelectorAll('.admin-nav a').forEach(link => link.classList.toggle('is-active', link.dataset.section === key));
  try {
    if (key === 'dashboard') await dashboard();
    if (key === 'products') await productsPage();
    if (key === 'delivery') await deliveryPage();
    if (key === 'feedback') await feedbackPage();
    if (key === 'chat') {
      await chatPage();
      chatPoll = setInterval(refreshAdminChat, 5000);
    }
  } catch (error) {
    notify(error.message, true);
    $('#admin-content').innerHTML = '<div class="admin-error">We could not load this section. Please try again.</div>';
  }
}

async function refreshAdminChat() {
  if (location.hash !== '#chat') return;
  try {
    const conversations = await api('admin/conversations');
    const totalUnread = conversations.reduce((total, item) => total + Number(item.unread_count), 0);
    $('#chat-unread').textContent = totalUnread || '';
    const box = $('#admin-chat-messages');
    if (!selectedConversation || !box) return;
    const messages = await api(`chat/conversations/${selectedConversation}/messages`);
    const updated = await api('admin/conversations');
    $('#chat-unread').textContent = updated.reduce((total, item) => total + Number(item.unread_count), 0) || '';
    document.querySelector(`[data-conversation="${selectedConversation}"] .unread-badge`)?.remove();
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 50;
    box.innerHTML = renderMessages(messages);
    if (atBottom) box.scrollTop = box.scrollHeight;
  } catch (error) { notify(error.message, true); }
}

async function refreshUnreadCount() {
  try {
    const conversations = await api('admin/conversations');
    $('#chat-unread').textContent = conversations.reduce((total, item) => total + Number(item.unread_count), 0) || '';
  } catch (error) { notify(error.message, true); }
}

document.addEventListener('click', async event => {
  const conversation = event.target.closest('[data-conversation]');
  if (conversation) {
    selectedConversation = Number(conversation.dataset.conversation);
    await renderSection('chat');
    return;
  }
  const statusButton = event.target.closest('[data-order-status]');
  if (statusButton) {
    statusButton.disabled = true;
    try {
      const result = await api(`admin/orders/${statusButton.dataset.id}`, 'PATCH', { status: statusButton.dataset.orderStatus });
      if (result.emailStatus === 'sent') notify('Order status updated and customer notified.');
      else if (result.emailStatus === 'not_configured') notify('Order status updated; email is not configured.', true);
      else notify('Order status updated, but email delivery failed. Check server logs.', true);
      await renderSection('delivery');
    } catch (error) {
      notify(error.message, true);
      statusButton.disabled = false;
    }
  }
});

document.addEventListener('submit', async event => {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"], button:not([type])');
  if (button) button.disabled = true;
  const data = Object.fromEntries(new FormData(form));
  try {
    if (form.dataset.form === 'admin-chat') {
      const body = String(data.body || '').trim();
      if (!body) throw new Error('Write a reply before sending');
      await api(`chat/conversations/${selectedConversation}/messages`, 'POST', { body });
      form.reset();
      await refreshAdminChat();
    } else if (form.dataset.form === 'edit') {
      await api(`admin/products/${form.dataset.id}`, 'PATCH', {
        price: Number(data.price),
        addStock: Number(data.addStock || 0),
        active: data.active === 'on',
        description: data.description,
      });
      notify('Product details and inventory updated.');
      await renderSection('products');
    } else if (form.dataset.form === 'upload-image') {
      await api(`admin/products/${form.dataset.id}/image`, 'POST', new FormData(form));
      notify('Product image uploaded.');
      await renderSection('products');
    } else if (form.dataset.form === 'create') {
      let specs;
      try { specs = JSON.parse(data.specs); } catch { throw new Error('Compatibility specs must be valid JSON'); }
      await api('admin/products', 'POST', {
        ...data, specs, price: Number(data.price), stock: Number(data.stock),
      });
      notify('Product added.');
      await renderSection('products');
    }
  } catch (error) {
    notify(error.message, true);
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
});

$('#admin-logout').addEventListener('click', async () => {
  try {
    await api('auth/logout', 'POST');
    location.href = '/#shop';
  } catch (error) { notify(error.message, true); }
});

addEventListener('hashchange', () => {
  notify('');
  renderSection();
});

(async () => {
  try {
    adminUser = await api('auth/me');
    if (adminUser.role !== 'admin') { location.href = '/#shop'; return; }
    $('#admin-user-name').textContent = adminUser.name || 'Administrator';
    await refreshUnreadCount();
    unreadPoll = setInterval(refreshUnreadCount, 10000);
    await renderSection();
  } catch (error) {
    if (error.status === 401) location.href = '/login.html?next=admin';
    else {
      notify(error.message, true);
      $('#admin-content').innerHTML = '<div class="admin-error">The admin workspace could not be initialized.</div>';
    }
  }
})();

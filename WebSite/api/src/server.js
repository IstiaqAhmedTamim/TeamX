const express = require('express'), cors = require('cors'), helmet = require('helmet');
const jwt = require('jsonwebtoken'), bcrypt = require('bcryptjs'), cookies = require('cookie-parser');
const rateLimit = require('express-rate-limit'), { Pool } = require('pg');
const fs = require('node:fs'), path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const nodemailer = require('nodemailer');
const { suggest, problems, WEIGHTS } = require('./builder');
const { DATABASE_URL, JWT_SECRET, CORS_ORIGIN, NODE_ENV, PORT = 4000 } = process.env;
const SMTP_HOST = process.env.SMTP_HOST, SMTP_USER = process.env.SMTP_USER, SMTP_PASS = process.env.SMTP_PASS;
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const APP_BASE_URL = new URL(process.env.APP_BASE_URL || `http://localhost:${PORT}`);
if (!JWT_SECRET) throw new Error('JWT_SECRET is required');
if (SMTP_HOST && (!Number.isInteger(SMTP_PORT) || SMTP_PORT < 1 || SMTP_PORT > 65535)) throw new Error('SMTP_PORT must be a valid port');
if (!['http:', 'https:'].includes(APP_BASE_URL.protocol)) throw new Error('APP_BASE_URL must use HTTP or HTTPS');
const passwordResetMailer = SMTP_HOST && SMTP_FROM && (!SMTP_USER || SMTP_PASS)
  ? nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: process.env.SMTP_SECURE === 'true',
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
  })
  : null;
const db = new Pool({ connectionString: DATABASE_URL });
const app = express();
app.use(helmet(), cors({ origin: CORS_ORIGIN, credentials: true }), express.json({ limit: '20kb' }), cookies());

const fail = (status, message) => Object.assign(new Error(message), { status });
const h = fn => (req, res, next) => fn(req, res).then(data => res.json({ success: true, data })).catch(next);
const auth = (req, res, next) => {
  try { req.user = jwt.verify(req.cookies.token, JWT_SECRET); next(); }
  catch { next(fail(401, 'Login required')); }
};
const int = (v, d) => { const n = Number(v ?? d); if (!Number.isInteger(n) || n < 0 || n > 1e9) throw fail(400, 'Invalid number'); return n; };
const isValidBirthdate = value => {
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00.000Z`) : null;
  return date !== null && !Number.isNaN(date.getTime())
    && date.toISOString().slice(0, 10) === value
    && value <= new Date().toISOString().slice(0, 10);
};
const login = (res, u) => {
  res.cookie('token', jwt.sign({ id: u.id, role: u.role }, JWT_SECRET, { expiresIn: '1h' }),
    { httpOnly: true, sameSite: 'strict', secure: NODE_ENV === 'production', maxAge: 3600000 });
  return { id: u.id, role: u.role };
};
const verifyAccountPassword = async (tx, userId, password) => {
  const { rows: [account] } = await tx.query('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE', [userId]);
  if (!account) throw fail(404, 'Account not found');
  if (!password || !await bcrypt.compare(password, account.password_hash)) throw fail(401, 'Current password is incorrect');
  return account;
};

app.get('/health', h(async () => { await db.query('SELECT 1'); return { status: 'ok' }; }));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60000, max: 30 }));
app.post('/api/auth/register', h(async (req, res) => {
  const { email, password, firstName, lastName, phone, address, birthdate } = req.body;
  const first = typeof firstName === 'string' ? firstName.trim() : '';
  const last = typeof lastName === 'string' ? lastName.trim() : '';
  const contact = typeof phone === 'string' ? phone.trim() : '';
  const street = typeof address === 'string' ? address.trim() : '';
  if (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email)
    || typeof password !== 'string' || password.length < 8
    || !first || first.length > 80 || !last || last.length > 80
    || contact.length < 7 || contact.length > 32
    || street.length < 5 || street.length > 500 || !isValidBirthdate(birthdate)) {
    throw fail(400, 'Enter your first and last name, valid email, phone, address, birthdate and an 8+ character password');
  }
  const name = `${first} ${last}`;
  const { rows } = await db.query(
    `WITH u AS (INSERT INTO users(email,password_hash) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id,role),
     p AS (INSERT INTO profiles(user_id,name,first_name,last_name,phone,addresses,birthdate)
       SELECT id,$3,$4,$5,$6,jsonb_build_array($7::text),$8::date FROM u) SELECT * FROM u`,
    [email.toLowerCase(), await bcrypt.hash(password, 12), name, first, last, contact, street, birthdate]);
  if (!rows[0]) throw fail(409, 'Email already registered');
  return login(res, rows[0]);
}));
app.post('/api/auth/login', h(async (req, res) => {
  const identity = String(req.body.email || '').trim().toLowerCase();
  const { rows: [u] } = await db.query(
    'SELECT * FROM users WHERE email=$1 OR username=$1 ORDER BY (email=$1) DESC LIMIT 1',
    [identity],
  );
  if (!u || !await bcrypt.compare(String(req.body.password), u.password_hash)) throw fail(401, 'Wrong email or password');
  return login(res, u);
}));
app.post('/api/auth/logout', h(async (req, res) => { res.clearCookie('token'); return null; }));
const passwordResetLimit = rateLimit({ windowMs: 15 * 60000, max: 5 });
app.post('/api/auth/forgot-password', passwordResetLimit, h(async req => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Enter a valid email address');
  if (!passwordResetMailer) throw fail(503, 'Password reset email is not configured');

  await db.query('DELETE FROM password_resets WHERE expires_at <= now()');
  const { rows: [account] } = await db.query('SELECT id FROM users WHERE email=$1', [email]);
  if (account) {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await db.query('DELETE FROM password_resets WHERE user_id=$1', [account.id]);
    await db.query('INSERT INTO password_resets(user_id,token_hash,expires_at) VALUES($1,$2,$3)',
      [account.id, tokenHash, new Date(Date.now() + 30 * 60 * 1000)]);
    const resetUrl = new URL('/reset-password.html', APP_BASE_URL);
    resetUrl.hash = new URLSearchParams({ token }).toString();
    try {
      await passwordResetMailer.sendMail({
        from: SMTP_FROM,
        to: email,
        subject: 'Reset your TeamX password',
        text: `Use this link within 30 minutes to reset your TeamX password: ${resetUrl.href}`,
        html: `<p>Use this link within 30 minutes to reset your TeamX password:</p><p><a href="${resetUrl.href}">Reset password</a></p>`,
      });
    } catch (error) {
      await db.query('DELETE FROM password_resets WHERE token_hash=$1', [tokenHash]);
      console.error(JSON.stringify({ path: req.path, error: error.message }));
      throw fail(503, 'We could not send a reset email. Please try again later.');
    }
  }
  return { message: 'If an account exists for this email, a password reset link will be sent.' };
}));
app.post('/api/auth/reset-password', passwordResetLimit, h(async req => {
  const token = typeof req.body.token === 'string' ? req.body.token : '';
  const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
  if (!token || newPassword.length < 8) throw fail(400, 'Use a valid reset link and a password of at least 8 characters');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [reset] } = await tx.query(
      'SELECT user_id FROM password_resets WHERE token_hash=$1 AND expires_at>now() FOR UPDATE',
      [tokenHash],
    );
    if (!reset) throw fail(400, 'This reset link is invalid or has expired');
    await tx.query('UPDATE users SET password_hash=$2 WHERE id=$1', [reset.user_id, await bcrypt.hash(newPassword, 12)]);
    await tx.query('DELETE FROM password_resets WHERE user_id=$1', [reset.user_id]);
    await tx.query('COMMIT');
    return { reset: true };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally { tx.release(); }
}));

app.get('/api/products', h(async req => {
  const { q, category, minPrice, maxPrice, minRating, sort, page } = req.query;
  const where = ['p.active'], args = [];
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
  if (q) add("p.search @@ plainto_tsquery('english',?)", q);
  if (category) add('c.slug=?', category);
  if (minPrice) add('p.price>=?', int(minPrice));
  if (maxPrice) add('p.price<=?', int(maxPrice));
  if (minRating) add('p.rating>=?', int(minRating));
  const order = { price_asc: 'p.price', price_desc: 'p.price DESC', rating: 'p.rating DESC' }[sort] || 'p.created_at DESC';
  args.push((Math.max(int(page, 1), 1) - 1) * 12);
  return (await db.query(`SELECT p.id,p.name,p.price,p.stock,p.rating,c.slug category FROM products p JOIN categories c ON c.id=p.category_id
    WHERE ${where.join(' AND ')} ORDER BY ${order},p.id LIMIT 12 OFFSET $${args.length}`, args)).rows;
}));

const parts = async () => (await db.query('SELECT p.id,p.name,p.price,p.specs,c.slug category FROM products p JOIN categories c ON c.id=p.category_id WHERE p.active AND p.stock>0')).rows;
app.get('/api/builder/products', h(async () => await parts()));
const selectedBuilderParts = async productIds => {
  if (!Array.isArray(productIds) || productIds.length > 10) throw fail(400, 'productIds must be an array of up to 10 products');
  const ids = productIds.map(v => int(v));
  if (new Set(ids).size !== ids.length) throw fail(400, 'Select only one product per component type');
  const catalog = await parts();
  const chosen = catalog.filter(p => ids.includes(p.id));
  if (chosen.length !== ids.length) throw fail(400, 'One or more selected products are unavailable');
  if (new Set(chosen.map(p => p.category)).size !== chosen.length) throw fail(400, 'Select only one product per component type');
  return { catalog, selected: Object.fromEntries(chosen.map(p => [p.category, p])) };
};
app.post('/api/headline-feature/suggest', h(async req => {
  const { budget, useCase, priority = 'performance' } = req.body;
  if (!Object.hasOwn(WEIGHTS, useCase)) throw fail(400, 'useCase must be gaming, productivity or office');
  if (!['performance', 'value'].includes(priority)) throw fail(400, 'priority must be performance or value');
  const build = suggest(await parts(), int(budget), useCase, priority);
  if (!build) throw fail(422, 'No compatible build within this budget');
  return build;
}));
app.post('/api/headline-feature/check', h(async req => {
  const { selected } = await selectedBuilderParts(req.body.productIds);
  const chosen = Object.values(selected);
  const issues = problems(selected);
  return {
    compatible: issues.length === 0,
    problems: issues,
    total: chosen.reduce((sum, product) => sum + product.price, 0),
  };
}));
app.post('/api/builder/suggestions', h(async req => {
  const { catalog, selected } = await selectedBuilderParts(req.body.productIds);
  const currentIssues = problems(selected);
  const replacements = [...new Set(catalog.map(product => product.category))].flatMap(category => {
    const current = selected[category];
    const candidates = catalog.filter(product => product.category === category && product.id !== current?.id)
      .map(product => {
        const issues = problems({ ...selected, [category]: product });
        return { product, issues };
      })
      .filter(({ issues }) => issues.length < currentIssues.length)
      .sort((a, b) => a.issues.length - b.issues.length
        || Math.abs(a.product.price - (current?.price || 0)) - Math.abs(b.product.price - (current?.price || 0))
        || a.product.name.localeCompare(b.product.name))
      .slice(0, 3);
    return candidates.length ? [{
      category,
      action: current ? 'replace' : 'add',
      products: candidates.map(({ product, issues }) => ({ ...product, remainingIssues: issues })),
    }] : [];
  });
  return { replacements };
}));

// Checkout: one transaction, safe to retry, no overselling
app.post('/api/checkout', auth, h(async req => {
  const key = req.get('Idempotency-Key'), { items, address } = req.body;
  if (!key || !address || !Array.isArray(items) || !items.length || items.length > 50) throw fail(400, 'Idempotency-Key, address and items required');
  const qty = new Map();
  for (const i of items) {
    const n = int(i?.quantity); if (n < 1 || n > 20) throw fail(400, 'Quantity must be 1 to 20');
    const id = int(i.productId); qty.set(id, (qty.get(id) || 0) + n);
  }
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [order] } = await tx.query('INSERT INTO orders(user_id,idempotency_key,shipping_address) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id', [req.user.id, key, String(address)]);
    if (!order) {
      const old = await tx.query('SELECT id,total,status FROM orders WHERE user_id=$1 AND idempotency_key=$2', [req.user.id, key]);
      await tx.query('COMMIT'); return old.rows[0];
    }
    let total = 0;
    for (const [id, n] of [...qty].sort((a, b) => a[0] - b[0])) {
      const { rows: [p] } = await tx.query('UPDATE products SET stock=stock-$2 WHERE id=$1 AND active AND stock>=$2 RETURNING price', [id, n]);
      if (!p) throw fail(409, `Product ${id} is out of stock`);
      total += p.price * n;
      await tx.query('INSERT INTO order_items VALUES($1,$2,$3,$4)', [order.id, id, n, p.price]);
    }
    await tx.query('UPDATE orders SET total=$2 WHERE id=$1', [order.id, total]);
    await tx.query('COMMIT');
    return { id: order.id, total, status: 'pending' };
  } catch (e) { await tx.query('ROLLBACK'); throw e; }
  finally { tx.release(); }
}));

app.use(express.static(require('node:path').join(__dirname, '../public')));
app.get('/api/auth/me', auth, h(async req => {
  const { rows: [profile] } = await db.query(`SELECT u.email,p.name FROM users u
    JOIN profiles p ON p.user_id=u.id WHERE u.id=$1`, [req.user.id]);
  return { id: req.user.id, role: req.user.role, name: profile?.name, email: profile?.email };
}));
app.get('/api/account', auth, h(async req => {
  const { rows: [profile] } = await db.query(`SELECT u.email,p.name,p.first_name,p.last_name,p.phone,
    p.addresses->>0 address,to_char(p.birthdate,'YYYY-MM-DD') birthdate
    FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.id=$1`, [req.user.id]);
  if (!profile) throw fail(404, 'Account profile not found');
  const [firstName, ...lastNameParts] = String(profile.name || '').split(' ');
  return {
    email: profile.email,
    firstName: profile.first_name || firstName || '',
    lastName: profile.last_name || lastNameParts.join(' '),
    phone: profile.phone || '',
    address: profile.address || '',
    birthdate: profile.birthdate || '',
  };
}));
app.patch('/api/account', auth, h(async req => {
  const firstName = typeof req.body.firstName === 'string' ? req.body.firstName.trim() : '';
  const lastName = typeof req.body.lastName === 'string' ? req.body.lastName.trim() : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
  const address = typeof req.body.address === 'string' ? req.body.address.trim() : '';
  const birthdate = typeof req.body.birthdate === 'string' ? req.body.birthdate : '';
  const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword : '';
  if (!firstName || firstName.length > 80 || !lastName || lastName.length > 80
    || !/^\S+@\S+\.\S+$/.test(email) || (phone && (phone.length < 7 || phone.length > 32))
    || (address && (address.length < 5 || address.length > 500))
    || (birthdate && !isValidBirthdate(birthdate))) {
    throw fail(400, 'Enter a first and last name, valid email, and valid contact details');
  }
  if (!currentPassword) throw fail(400, 'Enter your current password to save profile changes');

  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    await verifyAccountPassword(tx, req.user.id, currentPassword);
    try {
      const { rowCount } = await tx.query(
        'UPDATE users SET email=$2 WHERE id=$1',
        [req.user.id, email],
      );
      if (!rowCount) throw fail(404, 'Account not found');
    } catch (error) {
      if (error.code === '23505') throw fail(409, 'That email address is already in use');
      throw error;
    }
    const { rows: [profile] } = await tx.query(`UPDATE profiles SET name=$2,first_name=$3,last_name=$4,
      phone=NULLIF($5,''),addresses=CASE WHEN $6='' THEN '[]'::jsonb ELSE jsonb_build_array($6::text) END,
      birthdate=NULLIF($7,'')::date
      WHERE user_id=$1 RETURNING name`, [req.user.id, `${firstName} ${lastName}`, firstName, lastName, phone, address, birthdate]);
    if (!profile) throw fail(404, 'Account profile not found');
    await tx.query('COMMIT');
    return { id: req.user.id, role: req.user.role, name: profile.name, email };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally { tx.release(); }
}));
app.patch('/api/account/password', auth, h(async req => {
  const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
  if (!currentPassword || newPassword.length < 8) throw fail(400, 'Enter your current password and a new password of at least 8 characters');

  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const account = await verifyAccountPassword(tx, req.user.id, currentPassword);
    if (await bcrypt.compare(newPassword, account.password_hash)) throw fail(400, 'Choose a different password');
    await tx.query('UPDATE users SET password_hash=$2 WHERE id=$1', [req.user.id, await bcrypt.hash(newPassword, 12)]);
    await tx.query('DELETE FROM password_resets WHERE user_id=$1', [req.user.id]);
    await tx.query('COMMIT');
    return { updated: true };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally { tx.release(); }
}));
const admin = [auth, (req, res, next) => next(req.user.role === 'admin' ? undefined : fail(403, 'Admins only'))];
const orderSql = where => `SELECT o.id,o.status,o.total,o.shipping_address,o.created_at,
  json_agg(json_build_object('product_id',p.id,'name',p.name,'quantity',i.quantity,'price',i.unit_price)) items
  FROM orders o JOIN order_items i ON i.order_id=o.id JOIN products p ON p.id=i.product_id ${where} GROUP BY o.id ORDER BY o.id DESC LIMIT 100`;
app.get('/api/orders', auth, h(async req => (await db.query(orderSql('WHERE o.user_id=$1'), [req.user.id])).rows));
app.post('/api/products/:id/reviews', auth, h(async req => {
  if (req.user.role !== 'customer') throw fail(403, 'Customer account required');
  const productId = int(req.params.id), rating = Number(req.body.rating);
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!Number.isInteger(rating) || rating < 1 || rating > 5 || body.length > 1000) throw fail(400, 'Choose a 1–5 rating and keep comments under 1000 characters');
  const purchased = await db.query(`SELECT 1 FROM order_items i JOIN orders o ON o.id=i.order_id
    WHERE o.user_id=$1 AND i.product_id=$2 AND o.status='delivered' LIMIT 1`, [req.user.id, productId]);
  if (!purchased.rowCount) throw fail(403, 'Feedback is available after your order is delivered');
  const { rows: [review] } = await db.query(`WITH saved AS (
    INSERT INTO product_reviews(product_id,user_id,rating,body) VALUES($1,$2,$3,$4)
    ON CONFLICT(product_id,user_id) DO UPDATE SET rating=EXCLUDED.rating,body=EXCLUDED.body
    RETURNING product_id)
    UPDATE products SET rating=(SELECT avg(rating) FROM product_reviews WHERE product_id=$1)
    WHERE id=$1 RETURNING id`, [productId, req.user.id, rating, body || null]);
  return review;
}));
// Mock payment: no card data is collected
app.post('/api/orders/:id/pay', auth, h(async req => {
  const { rows } = await db.query(`WITH o AS (UPDATE orders SET status='paid' WHERE id=$1 AND user_id=$2 AND status='pending' RETURNING id,total)
    INSERT INTO payments(order_id,provider_ref,amount,status) SELECT id,'mock-'||id,total,'succeeded' FROM o RETURNING order_id`, [int(req.params.id), req.user.id]);
  if (!rows[0]) throw fail(409, 'This order cannot be paid');
  return rows[0];
}));
app.post('/api/orders/:id/cancel', auth, h(async req => {
  const { rows } = await db.query(`WITH o AS (UPDATE orders SET status='cancelled' WHERE id=$1 AND user_id=$2 AND status='pending' RETURNING id),
    s AS (UPDATE products p SET stock=p.stock+i.quantity FROM order_items i,o WHERE i.order_id=o.id AND i.product_id=p.id) SELECT id FROM o`, [int(req.params.id), req.user.id]);
  if (!rows[0]) throw fail(409, 'Only unpaid orders can be cancelled');
  return rows[0];
}));
app.get('/api/admin/summary', admin, h(async () => {
  const [{ rows: [summary] }, { rows: recentOrders }] = await Promise.all([
    db.query(`SELECT
      (SELECT count(*) FROM products) total_products,
      (SELECT count(*) FROM products WHERE active) active_products,
      (SELECT count(*) FROM products WHERE active AND stock<5) low_stock,
      (SELECT count(*) FROM orders) total_orders,
      (SELECT count(*) FROM orders WHERE status IN ('pending','paid','processing','shipped')) open_orders,
      (SELECT count(*) FROM orders WHERE status='pending') pending_orders,
      (SELECT count(*) FROM orders WHERE status='paid') paid_orders,
      (SELECT count(*) FROM orders WHERE status='processing') processing_orders,
      (SELECT count(*) FROM orders WHERE status='shipped') shipped_orders,
      (SELECT count(*) FROM orders WHERE status='delivered') delivered_orders,
      (SELECT coalesce(sum(total),0) FROM orders WHERE status IN ('paid','processing','shipped','delivered')) revenue,
      (SELECT count(*) FROM product_reviews) review_count,
      (SELECT count(*) FROM messages m JOIN conversations c ON c.id=m.conversation_id
        WHERE m.sender_id=c.customer_id AND m.read_at IS NULL) unread_messages`),
    db.query(orderSql('')),
  ]);
  return { ...summary, recentOrders: recentOrders.slice(0, 5) };
}));
app.get('/api/chat/conversation', auth, h(async req => {
  if (req.user.role !== 'customer') throw fail(403, 'Customer account required');
  const { rows: [existing] } = await db.query(
    'SELECT id FROM conversations WHERE customer_id=$1 ORDER BY id DESC LIMIT 1',
    [req.user.id],
  );
  if (existing) return existing;
  const { rows: [created] } = await db.query(
    'INSERT INTO conversations(customer_id) VALUES($1) RETURNING id',
    [req.user.id],
  );
  return created;
}));
app.get('/api/admin/conversations', admin, h(async () => (await db.query(`SELECT c.id,c.customer_id,
  coalesce(p.name,u.email) customer,u.email,latest.body last_message,latest.created_at last_at,
  count(m.id) FILTER (WHERE m.sender_id=c.customer_id AND m.read_at IS NULL) unread_count
  FROM conversations c JOIN users u ON u.id=c.customer_id LEFT JOIN profiles p ON p.user_id=u.id
  LEFT JOIN messages m ON m.conversation_id=c.id
  LEFT JOIN LATERAL (SELECT body,created_at FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) latest ON true
  GROUP BY c.id,p.name,u.email,latest.body,latest.created_at ORDER BY latest.created_at DESC NULLS LAST,c.id DESC LIMIT 200`)).rows));
app.get('/api/chat/conversations/:id/messages', auth, h(async req => {
  const id = int(req.params.id);
  const { rows: [conversation] } = await db.query('SELECT customer_id FROM conversations WHERE id=$1', [id]);
  if (!conversation || (req.user.role !== 'admin' && conversation.customer_id !== req.user.id)) throw fail(404, 'Conversation not found');
  await db.query('UPDATE messages SET read_at=now() WHERE conversation_id=$1 AND sender_id<>$2 AND read_at IS NULL', [id, req.user.id]);
  return (await db.query('SELECT id,sender_id,body,created_at FROM messages WHERE conversation_id=$1 ORDER BY id', [id])).rows;
}));
app.post('/api/chat/conversations/:id/messages', auth, h(async req => {
  const id = int(req.params.id), body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (!body || body.length > 2000) throw fail(400, 'Message must be between 1 and 2000 characters');
  const { rows: [conversation] } = await db.query('SELECT customer_id FROM conversations WHERE id=$1', [id]);
  if (!conversation || (req.user.role !== 'admin' && conversation.customer_id !== req.user.id)) throw fail(404, 'Conversation not found');
  const { rows: [message] } = await db.query(
    'INSERT INTO messages(conversation_id,sender_id,body) VALUES($1,$2,$3) RETURNING id,sender_id,body,created_at',
    [id, req.user.id, body],
  );
  return message;
}));
app.get('/api/admin/orders', admin, h(async () => (await db.query(orderSql(''))).rows));
app.patch('/api/admin/orders/:id', admin, h(async req => {
  const from = { processing: 'paid', shipped: 'processing', delivered: 'shipped' }[req.body.status];
  const { rows } = await db.query('UPDATE orders SET status=$2 WHERE id=$1 AND status=$3 RETURNING id', [int(req.params.id), req.body.status, from || '']);
  if (!rows[0]) throw fail(409, 'That status change is not allowed');
  return rows[0];
}));
app.get('/api/admin/products', admin, h(async () => (await db.query('SELECT id,name,price,stock,active FROM products ORDER BY id')).rows));
app.get('/api/admin/reviews', admin, h(async () => (await db.query(`SELECT r.id,r.rating,r.body,p.name product,
  coalesce(pr.name,u.email) customer,u.email
  FROM product_reviews r JOIN products p ON p.id=r.product_id
  JOIN users u ON u.id=r.user_id LEFT JOIN profiles pr ON pr.user_id=u.id
  ORDER BY r.id DESC LIMIT 200`)).rows));
app.post('/api/admin/products', admin, h(async req => {
  const { name, category, price, stock, specs } = req.body;
  if (!name || int(price) < 1 || !specs || typeof specs !== 'object') throw fail(400, 'Name, price and specs are required');
  // the builder needs these fields, so reject parts that would break it
  const need = {
    cpu: ['socket', 'watts', 'score'], motherboard: ['socket', 'ramType', 'form'],
    ram: ['ramType', 'score'], gpu: ['watts', 'score'], storage: ['score'], psu: ['wattage'], case: ['forms'],
    monitor: ['size', 'resolution', 'refreshRate'], mouse: ['connection', 'dpi'], keyboard: ['connection', 'switchType'],
  }[category];
  if (!need || need.some(k => specs[k] === undefined) || (category === 'case' && !Array.isArray(specs.forms))) throw fail(400, `Specs need: ${need || 'a valid category'}`);
  const { rows } = await db.query('INSERT INTO products(category_id,name,price,stock,specs) SELECT id,$2,$3,$4,$5 FROM categories WHERE slug=$1 RETURNING id', [category, String(name), int(price), int(stock), specs]);
  return rows[0];
}));
app.patch('/api/admin/products/:id', admin, h(async req => {
  const { price, addStock = 0, active } = req.body, add = Number(addStock);
  if (!Number.isInteger(add) || Math.abs(add) > 100000 || int(price) < 1) throw fail(400, 'Invalid price or stock change');
  const { rows } = await db.query('UPDATE products SET price=$2,stock=stock+$3,active=$4 WHERE id=$1 AND stock+$3>=0 RETURNING id', [int(req.params.id), int(price), add, active === true]);
  if (!rows[0]) throw fail(409, 'Stock cannot go below zero');
  return rows[0];
}));

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status === 500) console.error(JSON.stringify({ path: req.path, error: err.message }));
  res.status(status).json({ success: false, error: status === 500 ? 'Server error' : err.message });
});
db.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS first_name TEXT NOT NULL DEFAULT ''")
  .then(() => db.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS last_name TEXT NOT NULL DEFAULT ''"))
  .then(() => db.query('ALTER TABLE profiles ADD COLUMN IF NOT EXISTS birthdate DATE'))
  .then(() => db.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT UNIQUE'))
  .then(() => bcrypt.hash('12345678', 12))
  .then(passwordHash => db.query(
    "UPDATE users SET username='admin',password_hash=$1 WHERE email='admin@voltforge.test' AND role='admin'",
    [passwordHash],
  ))
  .then(() => db.query(fs.readFileSync(path.resolve(__dirname, '../../db/03_catalog.sql'), 'utf8')))
  .then(() => db.query(fs.readFileSync(path.resolve(__dirname, '../../db/04_password_resets.sql'), 'utf8')))
  .then(() => app.listen(PORT, () => console.log(`API on ${PORT}`)))
  .catch(error => {
    console.error('Failed to prepare profile fields:', error);
    process.exitCode = 1;
  });

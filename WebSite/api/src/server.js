const express = require('express'), cors = require('cors'), helmet = require('helmet');
const jwt = require('jsonwebtoken'), bcrypt = require('bcryptjs'), cookies = require('cookie-parser');
const rateLimit = require('express-rate-limit'), { Pool } = require('pg');
const Stripe = require('stripe');
const multer = require('multer');
const fs = require('node:fs'), path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const nodemailer = require('nodemailer');
const { suggest, problems, WEIGHTS } = require('./builder');
const { startStockReleaseJob } = require('./jobs/releaseStock');
const { runMigrations, runSeeds } = require('./migrations');
const { orderStatusEmail } = require('./emails/orderStatus');
const { DATABASE_URL, JWT_SECRET, CORS_ORIGIN, NODE_ENV, PORT = 4000 } = process.env;
const SMTP_HOST = process.env.SMTP_HOST, SMTP_USER = process.env.SMTP_USER, SMTP_PASS = process.env.SMTP_PASS;
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
const STRIPE_PUBLISHABLE_KEY = process.env.STRIPE_PUBLISHABLE_KEY;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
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
const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null;
const db = new Pool({ connectionString: DATABASE_URL });
const app = express();
function parseTrustProxy(value) {
  const setting = value?.trim();
  if (!setting || /^(false|off|no)$/i.test(setting)) return false;
  if (/^(true|all|\*)$/i.test(setting)) {
    throw new Error('TRUST_PROXY must be a hop count or explicit proxy address/CIDR, not a wildcard');
  }
  if (/^\d+$/.test(setting)) {
    const hops = Number(setting);
    if (!Number.isSafeInteger(hops) || hops > 10) throw new Error('TRUST_PROXY hop count must be between 0 and 10');
    return hops;
  }
  const proxies = setting.split(',').map(proxy => proxy.trim());
  if (proxies.some(proxy => !proxy)) throw new Error('TRUST_PROXY contains an empty proxy entry');
  return proxies;
}
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
const uploadProductImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});
const cspDirectives = helmet.contentSecurityPolicy.getDefaultDirectives();
cspDirectives['script-src'].push('https://js.stripe.com');
cspDirectives['img-src'].push('https:');
cspDirectives['frame-src'] = ["'self'", 'https://js.stripe.com', 'https://hooks.stripe.com'];
cspDirectives['connect-src'] = ["'self'", 'https://api.stripe.com', 'https://r.stripe.com'];
cspDirectives['base-uri'] = ["'self'"];
cspDirectives['form-action'] = ["'self'"];
cspDirectives['object-src'] = ["'none'"];
cspDirectives['frame-ancestors'] = ["'self'"];
app.use(helmet({ contentSecurityPolicy: { directives: cspDirectives } }), cors({ origin: CORS_ORIGIN, credentials: true }));

const fail = (status, message) => Object.assign(new Error(message), { status });
const h = fn => (req, res, next) => fn(req, res).then(data => res.json({ success: true, data })).catch(next);
async function sendOrderStatusEmail(order) {
  if (!passwordResetMailer) {
    console.warn(JSON.stringify({
      event: 'order_status_email_not_configured',
      orderId: order.id,
      status: order.status,
    }));
    return 'not_configured';
  }
  const message = orderStatusEmail({
    orderId: order.id,
    customerName: order.customer_name,
    status: order.status,
    appBaseUrl: APP_BASE_URL,
  });
  try {
    await passwordResetMailer.sendMail({
      from: SMTP_FROM,
      to: order.email,
      ...message,
    });
    return 'sent';
  } catch (error) {
    console.error(JSON.stringify({
      event: 'order_status_email_failed',
      orderId: order.id,
      status: order.status,
      code: error.code || null,
    }));
    return 'failed';
  }
}
async function recordOrderStatus(tx, orderId, status, changedBy = null, note = null) {
  await tx.query(
    'INSERT INTO order_status_history(order_id,status,changed_by,note) VALUES($1,$2,$3,$4)',
    [orderId, status, changedBy, note],
  );
}
const logSuspiciousActivity = (req, reason, status = 0) => {
  console.warn(JSON.stringify({
    event: 'suspicious_activity',
    reason,
    status,
    method: req.method,
    path: req.path,
    ip: req.ip,
    userId: req.user?.id || null,
    at: new Date().toISOString(),
  }));
};
app.use((req, res, next) => {
  res.once('finish', () => {
    if ([400, 401, 403, 413, 429].includes(res.statusCode)) {
      const reason = res.statusCode === 429 ? 'rate_limit_exceeded'
        : res.statusCode === 400 || res.statusCode === 413 ? 'invalid_request' : 'request_denied';
      logSuspiciousActivity(req, reason, res.statusCode);
    }
  });
  next();
});
const auth = (req, res, next) => {
  try { req.user = jwt.verify(req.cookies.token, JWT_SECRET); next(); }
  catch { next(fail(401, 'Login required')); }
};
const optionalAuth = (req, res, next) => {
  try { req.user = jwt.verify(req.cookies?.token, JWT_SECRET); }
  catch { req.user = null; }
  next();
};
const int = (value, defaultValue) => {
  const raw = value ?? defaultValue;
  const valid = typeof raw === 'number' ? Number.isSafeInteger(raw)
    : typeof raw === 'string' && /^\d+$/.test(raw);
  const number = Number(raw);
  if (!valid || !Number.isSafeInteger(number) || number < 0 || number > 1e9) throw fail(400, 'Invalid number');
  return number;
};
const text = (value, label, min, max, { multiline = false } = {}) => {
  if (typeof value !== 'string') throw fail(400, `${label} must be text`);
  const normalized = value.normalize('NFKC').trim();
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  if (normalized.length < min || normalized.length > max || controls.test(normalized)) {
    throw fail(400, `${label} must be ${min} to ${max} characters without control characters`);
  }
  return normalized;
};
const validEmail = value => typeof value === 'string' && value.length <= 254
  && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const apiRateLimit = (windowMs, anonymousLimit, authenticatedLimit) => rateLimit({
  windowMs,
  limit: req => req.user ? authenticatedLimit : anonymousLimit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  handler: (req, res) => res.status(429).json({ success: false, error: 'Too many requests. Please try again later.' }),
});

async function consumeOrderFromCart(tx, userId, orderId) {
  const { rows: [cart] } = await tx.query('SELECT id FROM carts WHERE user_id=$1 FOR UPDATE', [userId]);
  if (!cart) return;
  await tx.query(
    `DELETE FROM cart_items ci USING order_items oi
     WHERE ci.cart_id=$1 AND oi.order_id=$2 AND ci.product_id=oi.product_id
       AND ci.quantity<=oi.quantity`,
    [cart.id, orderId],
  );
  await tx.query(
    `UPDATE cart_items ci SET quantity=ci.quantity-oi.quantity
     FROM order_items oi
     WHERE ci.cart_id=$1 AND oi.order_id=$2 AND ci.product_id=oi.product_id
       AND ci.quantity>oi.quantity`,
    [cart.id, orderId],
  );
}

async function handleStripeEvent(event) {
  const intent = event.data.object;
  const tx = await db.connect();
  let notification = null;
  try {
    await tx.query('BEGIN');
    const { rows: [payment] } = await tx.query(
      'SELECT id,order_id,status FROM payments WHERE provider_ref=$1 FOR UPDATE',
      [intent.id],
    );
    if (!payment) {
      await tx.query('COMMIT');
      return;
    }

    const { rows: [order] } = await tx.query(
      `SELECT o.user_id,o.status,u.email,
        coalesce(nullif(p.first_name,''),nullif(p.name,''),'Customer') customer_name
       FROM orders o JOIN users u ON u.id=o.user_id
       LEFT JOIN profiles p ON p.user_id=u.id
       WHERE o.id=$1 FOR UPDATE OF o`,
      [payment.order_id],
    );
    if (!order) throw new Error(`Stripe payment ${intent.id} has no order`);

    if (event.type === 'payment_intent.succeeded') {
      await tx.query("UPDATE payments SET status='succeeded' WHERE id=$1", [payment.id]);
      if (order.status === 'pending') {
        const { rows: [paid] } = await tx.query(
          "UPDATE orders SET status='paid' WHERE id=$1 AND status='pending' RETURNING id",
          [payment.order_id],
        );
        if (paid) {
          await recordOrderStatus(tx, paid.id, 'paid');
          await consumeOrderFromCart(tx, order.user_id, payment.order_id);
          notification = { id: paid.id, status: 'paid', email: order.email, customer_name: order.customer_name };
        }
      } else if (order.status === 'cancelled') {
        console.error(`Stripe payment ${intent.id} succeeded after order ${payment.order_id} was cancelled`);
      }
    } else if (event.type === 'payment_intent.payment_failed') {
      if (payment.status !== 'succeeded') {
        await tx.query("UPDATE payments SET status='failed' WHERE id=$1", [payment.id]);
      }
      if (order.status === 'pending') {
        const { rows: [cancelled] } = await tx.query(
          `UPDATE orders SET status='cancelled', cancellation_reason='Payment failed'
           WHERE id=$1 AND status='pending' RETURNING id`,
          [payment.order_id],
        );
        if (cancelled) {
          await recordOrderStatus(tx, cancelled.id, 'cancelled', null, 'Payment failed');
          await tx.query(
            `UPDATE products p SET stock=p.stock+i.quantity
             FROM order_items i WHERE i.order_id=$1 AND i.product_id=p.id`,
            [payment.order_id],
          );
        }
      }
    }
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
  if (notification) await sendOrderStatusEmail(notification);
}

app.post('/api/webhooks/stripe', apiRateLimit(60 * 1000, 300, 300), express.raw({ type: 'application/json' }), async (req, res, next) => {
  if (!stripe || !STRIPE_WEBHOOK_SECRET) {
    return res.status(503).json({ success: false, error: 'Stripe webhook is not configured' });
  }
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature'), STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).json({ success: false, error: 'Invalid Stripe webhook signature' });
  }
  try {
    if (['payment_intent.succeeded', 'payment_intent.payment_failed'].includes(event.type)) {
      await handleStripeEvent(event);
    }
    return res.json({ received: true });
  } catch (error) {
    return next(error);
  }
});
app.use(express.json({ limit: '20kb' }), cookies());
const isValidBirthdate = value => {
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00.000Z`) : null;
  return date !== null && !Number.isNaN(date.getTime())
    && date.toISOString().slice(0, 10) === value
    && value <= new Date().toISOString().slice(0, 10);
};
const login = (res, u) => {
  res.cookie('token', jwt.sign({ id: u.id, role: u.role }, JWT_SECRET, { expiresIn: '7d' }),
    { httpOnly: true, sameSite: 'strict', secure: NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 });
  return { id: u.id, role: u.role };
};
const verifyAccountPassword = async (tx, userId, password) => {
  const { rows: [account] } = await tx.query('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE', [userId]);
  if (!account) throw fail(404, 'Account not found');
  if (!password || !await bcrypt.compare(password, account.password_hash)) throw fail(401, 'Current password is incorrect');
  return account;
};

app.get('/health', h(async () => { await db.query('SELECT 1'); return { status: 'ok' }; }));
app.use('/api', optionalAuth, apiRateLimit(15 * 60000, 120, 600));
app.use('/api/products', apiRateLimit(15 * 60000, 120, 600));
app.use('/api/products/:id/reviews', apiRateLimit(15 * 60000, 5, 25));
app.use('/api/builder', apiRateLimit(15 * 60000, 30, 180));
app.use('/api/headline-feature', apiRateLimit(15 * 60000, 30, 180));
app.use('/api/builds', apiRateLimit(15 * 60000, 20, 120));
app.use('/api/cart', apiRateLimit(15 * 60000, 30, 240));
app.use('/api/checkout', apiRateLimit(15 * 60000, 5, 30));
app.use('/api/orders', apiRateLimit(15 * 60000, 20, 180));
app.use('/api/chat', apiRateLimit(15 * 60000, 10, 120));
app.use('/api/admin', apiRateLimit(15 * 60000, 20, 180));
app.use('/api/auth', apiRateLimit(15 * 60000, 30, 60));
app.post('/api/auth/register', h(async (req, res) => {
  const { email: rawEmail, password, firstName, lastName, phone, address, birthdate } = req.body || {};
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const first = typeof firstName === 'string' ? firstName.normalize('NFKC').trim() : '';
  const last = typeof lastName === 'string' ? lastName.normalize('NFKC').trim() : '';
  const contact = typeof phone === 'string' ? phone.trim() : '';
  const street = typeof address === 'string' ? address.normalize('NFKC').trim() : '';
  if (!validEmail(email)
    || typeof password !== 'string' || password.length < 8 || password.length > 128 || /[\u0000-\u001f\u007f]/.test(password)
    || !first || first.length > 80 || /[\u0000-\u001f\u007f]/.test(first)
    || !last || last.length > 80 || /[\u0000-\u001f\u007f]/.test(last)
    || contact.length < 7 || contact.length > 32 || !/^[+()0-9 .-]+$/.test(contact)
    || street.length < 5 || street.length > 500 || /[\u0000-\u001f\u007f]/.test(street)
    || !isValidBirthdate(birthdate)) {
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
  const identity = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!identity || identity.length > 254 || !password || password.length > 128 || /[\u0000-\u001f\u007f]/.test(password)) {
    throw fail(401, 'Wrong email or password');
  }
  const { rows: [u] } = await db.query(
    'SELECT * FROM users WHERE email=$1 OR username=$1 ORDER BY (email=$1) DESC LIMIT 1',
    [identity],
  );
  if (!u || !await bcrypt.compare(password, u.password_hash)) throw fail(401, 'Wrong email or password');
  return login(res, u);
}));
app.post('/api/auth/logout', h(async (req, res) => { res.clearCookie('token'); return null; }));
const passwordResetLimit = apiRateLimit(15 * 60000, 5, 5);
app.post('/api/auth/forgot-password', passwordResetLimit, h(async req => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!validEmail(email)) throw fail(400, 'Enter a valid email address');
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
      console.error(JSON.stringify({ event: 'password_reset_delivery_failed', path: req.path }));
    }
  }
  return { message: 'If an account exists for this email, a password reset link will be sent.' };
}));
app.post('/api/auth/reset-password', passwordResetLimit, h(async req => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) || newPassword.length < 8 || newPassword.length > 128
    || /[\u0000-\u001f\u007f]/.test(newPassword)) {
    throw fail(400, 'Use a valid reset link and a password of 8 to 128 characters');
  }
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

app.get('/api/products/:id', h(async req => {
  const productId = int(req.params.id);
  const { rows: [product] } = await db.query(
    `SELECT p.id,p.name,p.description,p.price,p.stock,p.rating,p.image_url,p.specs,c.slug category
     FROM products p JOIN categories c ON c.id=p.category_id
     WHERE p.id=$1 AND p.active`,
    [productId],
  );
  if (!product) throw fail(404, 'Product not found');
  const { rows: reviews } = await db.query(
    `SELECT r.id,r.rating,r.body,coalesce(nullif(pr.first_name,''),'Customer') customer
     FROM product_reviews r LEFT JOIN profiles pr ON pr.user_id=r.user_id
     WHERE r.product_id=$1 ORDER BY r.id DESC LIMIT 100`,
    [productId],
  );
  return { ...product, reviews };
}));

app.get('/api/products/:id/review-eligibility', auth, h(async req => {
  if (req.user.role !== 'customer') throw fail(403, 'Customer account required');
  const { rows } = await db.query(
    `SELECT 1 FROM order_items i JOIN orders o ON o.id=i.order_id
     WHERE o.user_id=$1 AND i.product_id=$2 AND o.status IN ('paid','processing','shipped','delivered')
     LIMIT 1`,
    [req.user.id, int(req.params.id)],
  );
  return { eligible: rows.length > 0 };
}));

app.get('/api/products', h(async req => {
  const { q: rawQuery, category, minPrice, maxPrice, minRating, sort, page: rawPage } = req.query;
  const q = rawQuery === undefined || rawQuery === '' ? '' : text(rawQuery, 'Search query', 1, 100);
  if (category !== undefined && (typeof category !== 'string' || !/^[a-z0-9-]{1,40}$/.test(category))) {
    throw fail(400, 'Invalid product category');
  }
  if (sort !== undefined && sort !== '' && !['price_asc', 'price_desc', 'rating'].includes(sort)) {
    throw fail(400, 'Invalid product sort order');
  }
  const page = int(rawPage, 1);
  if (page > 100000) throw fail(400, 'Page is out of range');
  const minimum = minPrice ? int(minPrice) : undefined;
  const maximum = maxPrice ? int(maxPrice) : undefined;
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    throw fail(400, 'Minimum price cannot exceed maximum price');
  }
  const where = ['p.active'], args = [];
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
  if (q) add("p.search @@ plainto_tsquery('english',?)", q);
  if (category) add('c.slug=?', category);
  if (minimum !== undefined) add('p.price>=?', minimum);
  if (maximum !== undefined) add('p.price<=?', maximum);
  if (minRating) {
    const rating = int(minRating);
    if (rating > 5) throw fail(400, 'Invalid minimum rating');
    add('p.rating>=?', rating);
  }
  const order = { price_asc: 'p.price', price_desc: 'p.price DESC', rating: 'p.rating DESC' }[sort] || 'p.created_at DESC';
  args.push((Math.max(page, 1) - 1) * 12);
  return (await db.query(`SELECT p.id,p.name,p.price,p.stock,p.rating,p.image_url,c.slug category FROM products p JOIN categories c ON c.id=p.category_id
    WHERE ${where.join(' AND ')} ORDER BY ${order},p.id LIMIT 12 OFFSET $${args.length}`, args)).rows;
}));

const parts = async () => (await db.query('SELECT p.id,p.name,p.price,p.specs,c.slug category FROM products p JOIN categories c ON c.id=p.category_id WHERE p.active AND p.stock>0')).rows;
app.get('/api/builder/products', h(async () => (await db.query(
  'SELECT p.id,p.name,p.price,p.stock,p.specs,c.slug category FROM products p JOIN categories c ON c.id=p.category_id WHERE p.active',
)).rows));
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
  const { budget, useCase, priority = 'performance' } = req.body || {};
  if (typeof useCase !== 'string' || !Object.hasOwn(WEIGHTS, useCase)) throw fail(400, 'useCase must be gaming, productivity or office');
  if (typeof priority !== 'string' || !['performance', 'value'].includes(priority)) throw fail(400, 'priority must be performance or value');
  const build = suggest(await parts(), int(budget), useCase, priority);
  if (!build) throw fail(422, 'No compatible build within this budget');
  return build;
}));
app.post('/api/headline-feature/check', h(async req => {
  const { selected } = await selectedBuilderParts(req.body?.productIds);
  const chosen = Object.values(selected);
  const issues = problems(selected);
  return {
    compatible: issues.length === 0,
    problems: issues,
    total: chosen.reduce((sum, product) => sum + product.price, 0),
  };
}));
app.post('/api/builder/suggestions', h(async req => {
  const { catalog, selected } = await selectedBuilderParts(req.body?.productIds);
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

async function getSavedBuild(userId, buildId, client = db) {
  const { rows: [build] } = await client.query(
    'SELECT id,name,use_case,total,created_at FROM pc_builds WHERE id=$1 AND user_id=$2',
    [buildId, userId],
  );
  if (!build) return null;
  const { rows: items } = await client.query(
    `SELECT p.id product_id,p.name,p.price,c.slug category,p.stock,p.active
     FROM pc_build_items bi JOIN products p ON p.id=bi.product_id
     JOIN categories c ON c.id=p.category_id
     WHERE bi.build_id=$1 ORDER BY c.slug,p.id`,
    [buildId],
  );
  return { ...build, items };
}

app.get('/api/builds', auth, h(async req => {
  const { rows: builds } = await db.query(
    'SELECT id,name,use_case,total,created_at FROM pc_builds WHERE user_id=$1 ORDER BY created_at DESC,id DESC',
    [req.user.id],
  );
  if (!builds.length) return [];
  const { rows: items } = await db.query(
    `SELECT bi.build_id,p.id product_id,p.name,p.price,c.slug category,p.stock,p.active
     FROM pc_build_items bi JOIN pc_builds b ON b.id=bi.build_id
     JOIN products p ON p.id=bi.product_id JOIN categories c ON c.id=p.category_id
     WHERE b.user_id=$1 ORDER BY bi.build_id,c.slug,p.id`,
    [req.user.id],
  );
  const byBuild = new Map(builds.map(build => [build.id, []]));
  for (const item of items) byBuild.get(item.build_id).push({
    product_id: item.product_id,
    name: item.name,
    price: item.price,
    category: item.category,
    stock: item.stock,
    active: item.active,
  });
  return builds.map(build => ({ ...build, items: byBuild.get(build.id) }));
}));

app.get('/api/builds/:id', auth, h(async req => {
  const build = await getSavedBuild(req.user.id, int(req.params.id));
  if (!build) throw fail(404, 'Saved build not found');
  return build;
}));

app.post('/api/builds', auth, h(async req => {
  const name = text(req.body?.name, 'Build name', 1, 80);
  const useCase = req.body?.useCase || null;
  const rawIds = req.body?.productIds;
  if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 10) {
    throw fail(400, 'Select between 1 and 10 products');
  }
  if (useCase !== null && (typeof useCase !== 'string' || !Object.hasOwn(WEIGHTS, useCase))) {
    throw fail(400, 'useCase must be gaming, productivity or office');
  }
  const productIds = rawIds.map(value => int(value));
  if (productIds.some(id => id < 1) || new Set(productIds).size !== productIds.length) {
    throw fail(400, 'Select distinct valid products');
  }
  const { rows: available } = await db.query(
    `SELECT p.id,p.name,p.price,c.slug category FROM products p
     JOIN categories c ON c.id=p.category_id
     WHERE p.id=ANY($1::int[]) AND p.active`,
    [productIds],
  );
  if (available.length !== productIds.length) throw fail(409, 'One or more selected products are unavailable');
  if (new Set(available.map(product => product.category)).size !== available.length) {
    throw fail(400, 'Select only one product per component type');
  }
  const byId = new Map(available.map(product => [product.id, product]));
  const items = productIds.map(id => byId.get(id));
  const total = items.reduce((sum, product) => sum + product.price, 0);
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [build] } = await tx.query(
      'INSERT INTO pc_builds(user_id,name,use_case,total) VALUES($1,$2,$3,$4) RETURNING id,name,use_case,total,created_at',
      [req.user.id, name, useCase, total],
    );
    for (const productId of productIds) {
      await tx.query('INSERT INTO pc_build_items(build_id,product_id) VALUES($1,$2)', [build.id, productId]);
    }
    await tx.query('COMMIT');
    return {
      ...build,
      items: items.map(product => ({ product_id: product.id, name: product.name, price: product.price, category: product.category })),
    };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}));

app.delete('/api/builds/:id', auth, h(async req => {
  const buildId = int(req.params.id);
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [build] } = await tx.query(
      'SELECT id FROM pc_builds WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [buildId, req.user.id],
    );
    if (!build) throw fail(404, 'Saved build not found');
    await tx.query('DELETE FROM pc_build_items WHERE build_id=$1', [buildId]);
    await tx.query('DELETE FROM pc_builds WHERE id=$1 AND user_id=$2', [buildId, req.user.id]);
    await tx.query('COMMIT');
    return { id: buildId };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}));

function checkoutInput(req) {
  const key = req.get('Idempotency-Key');
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
    throw fail(400, 'A valid Idempotency-Key is required');
  }
  return { key, address: text(req.body?.address, 'Shipping address', 5, 500) };
}

function cartData(rows) {
  const items = rows.map(row => ({
    id: row.id,
    name: row.name,
    price: row.price,
    image_url: row.image_url,
    stock: row.stock,
    active: row.active,
    quantity: row.quantity,
  }));
  return {
    items,
    itemCount: items.reduce((count, item) => count + item.quantity, 0),
    total: items.reduce((sum, item) => sum + item.price * item.quantity, 0),
  };
}

async function getCart(userId, client = db) {
  const { rows } = await client.query(
    `SELECT p.id,p.name,p.price,p.image_url,p.stock,p.active,ci.quantity
     FROM carts c JOIN cart_items ci ON ci.cart_id=c.id
     JOIN products p ON p.id=ci.product_id
     WHERE c.user_id=$1 ORDER BY p.id`,
    [userId],
  );
  return cartData(rows);
}

async function mutateCart(userId, operation) {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    await tx.query('INSERT INTO carts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING', [userId]);
    const { rows: [cart] } = await tx.query('SELECT id FROM carts WHERE user_id=$1 FOR UPDATE', [userId]);
    await operation(tx, cart.id);
    const result = await getCart(userId, tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

async function setCartItem(userId, productId, quantity, requireExisting = false) {
  if (productId < 1) throw fail(400, 'Invalid product ID');
  if (quantity < 1 || quantity > 20) throw fail(400, 'Quantity must be 1 to 20');
  return mutateCart(userId, async (tx, cartId) => {
    let existing;
    if (requireExisting) {
      const { rows } = await tx.query(
        'SELECT quantity FROM cart_items WHERE cart_id=$1 AND product_id=$2 FOR UPDATE',
        [cartId, productId],
      );
      existing = rows[0];
      if (!existing) throw fail(404, 'Product is not in your cart');
      if (quantity <= existing.quantity) {
        await tx.query(
          'UPDATE cart_items SET quantity=$3 WHERE cart_id=$1 AND product_id=$2',
          [cartId, productId, quantity],
        );
        return;
      }
    }
    const { rows: [product] } = await tx.query(
      'SELECT stock,active FROM products WHERE id=$1 FOR UPDATE',
      [productId],
    );
    if (!product?.active) throw fail(404, 'Product not found');
    if (product.stock < quantity) throw fail(409, `Only ${product.stock} in stock`);
    if (requireExisting) {
      await tx.query(
        'UPDATE cart_items SET quantity=$3 WHERE cart_id=$1 AND product_id=$2',
        [cartId, productId, quantity],
      );
    } else {
      await tx.query(
        `INSERT INTO cart_items(cart_id,product_id,quantity) VALUES($1,$2,$3)
         ON CONFLICT(cart_id,product_id) DO UPDATE SET quantity=EXCLUDED.quantity`,
        [cartId, productId, quantity],
      );
    }
  });
}

async function reserveCheckoutOrder(userId, { key, address }) {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const existing = await tx.query(
      'SELECT id,total,status FROM orders WHERE user_id=$1 AND idempotency_key=$2',
      [userId, key],
    );
    if (existing.rows[0]) {
      await tx.query('COMMIT');
      return existing.rows[0];
    }
    const { rows: [cart] } = await tx.query(
      'SELECT id FROM carts WHERE user_id=$1 FOR UPDATE',
      [userId],
    );
    if (!cart) throw fail(400, 'Your cart is empty');
    const retry = await tx.query(
      'SELECT id,total,status FROM orders WHERE user_id=$1 AND idempotency_key=$2',
      [userId, key],
    );
    if (retry.rows[0]) {
      await tx.query('COMMIT');
      return retry.rows[0];
    }
    const pending = await tx.query(
      "SELECT id FROM orders WHERE user_id=$1 AND status='pending' LIMIT 1 FOR UPDATE",
      [userId],
    );
    if (pending.rows[0]) throw fail(409, 'You already have an unpaid order');
    const { rows: items } = await tx.query(
      'SELECT product_id,quantity FROM cart_items WHERE cart_id=$1 ORDER BY product_id FOR UPDATE',
      [cart.id],
    );
    if (!items.length) throw fail(400, 'Your cart is empty');
    const { rows: [order] } = await tx.query(
      'INSERT INTO orders(user_id,idempotency_key,shipping_address) VALUES($1,$2,$3) RETURNING id',
      [userId, key, address],
    );
    await recordOrderStatus(tx, order.id, 'pending', userId);
    let total = 0;
    for (const { product_id: id, quantity: n } of items) {
      if (n < 1 || n > 20) throw fail(409, 'Cart quantities must be 1 to 20');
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
}

app.get('/api/cart', auth, h(async req => getCart(req.user.id)));
app.post('/api/cart/items', auth, h(async req => {
  const productId = int(req.body?.productId), quantity = int(req.body?.quantity);
  return setCartItem(req.user.id, productId, quantity);
}));
app.patch('/api/cart/items/:productId', auth, h(async req => {
  const productId = int(req.params.productId), quantity = int(req.body?.quantity);
  return setCartItem(req.user.id, productId, quantity, true);
}));
app.delete('/api/cart/items/:productId', auth, h(async req => {
  const productId = int(req.params.productId);
  if (productId < 1) throw fail(400, 'Invalid product ID');
  return mutateCart(req.user.id, async (tx, cartId) => {
    await tx.query('DELETE FROM cart_items WHERE cart_id=$1 AND product_id=$2', [cartId, productId]);
  });
}));
app.post('/api/cart/clear', auth, h(async req =>
  mutateCart(req.user.id, async (tx, cartId) => {
    await tx.query('DELETE FROM cart_items WHERE cart_id=$1', [cartId]);
  })));

// Checkout: one transaction, safe to retry, no overselling
app.post('/api/checkout', auth, h(async req => {
  const order = await reserveCheckoutOrder(req.user.id, checkoutInput(req));
  return { id: order.id, total: order.total, status: order.status };
}));

app.post('/api/checkout/create-payment-intent', auth, h(async req => {
  if (!stripe || !STRIPE_PUBLISHABLE_KEY || !STRIPE_WEBHOOK_SECRET) {
    throw fail(503, 'Stripe payments are not configured');
  }
  const order = await reserveCheckoutOrder(req.user.id, checkoutInput(req));
  if (order.status !== 'pending') throw fail(409, 'This order is no longer awaiting payment');

  const { rows: [payment] } = await db.query(
    `SELECT provider_ref FROM payments WHERE order_id=$1 AND provider_ref IS NOT NULL
     ORDER BY id DESC LIMIT 1`,
    [order.id],
  );
  let intent;
  if (payment) {
    intent = await stripe.paymentIntents.retrieve(payment.provider_ref);
    if (intent.status === 'canceled') throw fail(409, 'This payment can no longer be completed');
  } else {
    intent = await stripe.paymentIntents.create({
      amount: order.total * 100,
      currency: 'bdt',
      automatic_payment_methods: { enabled: true },
      metadata: { order_id: String(order.id), user_id: String(req.user.id) },
    }, { idempotencyKey: `voltforge-order-${order.id}` });
    await db.query(
      `INSERT INTO payments(order_id,provider_ref,amount,status)
       VALUES($1,$2,$3,'initiated') ON CONFLICT(provider_ref) DO NOTHING`,
      [order.id, intent.id, order.total],
    );
  }

  if (!intent.client_secret) throw new Error(`Stripe PaymentIntent ${intent.id} has no client secret`);
  return {
    orderId: order.id,
    total: order.total,
    client_secret: intent.client_secret,
    publishable_key: STRIPE_PUBLISHABLE_KEY,
  };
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
  const firstName = typeof req.body?.firstName === 'string' ? req.body.firstName.normalize('NFKC').trim() : '';
  const lastName = typeof req.body?.lastName === 'string' ? req.body.lastName.normalize('NFKC').trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const address = typeof req.body?.address === 'string' ? req.body.address.normalize('NFKC').trim() : '';
  const birthdate = typeof req.body?.birthdate === 'string' ? req.body.birthdate : '';
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  if (!firstName || firstName.length > 80 || !lastName || lastName.length > 80
    || /[\u0000-\u001f\u007f]/.test(firstName + lastName) || !validEmail(email)
    || (phone && (phone.length < 7 || phone.length > 32 || !/^[+()0-9 .-]+$/.test(phone)))
    || (address && (address.length < 5 || address.length > 500 || /[\u0000-\u001f\u007f]/.test(address)))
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
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!currentPassword || currentPassword.length > 128 || /[\u0000-\u001f\u007f]/.test(currentPassword)
    || newPassword.length < 8 || newPassword.length > 128 || /[\u0000-\u001f\u007f]/.test(newPassword)) {
    throw fail(400, 'Enter your current password and a new password of 8 to 128 characters');
  }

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
const orderSql = (where, limit = 'LIMIT 100') => `SELECT o.id,o.status,o.total,o.shipping_address,o.cancellation_reason,o.created_at,
  json_agg(json_build_object('product_id',p.id,'name',p.name,'quantity',i.quantity,'price',i.unit_price)) items
  FROM orders o JOIN order_items i ON i.order_id=o.id JOIN products p ON p.id=i.product_id ${where} GROUP BY o.id ORDER BY o.id DESC ${limit}`;
async function addOrderTimelines(orders) {
  if (!orders.length) return orders;
  const { rows: events } = await db.query(
    `SELECT order_id,status,changed_at,note FROM order_status_history
     WHERE order_id=ANY($1::int[]) ORDER BY changed_at,id`,
    [orders.map(order => order.id)],
  );
  const byOrder = new Map(orders.map(order => [order.id, []]));
  for (const event of events) byOrder.get(event.order_id)?.push(event);
  return orders.map(order => ({ ...order, timeline: byOrder.get(order.id) }));
}
app.get('/api/orders', auth, h(async req => {
  const { rows } = await db.query(orderSql('WHERE o.user_id=$1', ''), [req.user.id]);
  return addOrderTimelines(rows);
}));
app.post('/api/products/:id/reviews', auth, h(async req => {
  if (req.user.role !== 'customer') throw fail(403, 'Customer account required');
  const productId = int(req.params.id);
  const ratingValue = req.body?.rating;
  const rating = typeof ratingValue === 'number' || (typeof ratingValue === 'string' && /^\d+$/.test(ratingValue))
    ? Number(ratingValue) : NaN;
  const body = req.body?.body === undefined || req.body.body === '' ? ''
    : text(req.body.body, 'Review', 0, 1000, { multiline: true });
  if (!Number.isInteger(rating) || rating < 1 || rating > 5 || body.length > 1000) throw fail(400, 'Choose a 1–5 rating and keep comments under 1000 characters');
  const purchased = await db.query(`SELECT 1 FROM order_items i JOIN orders o ON o.id=i.order_id
    WHERE o.user_id=$1 AND i.product_id=$2
      AND o.status IN ('paid','processing','shipped','delivered') LIMIT 1`, [req.user.id, productId]);
  if (!purchased.rowCount) throw fail(403, 'A completed purchase is required to review this product');
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [review] } = await tx.query(
      `INSERT INTO product_reviews(product_id,user_id,rating,body) VALUES($1,$2,$3,$4)
       ON CONFLICT(product_id,user_id) DO UPDATE SET rating=EXCLUDED.rating,body=EXCLUDED.body
       RETURNING product_id`,
      [productId, req.user.id, rating, body || null],
    );
    await tx.query(
      'UPDATE products SET rating=(SELECT avg(rating) FROM product_reviews WHERE product_id=$1) WHERE id=$1',
      [productId],
    );
    await tx.query('COMMIT');
    return review;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally { tx.release(); }
}));
app.post('/api/orders/:id/cancel', auth, h(async req => {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const { rows: [order] } = await tx.query(
      `UPDATE orders SET status='cancelled',cancellation_reason='Customer cancelled'
       WHERE id=$1 AND user_id=$2 AND status='pending' RETURNING id`,
      [int(req.params.id), req.user.id],
    );
    if (!order) throw fail(409, 'Only unpaid orders can be cancelled');
    await recordOrderStatus(tx, order.id, 'cancelled', req.user.id, 'Customer cancelled');
    await tx.query(
      `UPDATE products p SET stock=p.stock+i.quantity
       FROM order_items i WHERE i.order_id=$1 AND i.product_id=p.id`,
      [order.id],
    );
    await tx.query('COMMIT');
    return order;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally { tx.release(); }
}));
app.get('/api/admin/summary', admin, h(async () => {
  const [{ rows: [summary] }, { rows: recentOrders }] = await Promise.all([
    db.query(`WITH paid_orders AS (
      SELECT o.id,o.total,min(h.changed_at) paid_at
      FROM orders o JOIN order_status_history h ON h.order_id=o.id AND h.status='paid'
      GROUP BY o.id,o.total
    )
    SELECT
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
      (SELECT coalesce(sum(total),0) FROM paid_orders WHERE paid_at >= date_trunc('day',now())) today_sales,
      (SELECT count(*) FROM paid_orders WHERE paid_at >= date_trunc('day',now())) today_orders,
      (SELECT coalesce(sum(total),0) FROM paid_orders WHERE paid_at >= date_trunc('week',now())) week_sales,
      (SELECT count(*) FROM paid_orders WHERE paid_at >= date_trunc('week',now())) week_orders,
      (SELECT coalesce(sum(total),0) FROM paid_orders WHERE paid_at >= date_trunc('month',now())) month_sales,
      (SELECT count(*) FROM paid_orders WHERE paid_at >= date_trunc('month',now())) month_orders,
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
  const id = int(req.params.id);
  const body = text(req.body?.body, 'Message', 1, 2000, { multiline: true });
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
  const status = req.body?.status;
  const transitions = { processing: 'paid', shipped: 'processing', delivered: 'shipped' };
  if (typeof status !== 'string' || !Object.hasOwn(transitions, status)) throw fail(400, 'Invalid order status');
  const tx = await db.connect();
  let order;
  try {
    await tx.query('BEGIN');
    const { rows: [current] } = await tx.query(
      `SELECT o.id,o.user_id,o.status,u.email,
        coalesce(nullif(p.first_name,''),nullif(p.name,''),'Customer') customer_name
       FROM orders o JOIN users u ON u.id=o.user_id
       LEFT JOIN profiles p ON p.user_id=u.id
       WHERE o.id=$1 FOR UPDATE OF o`,
      [int(req.params.id)],
    );
    if (!current || current.status !== transitions[status]) throw fail(409, 'That status change is not allowed');
    await tx.query('UPDATE orders SET status=$2 WHERE id=$1', [current.id, status]);
    await recordOrderStatus(tx, current.id, status, req.user.id);
    await tx.query('COMMIT');
    order = { ...current, status };
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally { tx.release(); }
  const emailStatus = await sendOrderStatusEmail(order);
  return { id: order.id, status, emailStatus };
}));
app.get('/api/admin/products', admin, h(async () => (await db.query(
  `SELECT p.id,p.name,p.description,p.price,p.stock,p.active,p.image_url,c.slug category
   FROM products p JOIN categories c ON c.id=p.category_id ORDER BY p.id`,
)).rows));
function imageExtension(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'jpg';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}
const parseProductImage = (req, res, next) => uploadProductImage.single('image')(req, res, error => {
  if (!error) return next();
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return next(fail(status, status === 413 ? 'Product images must be 5 MB or smaller' : 'Upload one image file'));
  }
  return next(error);
});
app.post('/api/admin/products/:id/image', admin, parseProductImage, h(async req => {
  if (!req.file) throw fail(400, 'Choose a PNG, JPEG, or WebP image to upload');
  const extension = imageExtension(req.file.buffer);
  if (!extension) throw fail(400, 'Only valid PNG, JPEG, and WebP images are supported');
  const productId = int(req.params.id);
  const existing = await db.query('SELECT id FROM products WHERE id=$1', [productId]);
  if (!existing.rowCount) throw fail(404, 'Product not found');

  const fileName = `${randomUUID()}.${extension}`;
  const directory = path.join(__dirname, '../public/uploads');
  const imagePath = path.join(directory, fileName);
  const imageUrl = `/uploads/${fileName}`;
  await fs.promises.mkdir(directory, { recursive: true });
  await fs.promises.writeFile(imagePath, req.file.buffer, { flag: 'wx' });
  try {
    const { rows: [product] } = await db.query(
      'UPDATE products SET image_url=$2 WHERE id=$1 RETURNING id,image_url',
      [productId, imageUrl],
    );
    if (!product) throw fail(404, 'Product not found');
    return product;
  } catch (error) {
    await fs.promises.unlink(imagePath).catch(cleanupError => {
      console.error(`Failed to remove unused product image ${imagePath}:`, cleanupError);
    });
    throw error;
  }
}));
app.get('/api/admin/reviews', admin, h(async () => (await db.query(`SELECT r.id,r.rating,r.body,p.name product,
  coalesce(pr.name,u.email) customer,u.email
  FROM product_reviews r JOIN products p ON p.id=r.product_id
  JOIN users u ON u.id=r.user_id LEFT JOIN profiles pr ON pr.user_id=u.id
  ORDER BY r.id DESC LIMIT 200`)).rows));
app.post('/api/admin/products', admin, h(async req => {
  const { name: rawName, description: rawDescription = '', category, price, stock, specs } = req.body || {};
  const name = text(rawName, 'Product name', 1, 120);
  const description = text(rawDescription, 'Product description', 0, 1000, { multiline: true });
  if (typeof category !== 'string' || !/^[a-z0-9-]{1,40}$/.test(category)
    || int(price) < 1 || !Number.isInteger(stock) || stock < 0 || stock > 1e9
    || !specs || typeof specs !== 'object' || Array.isArray(specs) || Object.keys(specs).length > 20) {
    throw fail(400, 'Enter a valid product name, category, price, stock and specifications');
  }
  // the builder needs these fields, so reject parts that would break it
  const requiredSpecFields = {
    cpu: ['socket', 'watts', 'score'], motherboard: ['socket', 'ramType', 'form'],
    ram: ['ramType', 'score'], gpu: ['watts', 'score'], storage: ['score'], psu: ['wattage'], case: ['forms'],
    monitor: ['size', 'resolution', 'refreshRate'], mouse: ['connection', 'dpi'], keyboard: ['connection', 'switchType'],
  };
  const need = Object.hasOwn(requiredSpecFields, category) ? requiredSpecFields[category] : null;
  if (!need || need.some(k => specs[k] === undefined) || (category === 'case' && (
    !Array.isArray(specs.forms) || !specs.forms.length || specs.forms.length > 20
      || specs.forms.some(form => typeof form !== 'string' || form.length > 40 || /[\u0000-\u001f\u007f]/.test(form))
  ))) {
    throw fail(400, `Specs need: ${need || 'a valid category'}`);
  }
  if (Object.entries(specs).some(([key, value]) => typeof value === 'string' && (value.length > 120 || /[\u0000-\u001f\u007f]/.test(value))
    || typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > 1e7)
    || (typeof value === 'boolean' && !(category === 'cpu' && key === 'igpu'))
    || (Array.isArray(value) && !(category === 'case' && key === 'forms'))
    || (value !== null && typeof value === 'object' && !Array.isArray(value)))) {
    throw fail(400, 'Product specifications contain invalid values');
  }
  const { rows } = await db.query(
    `INSERT INTO products(category_id,name,description,price,stock,specs)
     SELECT id,$2,$3,$4,$5,$6 FROM categories WHERE slug=$1 RETURNING id`,
    [category, name, description, int(price), stock, specs],
  );
  return rows[0];
}));
app.patch('/api/admin/products/:id', admin, h(async req => {
  const { price, addStock = 0, active, description: rawDescription } = req.body || {};
  const description = rawDescription === undefined
    ? null
    : text(rawDescription, 'Product description', 0, 1000, { multiline: true });
  const addValid = typeof addStock === 'number' ? Number.isSafeInteger(addStock)
    : typeof addStock === 'string' && /^-?\d+$/.test(addStock);
  const add = Number(addStock);
  if (!addValid || Math.abs(add) > 100000 || int(price) < 1 || typeof active !== 'boolean') {
    throw fail(400, 'Invalid price, stock change or active state');
  }
  const productId = int(req.params.id);
  const existing = await db.query('SELECT id FROM products WHERE id=$1', [productId]);
  if (!existing.rowCount) throw fail(404, 'Product not found');
  const { rows } = await db.query(
    `UPDATE products SET price=$2,stock=stock+$3,active=$4,description=coalesce($5,description)
     WHERE id=$1 AND stock+$3>=0 RETURNING id`,
    [productId, int(price), add, active, description],
  );
  if (!rows[0]) throw fail(409, 'Stock adjustment cannot reduce inventory below zero');
  return rows[0];
}));

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status === 500) console.error(JSON.stringify({ path: req.path, error: err.message }));
  res.status(status).json({ success: false, error: status === 500 ? 'Server error' : err.message });
});
async function start() {
  try {
    await runMigrations(db);
    await runSeeds(db);
    startStockReleaseJob(db, stripe);
    app.listen(PORT, () => console.log(`API on ${PORT}`));
  } catch (error) {
    console.error('Failed to prepare database:', error);
    process.exitCode = 1;
  }
}
start();

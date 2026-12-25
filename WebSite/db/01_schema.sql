CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE users(id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, username TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK(role IN('customer','admin')));
CREATE TABLE profiles(user_id INT PRIMARY KEY REFERENCES users ON DELETE CASCADE, name TEXT NOT NULL,
  first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', phone TEXT, addresses JSONB NOT NULL DEFAULT '[]',
  birthdate DATE);
CREATE TABLE categories(id SERIAL PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL);
CREATE TABLE products(id SERIAL PRIMARY KEY, category_id INT NOT NULL REFERENCES categories, name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', price INT NOT NULL CHECK(price>0), stock INT NOT NULL CHECK(stock>=0),
  rating NUMERIC(2,1) NOT NULL DEFAULT 0 CHECK(rating BETWEEN 0 AND 5), image_url TEXT, specs JSONB NOT NULL DEFAULT '{}',
  active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  search TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', name||' '||description)) STORED);
CREATE INDEX ON products USING gin(search);
CREATE INDEX ON products(category_id,price);
CREATE INDEX ON products(rating);
CREATE INDEX ON products(created_at);
CREATE TABLE product_reviews(id SERIAL PRIMARY KEY, product_id INT NOT NULL REFERENCES products, user_id INT NOT NULL REFERENCES users,
  rating INT NOT NULL CHECK(rating BETWEEN 1 AND 5), body TEXT, UNIQUE(product_id,user_id));
CREATE TABLE carts(id SERIAL PRIMARY KEY, user_id INT UNIQUE NOT NULL REFERENCES users);
CREATE TABLE cart_items(cart_id INT REFERENCES carts ON DELETE CASCADE, product_id INT REFERENCES products, quantity INT NOT NULL CHECK(quantity>0), PRIMARY KEY(cart_id,product_id));
CREATE TABLE orders(id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users, idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','paid','processing','shipped','delivered','cancelled')),
  total INT NOT NULL DEFAULT 0 CHECK(total>=0), shipping_address TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(user_id,idempotency_key));
CREATE TABLE order_items(order_id INT REFERENCES orders, product_id INT REFERENCES products, quantity INT NOT NULL CHECK(quantity>0), unit_price INT NOT NULL, PRIMARY KEY(order_id,product_id));
CREATE TABLE payments(id SERIAL PRIMARY KEY, order_id INT NOT NULL REFERENCES orders, provider_ref TEXT UNIQUE, amount INT NOT NULL CHECK(amount>0), status TEXT NOT NULL CHECK(status IN('initiated','succeeded','failed')));
CREATE TABLE conversations(id SERIAL PRIMARY KEY, customer_id INT NOT NULL REFERENCES users, product_id INT REFERENCES products, order_id INT REFERENCES orders);
CREATE TABLE messages(id SERIAL PRIMARY KEY, conversation_id INT NOT NULL REFERENCES conversations, sender_id INT NOT NULL REFERENCES users, body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), read_at TIMESTAMPTZ);
CREATE TABLE pc_builds(id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users, use_case TEXT NOT NULL, total INT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE pc_build_items(build_id INT REFERENCES pc_builds ON DELETE CASCADE, product_id INT REFERENCES products, PRIMARY KEY(build_id,product_id));

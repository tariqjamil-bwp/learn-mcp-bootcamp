-- Migration 0005: THIRD NORMAL FORM (3NF), and the company (org_id) in every key
--
-- Rule: the table is in 2NF, and no non-key column depends on another non-key column.
-- Every column describes the key, the whole key, and nothing but the key.
--
-- What breaks the rule in the 2NF tables:
--   orders_2nf:   order_no -> customer_email -> customer_name, customer_city.
--                 The name and city describe the CUSTOMER, not the order, so they
--                 repeat on every order of that customer (this is why Ali Traders
--                 had two cities).
--   products_2nf: the category is a plain text copy repeated on every product.
--                 Renaming a category would mean editing many rows.
-- Fix: customers and categories get their own tables; orders and products point to them.
--
-- The five final tables (all in the public schema):
--   customers, categories, products, orders, order_items
--
-- MULTI-TENANCY (the company from step 4): every row has an org_id, and org_id is part of
-- EVERY primary key and EVERY foreign key. A foreign key (org_id, customer_id) means a row
-- in company A can only point at a row that is ALSO in company A. The database itself
-- refuses a link across companies, even if our code has a bug.
--
-- A copy on purpose: order_items.unit_price keeps the price charged at the time of sale.
-- It is not 3NF (it duplicates products.list_price) but it must not change when the
-- catalogue price changes later.

CREATE TABLE public.customers (
  org_id      text   NOT NULL CHECK (org_id <> ''),
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (name <> ''),
  email       text   NOT NULL CHECK (email LIKE '%_@_%'),
  city        text   NOT NULL CHECK (city <> ''),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
  org_id      text   NOT NULL CHECK (org_id <> ''),
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (name <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE public.products (
  org_id      text   NOT NULL CHECK (org_id <> ''),
  product_id  bigint GENERATED ALWAYS AS IDENTITY,
  category_id bigint NOT NULL,
  name        text   NOT NULL CHECK (name <> ''),
  list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
  org_id      text   NOT NULL CHECK (org_id <> ''),
  order_id    bigint GENERATED ALWAYS AS IDENTITY,
  order_no    text   NOT NULL CHECK (order_no <> ''),
  customer_id bigint NOT NULL,
  order_date  date   NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_no),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id     text    NOT NULL CHECK (org_id <> ''),
  order_id   bigint  NOT NULL,
  product_id bigint  NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)   REFERENCES public.orders   (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

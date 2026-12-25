INSERT INTO users(email,username,password_hash,role) VALUES
('admin@voltforge.test','admin',crypt('12345678',gen_salt('bf',10)),'admin'),
('customer@voltforge.test',NULL,crypt('Customer123!',gen_salt('bf',10)),'customer');
INSERT INTO profiles(user_id,name) VALUES(1,'Store Admin'),(2,'Demo Customer');
INSERT INTO categories(slug,name) SELECT s,initcap(s) FROM unnest(ARRAY['cpu','motherboard','ram','gpu','storage','psu','case']) s;
-- prices are whole BDT (demo values)
INSERT INTO products(category_id,name,price,stock,rating,specs)
SELECT c.id,v.name,v.price,10,4.5,v.specs::jsonb FROM (VALUES
('cpu','Ryzen 5 5600G',14000,'{"socket":"AM4","watts":65,"score":45,"igpu":true}'),
('cpu','Ryzen 5 7600',23000,'{"socket":"AM5","watts":65,"score":70,"igpu":true}'),
('cpu','Core i5-12400F',15000,'{"socket":"LGA1700","watts":65,"score":55}'),
('motherboard','B550M Board',11000,'{"socket":"AM4","ramType":"DDR4","form":"mATX"}'),
('motherboard','B650M Board',17000,'{"socket":"AM5","ramType":"DDR5","form":"mATX"}'),
('motherboard','B760M DDR4 Board',13000,'{"socket":"LGA1700","ramType":"DDR4","form":"mATX"}'),
('ram','16GB DDR4',5000,'{"ramType":"DDR4","score":40}'),
('ram','32GB DDR5',13000,'{"ramType":"DDR5","score":85}'),
('gpu','RTX 4060',40000,'{"watts":115,"score":60}'),
('gpu','RTX 4070 Super',78000,'{"watts":220,"score":90}'),
('storage','500GB NVMe SSD',4500,'{"score":40}'),
('storage','1TB NVMe SSD',8000,'{"score":70}'),
('psu','550W Bronze PSU',5500,'{"wattage":550}'),
('psu','750W Gold PSU',10000,'{"wattage":750}'),
('case','mATX Airflow Case',4000,'{"forms":["mATX","ITX"]}')
) v(cat,name,price,specs) JOIN categories c ON c.slug=v.cat;

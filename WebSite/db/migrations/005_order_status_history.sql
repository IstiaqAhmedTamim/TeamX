CREATE TABLE IF NOT EXISTS order_status_history (
  id BIGSERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN('pending','paid','processing','shipped','delivered','cancelled')),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_by INT REFERENCES users(id) ON DELETE SET NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS order_status_history_order_time_idx
  ON order_status_history(order_id,changed_at,id);

INSERT INTO order_status_history(order_id,status,changed_at)
SELECT o.id,'pending',o.created_at
FROM orders o
WHERE NOT EXISTS (
  SELECT 1 FROM order_status_history h WHERE h.order_id=o.id
);

INSERT INTO order_status_history(order_id,status,changed_at,note)
SELECT o.id,o.status,now(),
  coalesce(o.cancellation_reason,'Tracking enabled; prior status change dates are unavailable.')
FROM orders o
WHERE o.status<>'pending'
  AND NOT EXISTS (
    SELECT 1 FROM order_status_history h
    WHERE h.order_id=o.id AND h.status=o.status
  );

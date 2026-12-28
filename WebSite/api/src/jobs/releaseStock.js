const INTERVAL_MS = 5 * 60 * 1000;
const TIMEOUT_MINUTES = Number(process.env.ORDER_RESERVATION_TIMEOUT_MINUTES ?? 30);

if (!Number.isInteger(TIMEOUT_MINUTES) || TIMEOUT_MINUTES < 1) {
  throw new Error('ORDER_RESERVATION_TIMEOUT_MINUTES must be a positive integer');
}

async function releaseExpiredOrders(pool, stripe) {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const { rows: orders } = await tx.query(
      `SELECT id FROM orders
       WHERE status='pending' AND created_at <= now() - ($1::int * interval '1 minute')
       ORDER BY created_at
       FOR UPDATE SKIP LOCKED`,
      [TIMEOUT_MINUTES],
    );

    let released = 0;
    for (const { id } of orders) {
      const { rows: [payment] } = await tx.query(
        `SELECT provider_ref FROM payments
         WHERE order_id=$1 AND left(provider_ref,3)='pi_' ORDER BY id DESC LIMIT 1`,
        [id],
      );
      if (payment) {
        if (!stripe) {
          console.error(`Cannot expire order ${id}: its Stripe payment cannot be cancelled without Stripe configuration`);
          continue;
        }
        try {
          const intent = await stripe.paymentIntents.retrieve(payment.provider_ref);
          if (['succeeded', 'processing'].includes(intent.status)) {
            console.error(`Cannot release order ${id}: Stripe payment ${intent.id} is ${intent.status}`);
            continue;
          }
          if (intent.status !== 'canceled') await stripe.paymentIntents.cancel(payment.provider_ref);
        } catch (error) {
          console.error(`Cannot cancel Stripe payment for expired order ${id}:`, error);
          continue;
        }
      }

      const { rows: [order] } = await tx.query(
        `UPDATE orders SET status='cancelled', cancellation_reason='Payment timeout'
         WHERE id=$1 AND status='pending' RETURNING id`,
        [id],
      );
      if (!order) continue;

      await tx.query(
        `INSERT INTO order_status_history(order_id,status,note)
         VALUES($1,'cancelled','Payment timeout')`,
        [id],
      );
      await tx.query(
        `UPDATE products p SET stock=p.stock+i.quantity
         FROM order_items i WHERE i.order_id=$1 AND i.product_id=p.id`,
        [id],
      );
      released++;
    }

    await tx.query('COMMIT');
    return released;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

function startStockReleaseJob(pool, stripe) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const count = await releaseExpiredOrders(pool, stripe);
      if (count) console.log(`Released stock for ${count} timed-out order(s)`);
    } catch (error) {
      console.error('Failed to release stock for timed-out orders:', error);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(run, INTERVAL_MS);
  timer.unref();
  void run();
  return timer;
}

module.exports = { releaseExpiredOrders, startStockReleaseJob };

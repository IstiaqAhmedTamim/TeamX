const statuses = {
  paid: {
    subject: 'Payment received',
    heading: 'Payment received',
    message: 'Your payment has been received. We will prepare your order shortly.',
  },
  processing: {
    subject: 'Your order is being prepared',
    heading: 'Your order is being prepared',
    message: 'We are preparing your items for delivery.',
  },
  shipped: {
    subject: 'Your order has shipped',
    heading: 'Your order is on its way',
    message: 'Your order has left us and is on its way to you.',
  },
  delivered: {
    subject: 'Your order was delivered',
    heading: 'Your order was delivered',
    message: 'Your order has been marked as delivered. Thank you for shopping with us.',
  },
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}

function orderStatusEmail({ orderId, customerName, status, appBaseUrl }) {
  const content = statuses[status];
  if (!content) throw new Error(`No order status email template for "${status}"`);
  const orderUrl = new URL('/#orders', appBaseUrl).href;
  const name = escapeHtml(customerName || 'customer');
  const heading = escapeHtml(content.heading);
  const message = escapeHtml(content.message);

  return {
    subject: `${content.subject} — order #${orderId}`,
    text: `Hello ${customerName || 'customer'},\n\n${content.message}\n\nView order #${orderId}: ${orderUrl}`,
    html: `<!doctype html>
<html lang="en"><body style="margin:0;background:#f4f6fb;font-family:Arial,sans-serif;color:#182230">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px">
    <tr><td align="center">
      <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border-radius:12px;padding:32px">
        <tr><td>
          <p style="margin:0 0 12px;color:#667085">VoltForge order update</p>
          <h1 style="font-size:24px;margin:0 0 16px">${heading}</h1>
          <p>Hello ${name},</p>
          <p>${message}</p>
          <p>Order <strong>#${orderId}</strong></p>
          <p><a href="${escapeHtml(orderUrl)}" style="display:inline-block;background:#315efb;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px">View your order</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
  };
}

module.exports = { orderStatusEmail };

// netlify/functions/verify-payment.js
// Verifies completed Stripe Checkout Sessions (?session_id=cs_...)
// and performs 24-hour Pro Subscription live status checks (?subscription_id=sub_...).
// Requires STRIPE_SECRET_KEY (rk_live_...) in Netlify Environment Variables with:
//   - Checkout Sessions: Read
//   - Subscriptions: Read

exports.handler = async (event) => {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  };

  if (event.httpMethod !== 'GET') {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: 'Method not allowed' })
    };
  }

  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!stripeKey) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ paid: false, active: null, error: 'Missing STRIPE_SECRET_KEY' })
    };
  }

  const params = event.queryStringParameters || {};
  const sessionId = (params.session_id || '').trim();
  const subscriptionId = (params.subscription_id || '').trim();

  // =========================================================================
  // MODE 1: 24-Hour Pro Subscription Live Status Check (?subscription_id=sub_...)
  // =========================================================================
  if (subscriptionId) {
    if (!subscriptionId.startsWith('sub_')) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ active: false, status: 'invalid_id' })
      };
    }

    try {
      const res = await fetch(
        `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${stripeKey}` }
        }
      );

      if (res.status === 404) {
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({ active: false, status: 'not_found' })
        };
      }

      // If key lacks Subscriptions Read permission (401/403) or Stripe has a 5xx outage,
      // return active: null so frontend fails open instead of locking out valid subscribers.
      if (!res.ok) {
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({ active: null, status: `stripe_http_${res.status}` })
        };
      }

      const sub = await res.json();
      const status = sub.status || 'unknown';
      const active = status === 'active' || status === 'trialing';

      let tier = null;
      const interval = sub.items && sub.items.data && sub.items.data[0] &&
        sub.items.data[0].price && sub.items.data[0].price.recurring &&
        sub.items.data[0].price.recurring.interval;
      if (interval === 'year') tier = 'pro_annual';
      else if (interval === 'month') tier = 'pro_monthly';

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ active, status, tier })
      };
    } catch (err) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ active: null, status: 'network_error' })
      };
    }
  }

  // =========================================================================
  // MODE 2: Checkout Session Payment Verification (?session_id=cs_...)
  // =========================================================================
  if (!sessionId || !sessionId.startsWith('cs_')) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ paid: false, error: 'Invalid session_id' })
    };
  }

  try {
    const res = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=line_items`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${stripeKey}` }
      }
    );

    if (!res.ok) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ paid: false, error: `stripe_http_${res.status}` })
      };
    }

    const session = await res.json();
    const isPaid =
      session.payment_status === 'paid' ||
      (session.status === 'complete' && session.payment_status === 'no_payment_required');

    if (!isPaid) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ paid: false, status: session.payment_status || session.status })
      };
    }

    let tier = 'single';
    if (session.mode === 'subscription') {
      const interval =
        session.line_items &&
        session.line_items.data &&
        session.line_items.data[0] &&
        session.line_items.data[0].price &&
        session.line_items.data[0].price.recurring &&
        session.line_items.data[0].price.recurring.interval;

      if (interval === 'year') {
        tier = 'pro_annual';
      } else if (interval === 'month') {
        tier = 'pro_monthly';
      } else {
        const subtotal = session.amount_subtotal || session.amount_total || 0;
        tier = subtotal >= 5000 ? 'pro_annual' : 'pro_monthly';
      }
    }

    const subId =
      typeof session.subscription === 'string'
        ? session.subscription
        : (session.subscription && session.subscription.id) || null;

    const customerEmail =
      (session.customer_details && session.customer_details.email) ||
      session.customer_email ||
      null;

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        paid: true,
        tier,
        subscriptionId: subId,
        customerEmail
      })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ paid: false, error: 'Verification request failed' })
    };
  }
};

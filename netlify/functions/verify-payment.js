exports.handler = async (event) => {
  const sessionId = event.queryStringParameters && event.queryStringParameters.session_id;

  // 1. Basic check so fake/empty requests get rejected immediately
  if (!sessionId || !sessionId.startsWith('cs_')) {
    return {
      statusCode: 400,
      body: JSON.stringify({ paid: false, error: 'Missing or invalid session ID' })
    };
  }

  try {
    // 2. Ask Stripe directly if this checkout session was actually paid
    const stripeRes = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=line_items`,
      {
        headers: {
          Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`
        }
      }
    );

    if (!stripeRes.ok) {
      return {
        statusCode: 403,
        body: JSON.stringify({ paid: false, error: 'Session not found in Stripe' })
      };
    }

    const session = await stripeRes.json();

    // 3. Confirm payment status
    if (session.payment_status !== 'paid') {
      return {
        statusCode: 403,
        body: JSON.stringify({ paid: false, error: 'Payment not completed' })
      };
    }

    // 4. Figure out which tier they bought based on the session mode/interval
    const linkId = session.payment_link || '';
    let tier = 'unknown';

    if (session.mode === 'subscription') {
      const interval = session.line_items?.data?.[0]?.price?.recurring?.interval;
      tier = interval === 'year' ? 'pro_annual' : 'pro_monthly';
    } else {
      tier = 'single';
    }

    return {
      statusCode: 200,
      body: JSON.stringify({
        paid: true,
        tier: tier,
        customerEmail: session.customer_details?.email || null,
        linkId: linkId
      })
    };
  } catch (err) {
    return {
      statusCode: 500,
      body: JSON.stringify({ paid: false, error: 'Server verification error' })
    };
  }
};

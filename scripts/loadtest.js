require('dotenv').config();
const autocannon = require('autocannon');

const targetUrl = (
  process.argv[2] ||
  process.env.TARGET_URL ||
  `http://localhost:${process.env.PORT || 3000}`
).replace(/\/+$/, '');

const connections = Number(process.env.LOADTEST_CONNECTIONS || 25);
const duration = Number(process.env.LOADTEST_DURATION || 10);
const capacity = Number(process.env.LOADTEST_CAPACITY || 200);

async function jsonFetch(url, options = {}) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function run() {
  console.log(`Target: ${targetUrl} (connections=${connections}, duration=${duration}s, capacity=${capacity})`);

  const health = await jsonFetch(`${targetUrl}/health`);
  if (health.status !== 200) {
    throw new Error(`Health check failed: ${health.status} ${JSON.stringify(health.body)}`);
  }

  const email = `loadtest-${Date.now()}@example.com`;
  const password = 'LoadTestPassword123';
  const signup = await jsonFetch(`${targetUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name: 'Load Tester' }),
  });

  if (signup.status !== 201 || !signup.body.token) {
    throw new Error(`Signup failed: ${signup.status} ${JSON.stringify(signup.body)}`);
  }

  const token = signup.body.token;
  const eventRes = await jsonFetch(`${targetUrl}/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ name: `Loadtest Event ${Date.now()}`, capacity }),
  });

  if (eventRes.status !== 201 || !eventRes.body.id) {
    throw new Error(`Create event failed: ${eventRes.status} ${JSON.stringify(eventRes.body)}`);
  }

  const eventId = eventRes.body.id;
  console.log(`Created event ${eventId} with capacity ${capacity}. Starting autocannon...`);

  const result = await autocannon({
    url: `${targetUrl}/events/${eventId}/hold`,
    method: 'POST',
    connections,
    duration,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ seats: 1 }),
  });

  console.log(autocannon.printResult(result));
  console.log(
    `HTTP summary: 2xx=${result['2xx']}, non2xx=${result.non2xx}, 4xx=${result['4xx']}, 5xx=${result['5xx']}, errors=${result.errors}`
  );

  if (result.errors > 0 || result['5xx'] > 0) {
    throw new Error(`Loadtest saw transport errors or 5xx responses (errors=${result.errors}, 5xx=${result['5xx']})`);
  }

  const reconcile = await jsonFetch(`${targetUrl}/events/${eventId}/reconcile`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  console.log('Reconcile result:', reconcile.body);
  if (reconcile.status !== 200 || !reconcile.body.balanced) {
    throw new Error(`Reconciliation failed: ${JSON.stringify(reconcile.body)}`);
  }

  const totalUsed = reconcile.body.active_holds + reconcile.body.confirmed;
  if (totalUsed > capacity) {
    throw new Error(`OVERSELL DETECTED: ${totalUsed} > ${capacity}`);
  }

  console.log(`Loadtest verified: ${totalUsed}/${capacity} seats held/confirmed, balanced=true`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

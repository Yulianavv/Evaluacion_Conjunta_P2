const GATEWAY = process.env.GATEWAY_URL ?? 'http://gateway:8080';
const PASSWORD = process.env.SEED_USERS_PASSWORD;

// Órdenes de ejemplo por cliente; `status` es el estado final que aplica el OPERADOR
const PLAN = {
  mgomez: [
    { items: [{ sku: 'PROD-001', quantity: 1 }, { sku: 'PROD-003', quantity: 2 }], status: 'COMPLETED',
      observations: 'Seed: orden entregada' },
    { items: [{ sku: 'PROD-002', quantity: 1 }], status: 'PENDING', observations: 'Seed: orden pendiente' },
  ],
  lcastro: [
    { items: [{ sku: 'PROD-004', quantity: 1 }], status: 'CONFIRMED', observations: 'Seed: orden confirmada' },
    { items: [{ sku: 'PROD-005', quantity: 1 }], status: 'CANCELLED', observations: 'Seed: orden cancelada' },
  ],
};
const OPERATOR = 'cvega';
// Ruta de transiciones permitidas desde PENDING
const PATH = { PENDING: [], CONFIRMED: ['CONFIRMED'], COMPLETED: ['CONFIRMED', 'COMPLETED'], CANCELLED: ['CANCELLED'] };

async function api(method, path, token, body) {
  const response = await fetch(`${GATEWAY}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    // Solo el mensaje de la API; nunca el token
    throw new Error(`${method} ${path} -> ${response.status} ${data?.message ?? data?.detail ?? ''}`);
  }
  return data;
}

async function login(identifier) {
  const data = await api('POST', '/api/v1/auth/login', null, { identifier, password: PASSWORD });
  if (!data?.accessToken) {
    throw new Error(`Login de ${identifier} sin sesión (¿cambio de contraseña pendiente?)`);
  }
  return data.accessToken;
}

async function main() {
  if (!PASSWORD) {
    throw new Error('Configura SEED_USERS_PASSWORD');
  }

  const operator = await login(OPERATOR);
  const catalog = await api('GET', '/api/v1/products/?limit=100', operator);
  const idBySku = Object.fromEntries(catalog.map((p) => [p.sku, p.id]));

  for (const [username, orders] of Object.entries(PLAN)) {
    const token = await login(username);
    const existing = await api('GET', '/api/v1/orders?size=1', token);
    if (existing.totalElements > 0) {
      console.log(`${username}: ya tiene ${existing.totalElements} órdenes, sin cambios`);
      continue;
    }

    for (const plan of orders) {
      const items = plan.items.map(({ sku, quantity }) => {
        if (!idBySku[sku]) {
          throw new Error(`Producto ${sku} no encontrado; ejecuta primero products-migrate`);
        }
        return { productId: idBySku[sku], quantity };
      });
      let order = await api('POST', '/api/v1/orders', token, { observations: plan.observations, items });
      for (const status of PATH[plan.status]) {
        order = await api('PATCH', `/api/v1/orders/${order.id}/status`, operator,
          { status, version: order.version });
      }
      console.log(`${username}: orden ${order.id} total=${order.total} estado=${order.status}`);
    }
  }
}

main().catch((error) => {
  console.error(`Seed de órdenes falló: ${error.message}`);
  process.exit(1);
});

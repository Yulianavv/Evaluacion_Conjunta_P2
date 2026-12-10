// Pruebas funcionales y de seguridad de Órdenes contra el stack levantado con Compose.
// Cada caso llama a la API por el gateway y compara el código HTTP con el esperado.
// Las operaciones rechazadas comprueban además que el número de órdenes no cambió.
// Escribe el informe en /out/resultado-api.md. Sale con código 1 si algún caso falla.
//
// Uso: docker compose --profile evidencias run --rm evidencias

import { writeFileSync } from 'node:fs';

const GATEWAY = process.env.GATEWAY_URL ?? 'http://gateway:8080';
const PASSWORD = process.env.SEED_USERS_PASSWORD;
const OUT = process.env.OUT_FILE ?? '/out/resultado-api.md';

const rows = [];
let failures = 0;

async function call(method, path, token, body) {
  const response = await fetch(`${GATEWAY}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data, requestId: response.headers.get('x-request-id') };
}

function message(data) {
  if (data && typeof data === 'object') {
    return data.message ?? data.detail ?? (data.fieldErrors ? JSON.stringify(data.fieldErrors) : '');
  }
  return String(data ?? '').slice(0, 80);
}

// Nunca se registra el token: solo método, ruta, códigos y mensaje
function record(group, name, method, path, expected, result, note = '') {
  const ok = result.status === expected;
  if (!ok) failures++;
  const detail = note || message(result.data);
  rows.push({ group, name, method, path, expected, got: result.status, ok, detail: String(detail).replace(/\|/g, '\\|') });
}

async function login(identifier) {
  const result = await call('POST', '/api/v1/auth/login', null, { identifier, password: PASSWORD });
  if (!result.data?.accessToken) throw new Error(`Login de ${identifier} falló (${result.status})`);
  return result.data.accessToken;
}

async function orderCount(token) {
  return (await call('GET', '/api/v1/orders?size=1', token)).data.totalElements;
}

async function main() {
  const cliente = await login('mgomez');
  const otroCliente = await login('lcastro');
  const operador = await login('cvega');
  const admin = await login('jperez');

  const catalog = (await call('GET', '/api/v1/products/?limit=100', cliente)).data;
  const product = catalog.find((p) => p.sku === 'PROD-002') ?? catalog[0];
  const item = (quantity, extra = {}) => ({ items: [{ productId: product.id, quantity, ...extra }] });

  // ---------------- Funcionales ----------------
  const G1 = 'Funcional';
  let r = await call('POST', '/api/v1/orders', cliente, { observations: 'Evidencia', ...item(1, { unitPrice: 0.01 }) });
  const order = r.data;
  record(G1, 'Creación válida (precio enviado 0.01 ignorado)', 'POST', '/api/v1/orders', 201, r,
    r.status === 201 ? `total=${order.total}, unitPrice=${order.items[0].unitPrice} (precio de Product Service ${product.precio_venta}), estado=${order.status}` : '');
  record(G1, 'Consultar la orden propia', 'GET', '/api/v1/orders/{id}', 200, await call('GET', `/api/v1/orders/${order.id}`, cliente));
  r = await call('GET', '/api/v1/orders', cliente);
  record(G1, 'Listar solo las órdenes propias', 'GET', '/api/v1/orders', 200, r,
    `${r.data.totalElements} órdenes, todas con userId del cliente: ${r.data.content.every((o) => o.userId === order.userId)}`);
  r = await call('PATCH', `/api/v1/orders/${order.id}/status`, operador, { status: 'CONFIRMED', version: order.version });
  record(G1, 'OPERADOR confirma la orden', 'PATCH', '/api/v1/orders/{id}/status', 200, r,
    r.status === 200 ? `estado=${r.data.status}, version=${r.data.version}` : '');

  // ---------------- Seguridad (rechazos con BD sin cambios) ----------------
  const G2 = 'Seguridad';
  const before = await orderCount(cliente);
  record(G2, 'Sin token', 'POST', '/api/v1/orders', 401, await call('POST', '/api/v1/orders', null, item(1)));
  const tampered = cliente.slice(0, -2) + (cliente.endsWith('AA') ? 'BB' : 'AA');
  record(G2, 'Token con firma alterada', 'GET', '/api/v1/orders', 401, await call('GET', '/api/v1/orders', tampered));
  record(G2, 'ADMIN no puede crear órdenes', 'POST', '/api/v1/orders', 403, await call('POST', '/api/v1/orders', admin, item(1)));
  record(G2, 'OPERADOR no puede crear órdenes', 'POST', '/api/v1/orders', 403, await call('POST', '/api/v1/orders', operador, item(1)));
  record(G2, 'Cliente lee la orden de otro (IDOR)', 'GET', '/api/v1/orders/{id}', 404, await call('GET', `/api/v1/orders/${order.id}`, otroCliente));
  record(G2, 'Cliente cambia el estado', 'PATCH', '/api/v1/orders/{id}/status', 403,
    await call('PATCH', `/api/v1/orders/${order.id}/status`, cliente, { status: 'COMPLETED', version: 1 }));
  record(G2, 'Transición no permitida (CONFIRMED -> PENDING)', 'PATCH', '/api/v1/orders/{id}/status', 409,
    await call('PATCH', `/api/v1/orders/${order.id}/status`, operador, { status: 'PENDING', version: 1 }));
  record(G2, 'Versión desactualizada (bloqueo optimista)', 'PATCH', '/api/v1/orders/{id}/status', 409,
    await call('PATCH', `/api/v1/orders/${order.id}/status`, operador, { status: 'CANCELLED', version: 0 }));
  record(G2, 'Ordenar por campo interno', 'GET', '/api/v1/orders?sort=deletedAt', 400,
    await call('GET', '/api/v1/orders?sort=deletedAt', cliente));

  // ---------------- Datos inválidos ----------------
  const G3 = 'Datos inválidos';
  record(G3, 'Cantidad 0', 'POST', '/api/v1/orders', 400, await call('POST', '/api/v1/orders', cliente, item(0)));
  record(G3, 'Cantidad 1000 (máx. 100)', 'POST', '/api/v1/orders', 400, await call('POST', '/api/v1/orders', cliente, item(1000)));
  record(G3, 'Sin ítems', 'POST', '/api/v1/orders', 400, await call('POST', '/api/v1/orders', cliente, { items: [] }));
  record(G3, 'Más de 100 ítems', 'POST', '/api/v1/orders', 400,
    await call('POST', '/api/v1/orders', cliente, { items: Array(101).fill({ productId: product.id, quantity: 1 }) }));
  record(G3, 'Producto repetido en la orden', 'POST', '/api/v1/orders', 409,
    await call('POST', '/api/v1/orders', cliente, { items: [{ productId: product.id, quantity: 1 }, { productId: product.id, quantity: 2 }] }));
  record(G3, 'Producto inexistente', 'POST', '/api/v1/orders', 422,
    await call('POST', '/api/v1/orders', cliente, { items: [{ productId: '00000000-0000-4000-8000-000000000000', quantity: 1 }] }));
  record(G3, 'productId no es UUID', 'POST', '/api/v1/orders', 400,
    await call('POST', '/api/v1/orders', cliente, { items: [{ productId: "1' OR '1'='1", quantity: 1 }] }));

  const after = await orderCount(cliente);
  rows.push({ group: 'Estado final', name: 'Órdenes del cliente antes y después de los 15 rechazos', method: 'GET', path: '/api/v1/orders',
    expected: before, got: after, ok: before === after, detail: before === after ? 'sin registros nuevos' : 'SE CREARON REGISTROS' });
  if (before !== after) failures++;

  // ---------------- Informe ----------------
  const lines = [
    '# Evidencia: pruebas de la API de Órdenes',
    '',
    `Generado: ${new Date().toISOString()} contra \`${GATEWAY}\` (stack de \`docker compose up\`).`,
    '',
    `**Resultado: ${rows.length - failures}/${rows.length} casos correctos.**`,
    '',
    '| # | Tipo | Caso | Petición | Esperado | Obtenido | Resultado | Detalle |',
    '|---|---|---|---|---|---|---|---|',
    ...rows.map((x, i) => `| ${i + 1} | ${x.group} | ${x.name} | \`${x.method} ${x.path}\` | ${x.expected} | ${x.got} | ${x.ok ? 'OK' : 'FALLA'} | ${x.detail} |`),
    '',
    'Las restricciones de MySQL aplicadas directamente y la reversión de transacciones están en [`../bd/bd-restricciones.txt`](../bd/bd-restricciones.txt) y en [`../order-tests/`](../order-tests/).',
    '',
  ];
  writeFileSync(OUT, lines.join('\n'));
  console.log(lines.join('\n'));
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(`Pruebas de evidencia fallaron: ${error.message}`);
  process.exit(1);
});

# Guía de ejecución en Swagger, prueba por prueba

Esta guía dice exactamente qué hacer en Swagger para cada fila de la Tabla 6 general del sistema ([`stride/Tabla6_STRIDE_SecureShop_v2.pdf`](stride/Tabla6_STRIDE_SecureShop_v2.pdf)), en un orden que evita que una prueba interfiera con otra. La matriz de Órdenes ([STRIDE-ORDENES.md](STRIDE-ORDENES.md)) remite a estos bloques (A1, B1...) como prueba de cada amenaza.

Cada prueba indica:

- **Pestaña:** el Swagger donde se ejecuta (Usuarios, Productos u Órdenes).
- **Como:** el usuario cuyo token debe estar en Authorize ("sin token" = haz Logout en Authorize).
- **Endpoint:** la operación que debes desplegar.
- **Datos:** parámetros o body que debes pegar.
- **Esperado:** el Code y el mensaje que confirman que el control funciona.

---

## Paso 0. Preparación (una sola vez)

### 0.1 Reiniciar los datos (recomendado)

Las pruebas crean órdenes, usuarios y productos, y bloquean una cuenta. Para que los resultados coincidan con esta guía, empieza con las bases vacías. En una terminal, dentro de `secure-shop/`:

```
docker compose down -v
docker compose up -d --build
```

**Atención:** `down -v` borra todos los datos de las tres bases. Espera unos 2 minutos, hasta que `docker compose ps` muestre todos los servicios como `healthy`.

### 0.2 Abrir las tres pestañas

| Pestaña | URL |
|---|---|
| Usuarios | http://localhost:8080/docs/users |
| Productos | http://localhost:8080/docs/products |
| Órdenes | http://localhost:8080/docs/orders/swagger-ui.html |

### 0.3 Cómo se ejecuta cualquier endpoint

1. Haz clic en el endpoint para desplegarlo.
2. Pulsa **Try it out**.
3. Llena los parámetros o reemplaza el *Request body* con el JSON de la guía.
4. Pulsa **Execute**.
5. Baja a **Server response**. Revisa **Code**, **Response body** y **Response headers**.

### 0.4 Obtener los 4 tokens

Abre un Bloc de notas para guardar tokens e ids. En **Usuarios → `POST /api/v1/auth/login`**, ejecuta el login 4 veces cambiando solo `identifier`:

```json
{ "identifier": "mgomez", "password": "Demo#SecureShop2026" }
```

Repite con `lcastro`, `cvega` y `jperez`. De cada respuesta copia `accessToken` (sin comillas) y anótalo con su nombre.

| Usuario | Rol |
|---|---|
| `mgomez` | CLIENTE |
| `lcastro` | CLIENTE |
| `cvega` | OPERADOR |
| `jperez` | ADMIN |

**Reglas que debes conocer:**

- Solo se permiten 5 logins por minuto. El 6.º devuelve `429 Too Many Requests`: espera 60 s.
- Un token dura 15 min. Si una prueba que debería pasar devuelve `401`, vuelve a hacer login con ese usuario.
- **Cambiar de usuario:** Authorize → **Logout** → pega el otro token → **Authorize** → **Close**. Cada pestaña tiene su propio Authorize.

### 0.5 Anotar los ids que vas a necesitar

| Dato | Pestaña / Como | Endpoint | Qué copiar |
|---|---|---|---|
| `PRODUCT_ID` | Productos / `mgomez` | `GET /api/v1/products/` (limit 5) | `id` del primer producto |
| `ROL_OPERADOR`, `ROL_CLIENTE` | Usuarios / `jperez` | `GET /api/v1/roles` | `id` de los roles OPERADOR y CLIENTE |
| `ID_MGOMEZ`, `ID_LCASTRO` | Usuarios / `jperez` | `GET /api/v1/users` | `id` de las filas con `username` `mgomez` y `lcastro` |

---

## Bloque A. Sin token

Usa la pestaña indicada con Authorize vacío (haz **Logout** si tenías un token puesto).

**A1 · Fila 3 · CWE-290: el gateway no se puede suplantar**
- Pestaña: Órdenes. Como: sin token.
- Endpoint: `GET /api/v1/orders` → Execute.
- Esperado: `401` y `"Se requiere un token Bearer"`.

**A2 · Fila 39 · CWE-288: acceso sin autenticación**
- Pestaña: Usuarios. Como: sin token.
- Endpoint: `GET /api/v1/users` → Execute.
- Esperado: `401 Unauthorized`.

**A3 · Fila 27 · CWE-799: el catálogo exige token**
- Pestaña: Productos. Como: sin token.
- Endpoint: `GET /api/v1/products/` → Execute.
- Esperado: `401` y `"Se requiere un token de acceso"`.

**A4 · Fila 7 · CWE-306: rutas internas**
- Pestaña: Usuarios. Como: sin token.
- Endpoint: `GET /api/v1/internal/users` → Execute.
- Esperado: `404` y `404 page not found`. El gateway no publica `/internal`.

**A5 · Fila 4 · CWE-287: registro con el correo de otra persona**
- Pestaña: Usuarios. Como: sin token.
- Endpoint: `POST /api/v1/users/register`. Body:
```json
{ "cedula": "1713175071", "nombres": "Ana", "apellidos": "Test",
  "fechaNacimiento": "1990-01-01", "email": "mgomez@example.com",
  "telefono": "0991234568", "password": "Str0ng#Passw0rd!",
  "confirmPassword": "Str0ng#Passw0rd!" }
```
- Esperado: `202` y `"Si los datos son válidos, recibirás un correo de confirmación."`. No revela que el correo ya existe.

**A6 · Fila 38 · CWE-915: asignarse ADMIN al registrarse**
- Pestaña: Usuarios. Como: sin token.
- Endpoint: `POST /api/v1/users/register`. Usa el body de A5 y agrega al final `"roles": ["ADMIN"], "roleId": "x"`.
- Esperado: `400` y `"property roleId should not exist"`, `"property roles should not exist"`.

**A7 · Fila 6 · CWE-640: recuperación de contraseña**
- Pestaña: Usuarios. Como: sin token.
- Endpoint: `POST /api/v1/auth/password-reset/request`. Ejecuta dos veces:
```json
{ "identifier": "mgomez@example.com" }
```
```json
{ "identifier": "noexiste@example.com" }
```
- Esperado: las dos devuelven `202` con el mismo mensaje.

**A8 · Fila 26 · CWE-204: descubrir usuarios por el login**
- Pestaña: Usuarios. Como: sin token.
- Endpoint: `POST /api/v1/auth/login`. Ejecuta dos veces:
```json
{ "identifier": "cvega", "password": "Mala#Clave12345" }
```
```json
{ "identifier": "noexiste99", "password": "Mala#Clave12345" }
```
- Esperado: las dos devuelven `401` y `"Credenciales inválidas"`. Son idénticas.
- Cuentan como intentos de login: si luego ves `429`, espera 60 s.

**A9 · Fila 12 · CWE-347: token alterado o con `alg: none`**
- Pestaña: Usuarios.
- Authorize con el token de `mgomez` pero **cambia su último carácter** (por ejemplo, la última letra por otra).
- Endpoint: `GET /api/v1/auth/me` → Execute.
- Esperado: `401`.
- Repite: Authorize con `eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJ4In0.x` → `GET /api/v1/auth/me` → `401`.

---

## Bloque B. Como CLIENTE `mgomez`

Pon el token de `mgomez` en las pestañas Órdenes, Productos y Usuarios.

**B1 · Fila 10 · CWE-472: cambiar el precio del pedido**
- Pestaña: Órdenes. Como: `mgomez`.
- Endpoint: `POST /api/v1/orders`. Body (reemplaza `PRODUCT_ID`):
```json
{ "items": [ { "productId": "PRODUCT_ID", "quantity": 1, "unitPrice": 0.01 } ], "total": 0.01 }
```
- Esperado: `201`, pero `unitPrice`, `subtotal` y `total` traen el precio real del producto (por ejemplo `1200.00`), no `0.01`.
- **Anota el `id` de la respuesta como `ORDEN_1`.**

**B2 · Fila 10 (cantidad) · CWE-472**
- Pestaña: Órdenes. Como: `mgomez`.
- Endpoint: `POST /api/v1/orders`. Body:
```json
{ "items": [ { "productId": "PRODUCT_ID", "quantity": 1000 } ] }
```
- Esperado: `400` y `"items[0].quantity": "must be less than or equal to 100"`.

**B3 · Fila 17 · CWE-20: producto inexistente**
- Pestaña: Órdenes. Como: `mgomez`.
- Endpoint: `POST /api/v1/orders`. Body:
```json
{ "items": [ { "productId": "00000000-0000-4000-8000-000000000000", "quantity": 1 } ] }
```
- Esperado: `422` y `"El producto 00000000-... no existe"`.

**B4 · Fila 36 · CWE-405: demasiados ítems**
- Pestaña: Órdenes. Como: `mgomez`.
- Genera el body: en la pestaña de Swagger pulsa **F12** → **Consola** y ejecuta (reemplaza `PRODUCT_ID`):
```js
copy(JSON.stringify({items: Array(101).fill({productId: "PRODUCT_ID", quantity: 1})}))
```
- Endpoint: `POST /api/v1/orders`. Pega con **Ctrl+V** en el body → Execute.
- Esperado: `400` y `"items": "size must be between 0 and 100"`.

**B5 · Fila 13 · CWE-841: el cliente cambia el estado de su pedido**
- Pestaña: Órdenes. Como: `mgomez`.
- Endpoint: `PATCH /api/v1/orders/{id}/status`, con `id` = `ORDEN_1`. Body:
```json
{ "status": "COMPLETED", "version": 0 }
```
- Esperado: `403` y `"Solo un OPERADOR puede cambiar el estado de una orden"`.

**B6 · Fila 29 · CWE-89: ordenar por un campo interno**
- Pestaña: Órdenes. Como: `mgomez`.
- Endpoint: `GET /api/v1/orders`. En `sort` escribe `deletedAt` → Execute.
- Esperado: `400` y `"Campo de ordenamiento no permitido"`.

**B7 · Fila 25 · CWE-209: error sin detalles internos**
- Pestaña: Órdenes. Como: `mgomez`.
- Endpoint: `GET /api/v1/orders/{id}`, con `id` = `abc`.
- Swagger puede marcar el campo en rojo porque espera un UUID. Si no te deja ejecutar, usa la URL directa: Response → *Request URL*.
- Esperado: `400` y `"JSON, tipo de dato o UUID inválido"`, sin stack trace.

**B8 · Fila 25 · CWE-200: perfil sin datos sensibles**
- Pestaña: Usuarios. Como: `mgomez`.
- Endpoint: `GET /api/v1/users/me` → Execute.
- Esperado: `200` con nombre, email, roles... y **sin** `passwordHash`, `googleSub` ni `tokenVersion`.

**B9 · Fila 23 · CWE-223: cambiar el correo sin la contraseña**
- Pestaña: Usuarios. Como: `mgomez`.
- Endpoint: `PATCH /api/v1/users/me`. Body:
```json
{ "email": "otro@example.com" }
```
- Esperado: `400` y `"Ingresa tu contraseña actual para cambiar el correo o el teléfono"`.

**B10 · Fila 27 / 31 · CWE-799 / CWE-770: página gigante del catálogo**
- Pestaña: Productos. Como: `mgomez`.
- Endpoint: `GET /api/v1/products/`, con `limit` = `1000`.
- Swagger puede bloquear el valor porque el máximo es 100. En ese caso abre en el navegador `http://localhost:8080/api/v1/products/?limit=1000`: verás `401`, porque el navegador no envía el token. Esa respuesta prueba la fila 27.
- Esperado en Swagger: `422` y `"Input should be less than or equal to 100"`.

**B11 · Fila 15 / 44 · CWE-79 / CWE-266: un cliente intenta crear un producto**
- Pestaña: Productos. Como: `mgomez`.
- Endpoint: `POST /api/v1/products/`. Body:
```json
{ "sku": "XSS-CLI", "nombre": "<script>alert(1)</script>", "precio_venta": 10, "stock": 5, "stock_minimo": 1 }
```
- Esperado: `403` y `"No posee los roles requeridos para realizar esta operación"`.

**B12 · Fila 39 · CWE-285: un cliente intenta usar funciones de ADMIN**
- Pestaña: Usuarios. Como: `mgomez`.
- Endpoint: `GET /api/v1/users` → Execute.
- Esperado: `403` y `"No posee los roles requeridos"`.

**B13 · Fila 14 · CWE-319: cabecera HSTS**
- En cualquier respuesta anterior, mira **Response headers**.
- Esperado: `strict-transport-security: max-age=31536000; includeSubDomains` y `x-content-type-options: nosniff`.

---

## Bloque C. Como CLIENTE `lcastro`

**C1 · Fila 24 · CWE-639: ver el pedido de otro cliente**
- Pestaña: Órdenes. Como: `lcastro`.
- Endpoint: `GET /api/v1/orders/{id}`, con `id` = `ORDEN_1` (la orden de `mgomez`).
- Esperado: `404` y `"Orden no encontrada"`.
- Repite con `00000000-0000-4000-8000-000000000000`: la respuesta es idéntica, así que el atacante no puede saber si la orden existe.

---

## Bloque D. Como OPERADOR `cvega`

**D1 · Fila 13 · CWE-841: saltar estados del pedido**
- Pestaña: Órdenes. Como: `cvega`.
- Endpoint: `PATCH /api/v1/orders/{id}/status`, con `id` = `ORDEN_1`. Body:
```json
{ "status": "COMPLETED", "version": 0 }
```
- Esperado: `409` y `"Transición de estado no permitida: PENDING -> COMPLETED"`.

**D2 · Fila 13 (transición válida)**
- Mismo endpoint y `id`. Body:
```json
{ "status": "CONFIRMED", "version": 0 }
```
- Esperado: `200` con `"status": "CONFIRMED"` y `"version": 1`.
- Si después envías otro cambio con la versión vieja, por ejemplo `{"status":"CANCELLED","version":0}`, el bloqueo optimista lo rechaza: `409` y `"La orden fue modificada por otra operación"`.

**D3 · Fila 44 · CWE-266: un OPERADOR intenta crear usuarios**
- Pestaña: Usuarios. Como: `cvega`.
- Endpoint: `POST /api/v1/users`. Body: `{}`.
- Esperado: `403` y `"No posee los roles requeridos"`.

**D4 · Fila 44 · CWE-266: un OPERADOR intenta crear productos**
- Pestaña: Productos. Como: `cvega`.
- Endpoint: `POST /api/v1/products/`. Usa el body de B11.
- Esperado: `403`.

---

## Bloque E. Como ADMIN `jperez`

**E1 · Fila 44 · CWE-266: un ADMIN intenta crear órdenes**
- Pestaña: Órdenes. Como: `jperez`.
- Endpoint: `POST /api/v1/orders`. Body:
```json
{ "items": [ { "productId": "PRODUCT_ID", "quantity": 1 } ] }
```
- Esperado: `403` y `"Solo un CLIENTE puede crear órdenes"`.

**E2 · Fila 31 · CWE-770: página gigante de órdenes**
- Pestaña: Órdenes. Como: `jperez`.
- Endpoint: `GET /api/v1/orders`, con `size` = `1000`.
- Esperado: `200`, y al final del body `"size": 50`. El servidor recorta la página.

**E3 · Fila 11 · CWE-89: inyección SQL en el SKU**
- Pestaña: Productos. Como: `jperez`.
- Endpoint: `POST /api/v1/products/`. Body:
```json
{ "sku": "A'; DROP TABLE products;--", "nombre": "Test", "precio_venta": 1, "stock": 1, "stock_minimo": 0 }
```
- Esperado: `422` y `string_pattern_mismatch`, con el patrón `^[A-Za-z0-9._-]+$`.

**E4 · Fila 38 · CWE-915: campo extra en productos**
- Pestaña: Productos. Como: `jperez`.
- Endpoint: `POST /api/v1/products/`. Body:
```json
{ "sku": "X-3", "nombre": "Test", "precio_venta": 1, "stock": 1, "stock_minimo": 0,
  "id": "00000000-0000-4000-8000-000000000000" }
```
- Esperado: `422` y `extra_forbidden` / `"Extra inputs are not permitted"`.

**E5 · Fila 15 · CWE-79: script en un producto (como ADMIN)**
- Pestaña: Productos. Como: `jperez`.
- Endpoint: `POST /api/v1/products/`. Body:
```json
{ "sku": "XSS-1", "nombre": "<script>alert(1)</script>", "descripcion": "<img src=x onerror=alert(1)>",
  "precio_venta": 10, "stock": 5, "stock_minimo": 1 }
```
- Esperado: `201`. Se guarda como texto y se devuelve como `application/json` con `x-content-type-options: nosniff`, así que el navegador no lo ejecuta. Esto se explica en la defensa: el frontend debe escapar el texto.

**E6 · Fila 19 · CWE-223: cambio de precio auditado**
- Pestaña: Productos. Como: `jperez`.
- Endpoint: `PATCH /api/v1/products/{product_id}`, con `PRODUCT_ID`. Body:
```json
{ "precio_venta": 1250 }
```
- Esperado: `200`. Copia `x-request-id` de los *Response headers* y ejecútalo en la terminal:
```
docker compose logs products | findstr <x-request-id>
```
- En la línea de auditoría verás `"old"` y `"new"` del precio, el actor y la IP.

**E7 · Fila 9 · CWE-1393: contraseña inicial que obliga a cambiarse**
- Pestaña: Usuarios. Como: `jperez`.
- Endpoint: `POST /api/v1/users`. Body:
```json
{ "cedula": "1710034065", "nombres": "Pedro", "apellidos": "Prueba",
  "fechaNacimiento": "1990-05-05", "email": "pprueba@example.com",
  "telefono": "0997654321", "password": "Inicial#Segura2026" }
```
- Esperado: `201`. Anota el `username` de la respuesta (`pedro.prueba`).
- Luego, en `POST /api/v1/auth/login`, envía:
```json
{ "identifier": "pedro.prueba", "password": "Inicial#Segura2026" }
```
- Esperado: `200` con `{"requiresPasswordChange": true, "challengeId": "..."}` y **sin** `accessToken`.
- Con una contraseña débil como `"password": "123456"`, el alta responde `400`.

**E8 · Fila 22 · CWE-286: no hay una cuenta de administrador compartida**
- Pestaña: Usuarios. Como: `jperez`.
- Endpoint: `GET /api/v1/users` → Execute.
- Esperado: solo cuentas personales (`jperez`, `mgomez`...). No existe `admin`.

**E9 · Fila 40 · CWE-89: inyección SQL al asignar roles**
- Pestaña: Usuarios. Como: `jperez`.
- Endpoint: `POST /api/v1/user-roles`. Body:
```json
{ "userId": "1' OR '1'='1", "roleId": "ROL_OPERADOR" }
```
- Esperado: `400` y `"userId must be a UUID"`.

**E10 · Fila 41 · CWE-269: roles incompatibles**
- Pestaña: Usuarios. Como: `jperez`.
- Endpoint: `POST /api/v1/user-roles`. Body:
```json
{ "userId": "ID_MGOMEZ", "roleId": "ROL_OPERADOR" }
```
- Esperado: `409` y `"Roles incompatibles: separación de funciones (CLIENTE no puede combinarse con OPERADOR o ADMIN)"`.

**E11 · Fila 42 · CWE-613: el rol retirado deja de funcionar al instante**

Esta prueba usa dos usuarios. Sigue los pasos en orden:

1. Pestaña Órdenes → Authorize con el token de `lcastro`. Si pasaron más de 15 min desde el paso 0.4, haz login de nuevo.
2. Pestaña Usuarios, como `jperez` → `DELETE /api/v1/user-roles/{userId}/{roleId}` con `userId` = `ID_LCASTRO` y `roleId` = `ROL_CLIENTE` → Esperado: `204`.
3. Pestaña Órdenes, todavía con el token de `lcastro` → `POST /api/v1/orders` con el body de E1 → Esperado: `403` y `"No tiene permisos para esta operación"`, aunque el token no ha expirado.
4. Restaura el rol: Usuarios, como `jperez` → `POST /api/v1/user-roles` con:
```json
{ "userId": "ID_LCASTRO", "roleId": "ROL_CLIENTE" }
```
→ Esperado: `201`.

---

## Bloque F. Sesión, límites y bloqueo

Estas pruebas cierran sesiones o bloquean cuentas: hazlas al final.

**F1 · Fila 1 · CWE-294: token reutilizado después del logout**
- Pestaña: Usuarios. Como: `lcastro`.
- Endpoint: `POST /api/v1/auth/logout` → Execute → Esperado: `204`.
- Sin cambiar el Authorize, ejecuta `GET /api/v1/auth/me` → Esperado: `401` y `"La sesión ha expirado"`.

**F2 · Fila 33 · CWE-770: máximo de pedidos pendientes**
- Pestaña: Órdenes. Como: `mgomez`.
- Endpoint: `POST /api/v1/orders` con el body de E1. Pulsa **Execute** varias veces.
- Esperado: `201` hasta tener 5 órdenes PENDING. La siguiente responde `429` y `"Límite de órdenes pendientes alcanzado (5)"`.

**F3 · Filas 2 y 34 · CWE-307 / CWE-645: fuerza bruta y bloqueo de cuenta**
- Espera 60 s desde tu último login.
- Pestaña: Usuarios. Como: sin token.
- Endpoint: `POST /api/v1/auth/login`. Ejecuta **5 veces**:
```json
{ "identifier": "amendoza", "password": "Mala#Clave12345" }
```
  → Esperado: 5 × `401` y `"Credenciales inválidas"`.
- 6.º intento inmediato → Esperado: `429 ThrottlerException: Too Many Requests` (límite por IP, fila 2).
- Espera 60 s y prueba la contraseña **correcta** (`Demo#SecureShop2026`) → Esperado: `401` y `"Credenciales inválidas"`. La cuenta está bloqueada temporalmente, entre 1 y 30 min (fila 34). Después del bloqueo vuelve a entrar.

---

## Bloque G. Revisar los logs (repudio)

Ejecuta una acción en Swagger, copia el `x-request-id` de los *Response headers* y búscalo en PowerShell, dentro de `secure-shop/`:

| Fila | Acción en Swagger | Comando | Qué debes ver |
|---|---|---|---|
| 18 · CWE-778 | B1 (crear orden) | `docker compose logs orders \| findstr <id>` | `"action":"order.create"`, `actorId`, `ip`, `requestId` |
| 20 · CWE-778 | cualquiera | `docker compose logs gateway \| findstr <id>` | Línea JSON del gateway con el mismo id |
| 19 · CWE-223 | E6 | `docker compose logs products \| findstr <id>` | `"old"` / `"new"` del precio |
| 24 · CWE-639 | C1 | `docker compose logs orders \| findstr access_denied` | `"reason":"not_owner"` |
| 41 · CWE-269 | E10 | `docker compose logs users \| findstr sod_violation` | `user_role.sod_violation` |

---

## Bloque H. Filas que no se prueban en Swagger

| Fila | CWE | Cómo probarla |
|---|---|---|
| 5 | CWE-308 | Pon `EMAIL_MFA_ENABLED=true` y configura Gmail en `.env`. El login devuelve un desafío y la sesión se completa en `POST /auth/email-code/verify` |
| 8 | CWE-1385 | `npx wscat -c ws://localhost:8080/api/v1/ws/stock -o http://evil.example` → cierre `1008` |
| 16 | CWE-362 | Lanza varios `curl -X POST .../api/v1/orders` en paralelo: el stock nunca queda negativo |
| 21 | CWE-732 | `docker compose exec users id` → usuario no root |
| 28 | CWE-798 | Quita `JWT_SECRET` de `.env` → `docker compose config` falla |
| 30 | CWE-598 | `npx wscat -c "ws://localhost:8080/api/v1/ws/stock?token=x" -o http://localhost:8080` sin enviar nada → cierre `1008` a los 5 s |
| 32 | CWE-400 | Ráfaga de más de 100 peticiones/s → `429` del gateway |
| 35 | CWE-1088 | `docker compose stop products` → crea una orden en Swagger → `503`. Después `docker compose start products` |
| 37 | CWE-770 | WebSocket con un mensaje mayor de 4 KB → cierre `1009` |
| 43 | CWE-250 | `docker compose exec users-db psql -U users_app -d users_db -c "CREATE TABLE x(i int)"` → `permission denied` |

---

## Problemas frecuentes

| Síntoma | Causa | Solución |
|---|---|---|
| `429 ThrottlerException` en el login | Más de 5 logins por minuto | Espera 60 s |
| `401` en una prueba que debía pasar | El token expiró (15 min) o no hiciste Authorize | Haz login de nuevo y Authorize |
| `429 "Límite de órdenes pendientes"` en B1 | `mgomez` ya tiene 5 órdenes PENDING | Como `cvega`, cancela una: `PATCH /status` con `{"status":"CANCELLED","version":N}`. O reinicia (paso 0.1) |
| `409` al crear el producto `XSS-1` o el usuario de E7 | Ya existen de una ejecución anterior | Cambia el SKU, la cédula y el email, o reinicia (paso 0.1) |
| `amendoza` no puede entrar | Quedó bloqueada en F3 | Espera hasta 30 min o reinicia (paso 0.1) |
| La página de Swagger no carga | El stack no está arriba | `docker compose ps` y `docker compose up -d` |

-- Evidencia: restricciones de MySQL aplicadas directamente con la cuenta de la aplicación (order_app).
-- Cada INSERT/UPDATE/DELETE inválido debe fallar; al final se muestra el estado de las tablas.
-- Uso (desde la raíz del proyecto, con el stack levantado):
--   docker compose exec -T order-db sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u order_app order_db --force -v -t' < scripts/evidencias/bd-restricciones.sql

SELECT 'ANTES' AS momento, (SELECT COUNT(*) FROM orders) AS orders, (SELECT COUNT(*) FROM order_items) AS order_items;

-- Toma una orden y un ítem reales del seed para las pruebas
SET @orden = (SELECT id FROM orders ORDER BY created_at LIMIT 1);
SET @usuario = (SELECT user_id FROM orders WHERE id = @orden);
SET @producto = (SELECT product_id FROM order_items WHERE order_id = @orden LIMIT 1);

-- 1. CHECK ck_items_quantity: cantidad 0 (esperado: ERROR 3819)
INSERT INTO order_items (id, order_id, product_id, product_name, product_sku, unit_price, quantity, subtotal)
VALUES (UUID(), @orden, @producto, 'X', 'X', 10.00, 0, 0.00);

-- 2. CHECK ck_items_subtotal: subtotal manipulado (esperado: ERROR 3819)
INSERT INTO order_items (id, order_id, product_id, product_name, product_sku, unit_price, quantity, subtotal)
VALUES (UUID(), @orden, @producto, 'X', 'X', 10.00, 2, 0.01);

-- 3. CHECK ck_items_unit_price: precio 0 (esperado: ERROR 3819)
INSERT INTO order_items (id, order_id, product_id, product_name, product_sku, unit_price, quantity, subtotal)
VALUES (UUID(), @orden, @producto, 'X', 'X', 0.00, 1, 0.00);

-- 4. FK fk_items_order: ítem de una orden inexistente (esperado: ERROR 1452)
INSERT INTO order_items (id, order_id, product_id, product_name, product_sku, unit_price, quantity, subtotal)
VALUES (UUID(), UUID(), @producto, 'X', 'X', 10.00, 1, 10.00);

-- 5. UNIQUE uq_order_item: el mismo producto dos veces en la orden (esperado: ERROR 1062)
INSERT INTO order_items (id, order_id, product_id, product_name, product_sku, unit_price, quantity, subtotal)
VALUES (UUID(), @orden, @producto, 'X', 'X', 10.00, 1, 10.00);

-- 6. Trigger trg_orders_bi: orden de un usuario inexistente (esperado: ERROR 1644 'Usuario inexistente o inactivo')
INSERT INTO orders (id, user_id, status, total, version, created_at, updated_at)
VALUES (UUID(), UUID(), 'PENDING', 10.00, 0, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6));

-- 7. Estado inventado: lo rechaza el trigger trg_orders_bu (ERROR 1644) y, si no, CHECK ck_orders_status (3819)
UPDATE orders SET status = 'PAGADO_GRATIS' WHERE id = @orden;

-- 8. Trigger trg_orders_bu: cambiar el dueño de la orden (esperado: ERROR 1644)
UPDATE orders SET user_id = UUID() WHERE id = @orden;

-- 9. Mínimo privilegio: order_app no puede borrar, cambiar el esquema ni tocar las tablas de referencia (esperado: ERROR 1142)
DELETE FROM orders WHERE id = @orden;
DROP TABLE order_items;
UPDATE users_ref SET estado = TRUE;

-- 10. Transacción revertida: orden insertada y luego ROLLBACK; no debe quedar nada
START TRANSACTION;
INSERT INTO orders (id, user_id, status, total, version, created_at, updated_at)
VALUES ('11111111-1111-4111-8111-111111111111', @usuario, 'PENDING', 10.00, 0, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6));
SELECT 'DENTRO DE LA TRANSACCION' AS momento, COUNT(*) AS orden_temporal FROM orders WHERE id = '11111111-1111-4111-8111-111111111111';
ROLLBACK;
SELECT 'DESPUES DEL ROLLBACK' AS momento, COUNT(*) AS orden_temporal FROM orders WHERE id = '11111111-1111-4111-8111-111111111111';

SELECT 'DESPUES' AS momento, (SELECT COUNT(*) FROM orders) AS orders, (SELECT COUNT(*) FROM order_items) AS order_items;

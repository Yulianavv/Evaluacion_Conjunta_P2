-- =====================================================================================
-- SecureShop - Order Service - esquema MySQL 8.4 (order_db)
-- Lo ejecuta el entrypoint de la imagen mysql como root, solo con un volumen vacío.
-- La app (order_app) solo valida el esquema (spring.jpa.hibernate.ddl-auto=validate).
--
-- Validación de referencias entre bases de datos: MySQL no puede tener FK hacia las BBDD
-- PostgreSQL de users/products. La app confirma usuario y producto con las APIs internas y
-- los registra con sp_registrar_usuario_ref / sp_registrar_producto_ref; las FK y triggers
-- de este esquema rechazan cualquier orden o ítem cuya referencia no exista o esté inactiva.
--
-- SQLSTATE propios: 45000 = referencia inválida, 45001 = transición/cambio no permitido.
-- =====================================================================================

SET NAMES utf8mb4;

-- -------------------------------------------------------------------------------------
-- Tablas de referencia (réplica mínima de otras BBDD)
-- -------------------------------------------------------------------------------------
CREATE TABLE users_ref (
    id        CHAR(36)    NOT NULL,
    username  VARCHAR(50) NOT NULL,
    estado    BOOLEAN     NOT NULL,
    synced_at DATETIME(6) NOT NULL,
    CONSTRAINT pk_users_ref PRIMARY KEY (id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE products_ref (
    id        CHAR(36)    NOT NULL,
    sku       VARCHAR(50) NOT NULL,
    estado    BOOLEAN     NOT NULL,
    synced_at DATETIME(6) NOT NULL,
    CONSTRAINT pk_products_ref PRIMARY KEY (id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

-- -------------------------------------------------------------------------------------
-- Tablas del dominio (deben coincidir con las entidades JPA Order y OrderItem)
-- -------------------------------------------------------------------------------------
CREATE TABLE orders (
    id           CHAR(36)       NOT NULL,
    user_id      CHAR(36)       NOT NULL,
    status       VARCHAR(20)    NOT NULL,
    observations VARCHAR(500)   NULL,
    total        DECIMAL(14, 2) NOT NULL,
    version      INT            NOT NULL,
    created_at   DATETIME(6)    NOT NULL,
    updated_at   DATETIME(6)    NOT NULL,
    deleted_at   DATETIME(6)    NULL,
    CONSTRAINT pk_orders PRIMARY KEY (id),
    CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users_ref (id),
    CONSTRAINT ck_orders_total CHECK (total >= 0),
    CONSTRAINT ck_orders_status CHECK (status IN ('PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED')),
    CONSTRAINT ck_orders_version CHECK (version >= 0),
    INDEX idx_order_user_id (user_id),
    INDEX idx_order_status (status),
    INDEX idx_order_created_at (created_at)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE order_items (
    id           CHAR(36)       NOT NULL,
    order_id     CHAR(36)       NOT NULL,
    product_id   CHAR(36)       NOT NULL,
    product_name VARCHAR(150)   NOT NULL,
    product_sku  VARCHAR(50)    NOT NULL,
    unit_price   DECIMAL(14, 2) NOT NULL,
    quantity     INT            NOT NULL,
    subtotal     DECIMAL(14, 2) NOT NULL,
    CONSTRAINT pk_order_items PRIMARY KEY (id),
    CONSTRAINT uq_order_item UNIQUE (order_id, product_id),
    CONSTRAINT fk_items_order FOREIGN KEY (order_id) REFERENCES orders (id),
    CONSTRAINT fk_items_product FOREIGN KEY (product_id) REFERENCES products_ref (id),
    CONSTRAINT ck_items_quantity CHECK (quantity BETWEEN 1 AND 100),
    CONSTRAINT ck_items_unit_price CHECK (unit_price > 0),
    CONSTRAINT ck_items_subtotal CHECK (subtotal = unit_price * quantity),
    INDEX idx_order_item_product_id (product_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

DELIMITER $$

-- -------------------------------------------------------------------------------------
-- Triggers: la orden solo se registra para usuarios existentes y activos
-- -------------------------------------------------------------------------------------
CREATE TRIGGER trg_orders_bi
    BEFORE INSERT ON orders
    FOR EACH ROW
BEGIN
    IF NOT EXISTS (SELECT 1 FROM users_ref u WHERE u.id = NEW.user_id AND u.estado = TRUE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Usuario inexistente o inactivo';
    END IF;
END$$

-- el ítem solo se registra para productos existentes y activos
CREATE TRIGGER trg_order_items_bi
    BEFORE INSERT ON order_items
    FOR EACH ROW
BEGIN
    IF NOT EXISTS (SELECT 1 FROM products_ref p WHERE p.id = NEW.product_id AND p.estado = TRUE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Producto inexistente o inactivo';
    END IF;
END$$

-- máquina de estados (segunda capa; la primera es OrderStatus.canTransitionTo en la app):
-- PENDING -> CONFIRMED | CANCELLED ; CONFIRMED -> COMPLETED | CANCELLED ; COMPLETED/CANCELLED terminales
CREATE TRIGGER trg_orders_bu
    BEFORE UPDATE ON orders
    FOR EACH ROW
BEGIN
    IF NEW.user_id <> OLD.user_id THEN
        SIGNAL SQLSTATE '45001' SET MESSAGE_TEXT = 'No se permite cambiar el usuario de la orden';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
            (OLD.status = 'PENDING' AND NEW.status IN ('CONFIRMED', 'CANCELLED'))
            OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('COMPLETED', 'CANCELLED'))
        ) THEN
        SIGNAL SQLSTATE '45001' SET MESSAGE_TEXT = 'Transicion de estado no permitida';
    END IF;
END$$

-- -------------------------------------------------------------------------------------
-- Procedimientos: registro de referencias confirmadas por las APIs internas (upsert)
-- SQL SECURITY DEFINER: order_app solo necesita EXECUTE, no INSERT/UPDATE sobre *_ref
-- -------------------------------------------------------------------------------------
CREATE PROCEDURE sp_registrar_usuario_ref(IN p_id CHAR(36), IN p_username VARCHAR(50), IN p_estado BOOLEAN)
    SQL SECURITY DEFINER
    MODIFIES SQL DATA
BEGIN
    IF p_id IS NULL OR p_id NOT REGEXP '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Id de usuario invalido';
    END IF;
    IF p_username IS NULL OR CHAR_LENGTH(TRIM(p_username)) = 0 OR p_estado IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Datos de usuario invalidos';
    END IF;
    INSERT INTO users_ref (id, username, estado, synced_at)
    VALUES (LOWER(p_id), TRIM(p_username), p_estado, UTC_TIMESTAMP(6)) AS nuevo
    ON DUPLICATE KEY UPDATE username = nuevo.username, estado = nuevo.estado, synced_at = nuevo.synced_at;
END$$

CREATE PROCEDURE sp_registrar_producto_ref(IN p_id CHAR(36), IN p_sku VARCHAR(50), IN p_estado BOOLEAN)
    SQL SECURITY DEFINER
    MODIFIES SQL DATA
BEGIN
    IF p_id IS NULL OR p_id NOT REGEXP '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Id de producto invalido';
    END IF;
    IF p_sku IS NULL OR CHAR_LENGTH(TRIM(p_sku)) = 0 OR p_estado IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Datos de producto invalidos';
    END IF;
    INSERT INTO products_ref (id, sku, estado, synced_at)
    VALUES (LOWER(p_id), TRIM(p_sku), p_estado, UTC_TIMESTAMP(6)) AS nuevo
    ON DUPLICATE KEY UPDATE sku = nuevo.sku, estado = nuevo.estado, synced_at = nuevo.synced_at;
END$$

DELIMITER ;

-- -------------------------------------------------------------------------------------
-- Mínimo privilegio (CWE-250): el entrypoint otorgó ALL sobre order_db a order_app.
-- La app solo lee/inserta/actualiza órdenes e ítems (sin DELETE: no hay borrado físico,
-- softDelete/removeItem no están expuestos) y registra referencias vía procedimientos.
-- Sin DDL, sin acceso directo a users_ref/products_ref.
-- -------------------------------------------------------------------------------------
-- forma global: el entrypoint otorga sobre `order\_db`.* (guion bajo escapado), revocar todo cubre ambos casos
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'order_app'@'%';
GRANT SELECT, INSERT, UPDATE ON order_db.orders TO 'order_app'@'%';
GRANT SELECT, INSERT, UPDATE ON order_db.order_items TO 'order_app'@'%';
GRANT EXECUTE ON PROCEDURE order_db.sp_registrar_usuario_ref TO 'order_app'@'%';
GRANT EXECUTE ON PROCEDURE order_db.sp_registrar_producto_ref TO 'order_app'@'%';
FLUSH PRIVILEGES;

package ec.edu.espe.order;

import ec.edu.espe.order.client.AuthUserResponse;
import ec.edu.espe.order.client.ProductClient;
import ec.edu.espe.order.client.ProductSnapshot;
import ec.edu.espe.order.client.UserClient;
import ec.edu.espe.order.client.UserSnapshot;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.mysql.MySQLContainer;
import org.testcontainers.utility.MountableFile;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

//integridad contra MySQL 8.4 real con el esquema de producción (db/init/01-schema.sql):
//la app usa la cuenta de mínimo privilegio order_app y ddl-auto=validate, igual que en compose
@Testcontainers
@SpringBootTest(properties = {
        "services.internal-api-key=test-internal-api-key-0123456789abcdef",
        "services.reference-sync-enabled=false",
        "spring.jpa.hibernate.ddl-auto=validate"})
@AutoConfigureMockMvc
class OrderDatabaseIntegrationTests {

    private static final String CLIENT_TOKEN = "Bearer aaa.bbb.client";

    @Container
    static final MySQLContainer MYSQL = new MySQLContainer("mysql:8.4")
            .withDatabaseName("order_db")
            .withUsername("order_app")
            .withPassword("order_app_test_password")
            //el entrypoint de mysql ejecuta el script como root al crear la base, igual que en compose
            .withCopyFileToContainer(MountableFile.forHostPath("db/init/01-schema.sql"),
                    "/docker-entrypoint-initdb.d/01-schema.sql");

    @DynamicPropertySource
    static void datasource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", OrderDatabaseIntegrationTests::url);
        registry.add("spring.datasource.username", MYSQL::getUsername);
        registry.add("spring.datasource.password", MYSQL::getPassword);
    }

    @Autowired
    private MockMvc mvc;

    @MockitoBean
    private UserClient userClient;

    @MockitoBean
    private ProductClient productClient;

    private final UUID clientId = UUID.randomUUID();
    private final UUID productId = UUID.randomUUID();

    @BeforeEach
    void setUp() throws SQLException {
        try (Connection root = root(); Statement sql = root.createStatement()) {
            sql.execute("DELETE FROM order_items");
            sql.execute("DELETE FROM orders");
            sql.execute("DELETE FROM users_ref");
            sql.execute("DELETE FROM products_ref");
        }
        given(userClient.me(eq(CLIENT_TOKEN)))
                .willReturn(new AuthUserResponse(clientId, "mgomez", "m@x.com", List.of("CLIENTE")));
        given(userClient.findById(clientId)).willReturn(new UserSnapshot(clientId, "mgomez", true));
        givenProduct("Teclado mecánico");
    }

    // ---------------- creación válida ----------------

    @Test
    void validOrderPersistsOrderItemsAndReferencesWithServerPrice() throws Exception {
        create(CLIENT_TOKEN, "{\"items\":[{\"productId\":\"" + productId + "\",\"quantity\":2}]}")
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.total").value(51.00));

        assertThat(count("orders")).isEqualTo(1);
        assertThat(count("order_items")).isEqualTo(1);
        assertThat(count("users_ref")).isEqualTo(1);
        assertThat(count("products_ref")).isEqualTo(1);
        //precio unitario conservado al momento de la compra, calculado en el servidor
        assertThat(scalar("SELECT CONCAT(unit_price, '|', quantity, '|', subtotal) FROM order_items"))
                .isEqualTo("25.50|2|51.00");
    }

    // ---------------- rechazos: la base queda intacta ----------------

    @Test
    void missingTokenIs401AndDatabaseUnchanged() throws Exception {
        mvc.perform(post("/api/v1/orders").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"items\":[{\"productId\":\"" + productId + "\",\"quantity\":1}]}"))
                .andExpect(status().isUnauthorized());
        assertDatabaseEmpty();
    }

    @Test
    void invalidDataIs400AndDatabaseUnchanged() throws Exception {
        create(CLIENT_TOKEN, "{\"items\":[{\"productId\":\"" + productId + "\",\"quantity\":0}]}")
                .andExpect(status().isBadRequest());
        create(CLIENT_TOKEN, "{\"items\":[]}")
                .andExpect(status().isBadRequest());
        assertDatabaseEmpty();
        verify(productClient, never()).reserve(any(UUID.class), anyList());
    }

    // ---------------- reversión de la transacción ----------------

    @Test
    void failureInsideTransactionRollsBackOrderItemsAndReferencesAndReleasesStock() throws Exception {
        //el nombre excede VARCHAR(150) de order_items: MySQL rechaza el INSERT del ítem DESPUÉS de haber
        //registrado users_ref/products_ref e insertado la orden en la misma transacción
        givenProduct("X".repeat(151));

        create(CLIENT_TOKEN, "{\"items\":[{\"productId\":\"" + productId + "\",\"quantity\":1}]}")
                .andExpect(result -> assertThat(result.getResponse().getStatus()).isBetween(400, 499));

        //sin registros parciales: ni orden, ni ítems, ni referencias
        assertDatabaseEmpty();
        assertThat(count("users_ref")).isZero();
        assertThat(count("products_ref")).isZero();
        //compensación: el stock reservado en Product Service se devuelve
        verify(productClient).release(any(UUID.class), anyList());
    }

    // ---------------- restricciones aplicadas directamente en la base ----------------

    @Test
    void databaseRejectsDirectInsertsThatBreakIntegrity() throws SQLException {
        String orderId = UUID.randomUUID().toString();
        String product = productId.toString();
        try (Connection app = app(); Statement sql = app.createStatement()) {
            //trigger trg_orders_bi: usuario inexistente en users_ref
            assertThatThrownBy(() -> sql.execute(insertOrder(orderId, clientId.toString())))
                    .isInstanceOf(SQLException.class).hasMessageContaining("Usuario inexistente o inactivo");

            sql.execute("CALL sp_registrar_usuario_ref('" + clientId + "', 'mgomez', TRUE)");
            sql.execute("CALL sp_registrar_producto_ref('" + product + "', 'SKU-9', TRUE)");
            sql.execute(insertOrder(orderId, clientId.toString()));

            //CHECK ck_items_quantity
            assertThatThrownBy(() -> sql.execute(insertItem(orderId, product, "25.50", 0, "0.00")))
                    .isInstanceOf(SQLException.class).hasMessageContaining("ck_items_quantity");
            //CHECK ck_items_subtotal (subtotal manipulado)
            assertThatThrownBy(() -> sql.execute(insertItem(orderId, product, "25.50", 2, "0.01")))
                    .isInstanceOf(SQLException.class).hasMessageContaining("ck_items_subtotal");
            //CHECK ck_items_unit_price
            assertThatThrownBy(() -> sql.execute(insertItem(orderId, product, "0.00", 1, "0.00")))
                    .isInstanceOf(SQLException.class).hasMessageContaining("ck_items_unit_price");
            //FK fk_items_order: ítem huérfano
            assertThatThrownBy(() -> sql.execute(insertItem(UUID.randomUUID().toString(), product, "25.50", 1, "25.50")))
                    .isInstanceOf(SQLException.class).hasMessageContaining("foreign key constraint fails");

            sql.execute(insertItem(orderId, product, "25.50", 1, "25.50"));
            //UNIQUE uq_order_item: el mismo producto dos veces en la orden
            assertThatThrownBy(() -> sql.execute(insertItem(orderId, product, "25.50", 1, "25.50")))
                    .isInstanceOf(SQLException.class).hasMessageContaining("uq_order_item");
            //trigger trg_orders_bu: salto de estado no permitido
            assertThatThrownBy(() -> sql.execute("UPDATE orders SET status = 'COMPLETED' WHERE id = '" + orderId + "'"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("Transicion de estado no permitida");

            //mínimo privilegio: order_app no borra ni cambia el esquema ni toca las tablas de referencia
            assertThatThrownBy(() -> sql.execute("DELETE FROM orders"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("denied");
            assertThatThrownBy(() -> sql.execute("DROP TABLE order_items"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("denied");
            assertThatThrownBy(() -> sql.execute("UPDATE users_ref SET estado = TRUE"))
                    .isInstanceOf(SQLException.class).hasMessageContaining("denied");
        }

        //estado final: solo la orden y el ítem válidos
        assertThat(count("orders")).isEqualTo(1);
        assertThat(count("order_items")).isEqualTo(1);
        assertThat(scalar("SELECT status FROM orders")).isEqualTo("PENDING");
    }

    // ---------------- utilidades ----------------

    private void givenProduct(String name) {
        given(productClient.findById(productId)).willReturn(new ProductSnapshot(productId, "SKU-9", name,
                new BigDecimal("25.50"), 10, true));
    }

    private org.springframework.test.web.servlet.ResultActions create(String token, String body) throws Exception {
        return mvc.perform(post("/api/v1/orders").header("Authorization", token)
                .contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private void assertDatabaseEmpty() throws SQLException {
        assertThat(count("orders")).isZero();
        assertThat(count("order_items")).isZero();
    }

    private static String insertOrder(String id, String userId) {
        return "INSERT INTO orders (id, user_id, status, total, version, created_at, updated_at) VALUES ('"
                + id + "', '" + userId + "', 'PENDING', 25.50, 0, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))";
    }

    private static String insertItem(String orderId, String productId, String price, int quantity, String subtotal) {
        return "INSERT INTO order_items (id, order_id, product_id, product_name, product_sku, unit_price, quantity,"
                + " subtotal) VALUES ('" + UUID.randomUUID() + "', '" + orderId + "', '" + productId
                + "', 'Teclado', 'SKU-9', " + price + ", " + quantity + ", " + subtotal + ")";
    }

    private static long count(String table) throws SQLException {
        return Long.parseLong(scalar("SELECT COUNT(*) FROM " + table));
    }

    private static String scalar(String query) throws SQLException {
        try (Connection root = root(); Statement sql = root.createStatement(); ResultSet rs = sql.executeQuery(query)) {
            rs.next();
            return rs.getString(1);
        }
    }

    private static String url() {
        String base = MYSQL.getJdbcUrl();
        return base + (base.contains("?") ? "&" : "?") + "allowPublicKeyRetrieval=true&useSSL=false";
    }

    //cuenta de la aplicación (mínimo privilegio)
    private static Connection app() throws SQLException {
        return DriverManager.getConnection(url(), MYSQL.getUsername(), MYSQL.getPassword());
    }

    //root solo para preparar y verificar el estado; nunca la usa la aplicación
    private static Connection root() throws SQLException {
        return DriverManager.getConnection(url(), "root", MYSQL.getPassword());
    }
}

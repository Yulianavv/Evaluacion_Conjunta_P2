package ec.edu.espe.order;

import ec.edu.espe.order.client.AuthUserResponse;
import ec.edu.espe.order.client.ProductClient;
import ec.edu.espe.order.client.ProductSnapshot;
import ec.edu.espe.order.client.StockException;
import ec.edu.espe.order.client.UserClient;
import ec.edu.espe.order.client.UserSnapshot;
import ec.edu.espe.order.entity.Order;
import ec.edu.espe.order.entity.OrderItem;
import ec.edu.espe.order.entity.OrderStatus;
import ec.edu.espe.order.exception.BussinessException;
import ec.edu.espe.order.repository.OrderRepository;
import ec.edu.espe.order.repository.ReferenceRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.sql.SQLException;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.everyItem;
import static org.hamcrest.Matchers.is;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.willThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {
        "services.internal-api-key=test-internal-api-key-0123456789abcdef",
        "services.reference-sync-enabled=false",
        "spring.jpa.hibernate.ddl-auto=create-drop"})
@AutoConfigureMockMvc
class OrderSecurityTests {

    private static final String CLIENT_TOKEN = "Bearer aaa.bbb.client";
    private static final String ADMIN_TOKEN = "Bearer aaa.bbb.admin";
    private static final String OPERATOR_TOKEN = "Bearer aaa.bbb.operator";
    private static final String BAD_TOKEN = "Bearer aaa.bbb.bad";

    @Autowired
    private MockMvc mvc;

    @Autowired
    private OrderRepository repository;

    @MockitoBean
    private UserClient userClient;

    @MockitoBean
    private ProductClient productClient;

    //los procedimientos almacenados solo existen en MySQL (db/init/01-schema.sql)
    @MockitoBean
    private ReferenceRegistry references;

    private final UUID clientId = UUID.randomUUID();
    private final UUID otherId = UUID.randomUUID();
    private final UUID operatorId = UUID.randomUUID();
    private final UUID productId = UUID.randomUUID();
    private UUID otherOrderId;
    private UUID operatorOrderId;

    @BeforeEach
    void setUp() {
        repository.deleteAll();
        save(clientId);
        otherOrderId = save(otherId).getId();
        operatorOrderId = save(operatorId).getId();
        given(userClient.me(eq(CLIENT_TOKEN)))
                .willReturn(new AuthUserResponse(clientId, "cliente", "c@x.com", List.of("cliente")));
        given(userClient.me(eq(ADMIN_TOKEN)))
                .willReturn(new AuthUserResponse(UUID.randomUUID(), "admin", "a@x.com", List.of("ADMIN")));
        given(userClient.me(eq(OPERATOR_TOKEN)))
                .willReturn(new AuthUserResponse(operatorId, "recaudador", "o@x.com", List.of("OPERADOR")));
        given(userClient.me(eq(BAD_TOKEN)))
                .willThrow(new BussinessException(HttpStatus.UNAUTHORIZED, "Token inválido o expirado"));
        given(userClient.findById(clientId)).willReturn(new UserSnapshot(clientId, "cliente", true));
        given(productClient.findById(productId)).willReturn(new ProductSnapshot(productId, "SKU-9", "Teclado",
                new BigDecimal("25.50"), 10, true));
    }

    @Test
    void healthIsPublic() throws Exception {
        mvc.perform(get("/health")).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("ok"));
    }

    @Test
    void noTokenIs401() throws Exception {
        mvc.perform(get("/api/v1/orders"))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string("WWW-Authenticate", "Bearer"))
                .andExpect(header().exists("X-Request-Id"))
                .andExpect(jsonPath("$.status").value(401));
    }

    @Test
    void rejectedTokenIs401() throws Exception {
        mvc.perform(get("/api/v1/orders").header("Authorization", BAD_TOKEN))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.message").value("Token inválido o expirado"));
    }

    @Test
    void clienteListsOnlyOwnOrders() throws Exception {
        mvc.perform(get("/api/v1/orders").header("Authorization", CLIENT_TOKEN))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content.length()").value(1))
                .andExpect(jsonPath("$.content[*].userId", everyItem(is(clientId.toString()))));
    }

    @Test
    void adminListsAllOrders() throws Exception {
        mvc.perform(get("/api/v1/orders").header("Authorization", ADMIN_TOKEN))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content.length()").value(3));
    }

    @Test
    void operadorListsAllOrders() throws Exception {
        mvc.perform(get("/api/v1/orders").header("Authorization", OPERATOR_TOKEN))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content.length()").value(3));
    }

    @Test
    void clienteReadingForeignOrderIs404() throws Exception {
        mvc.perform(get("/api/v1/orders/{id}", otherOrderId).header("Authorization", CLIENT_TOKEN))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.message").value("Orden no encontrada"));
    }

    @Test
    void adminReadsAnyOrder() throws Exception {
        mvc.perform(get("/api/v1/orders/{id}", otherOrderId).header("Authorization", ADMIN_TOKEN))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.userId").value(otherId.toString()));
    }

    @Test
    void sortByInternalFieldIs400() throws Exception {
        mvc.perform(get("/api/v1/orders").param("sort", "deletedAt").header("Authorization", CLIENT_TOKEN))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Campo de ordenamiento no permitido"));
    }

    // ---------------- creación: solo CLIENTE + reserva de stock ----------------

    @Test
    void adminCannotCreateOrder() throws Exception {
        createAs(ADMIN_TOKEN)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("Solo un CLIENTE puede crear órdenes"));
        verify(productClient, never()).reserve(any(), anyList());
    }

    @Test
    void operadorCannotCreateOrder() throws Exception {
        createAs(OPERATOR_TOKEN).andExpect(status().isForbidden());
    }

    @Test
    void clienteCreatesOrderReservingStockAndRegisteringReferences() throws Exception {
        long before = repository.count();
        createAs(CLIENT_TOKEN)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.userId").value(clientId.toString()))
                .andExpect(jsonPath("$.status").value("PENDING"))
                .andExpect(jsonPath("$.total").value(51.00))
                .andExpect(jsonPath("$.items[0].productSku").value("SKU-9"));
        assertThat(repository.count()).isEqualTo(before + 1);
        verify(productClient).reserve(any(UUID.class), anyList());
        verify(references).registerUser(eq(clientId), eq("cliente"), eq(true));
        verify(references).registerProduct(eq(productId), eq("SKU-9"), eq(true));
        verify(productClient, never()).release(any(), anyList());
    }

    @Test
    void insufficientStockOnReserveIs409AndNothingSaved() throws Exception {
        willThrow(new StockException(HttpStatus.CONFLICT, "Stock insuficiente", productId))
                .given(productClient).reserve(any(UUID.class), anyList());
        long before = repository.count();
        createAs(CLIENT_TOKEN)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("Stock insuficiente para el producto SKU-9"));
        assertThat(repository.count()).isEqualTo(before);
        verify(references, never()).registerUser(any(), anyString(), anyBoolean());
    }

    @Test
    void unavailableProductOnReserveIs422() throws Exception {
        willThrow(new StockException(HttpStatus.UNPROCESSABLE_ENTITY, "Producto no disponible", productId))
                .given(productClient).reserve(any(UUID.class), anyList());
        createAs(CLIENT_TOKEN).andExpect(status().isUnprocessableEntity());
    }

    @Test
    void productServiceDownOnReserveIs503AndCompensates() throws Exception {
        willThrow(new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "Product Service no disponible"))
                .given(productClient).reserve(any(UUID.class), anyList());
        long before = repository.count();
        createAs(CLIENT_TOKEN).andExpect(status().isServiceUnavailable());
        assertThat(repository.count()).isEqualTo(before);
        verify(productClient).release(any(UUID.class), anyList());
    }

    @Test
    void persistenceFailureAfterReserveReleasesStockAndMapsDbValidationTo422() throws Exception {
        //simula el SIGNAL del trigger/procedimiento de MySQL (usuario inexistente o inactivo)
        willThrow(new DataIntegrityViolationException("rechazado",
                new SQLException("Usuario inexistente o inactivo", "45000", 1644)))
                .given(references).registerUser(any(), anyString(), anyBoolean());
        long before = repository.count();
        createAs(CLIENT_TOKEN)
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.message").value("Referencia inválida (validación en base de datos)"));
        assertThat(repository.count()).isEqualTo(before);
        verify(productClient).reserve(any(UUID.class), anyList());
        verify(productClient).release(any(UUID.class), anyList());
    }

    // ---------------- cambio de estado: solo OPERADOR, separación de funciones ----------------

    @Test
    void operadorChangesStatusOfForeignOrder() throws Exception {
        changeStatus(OPERATOR_TOKEN, otherOrderId, "CONFIRMED", 0)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CONFIRMED"))
                .andExpect(jsonPath("$.version").value(1));
        assertThat(repository.findById(otherOrderId).orElseThrow().getStatus()).isEqualTo(OrderStatus.CONFIRMED);
        verify(productClient, never()).release(any(), anyList());
    }

    @Test
    void operadorCannotChangeOwnOrder() throws Exception {
        changeStatus(OPERATOR_TOKEN, operatorOrderId, "CONFIRMED", 0)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message")
                        .value("Separación de funciones: no puede cambiar el estado de una orden propia"));
        assertThat(repository.findById(operatorOrderId).orElseThrow().getStatus()).isEqualTo(OrderStatus.PENDING);
    }

    @Test
    void clienteCannotChangeStatus() throws Exception {
        changeStatus(CLIENT_TOKEN, otherOrderId, "CONFIRMED", 0).andExpect(status().isForbidden());
    }

    @Test
    void adminCannotChangeStatus() throws Exception {
        changeStatus(ADMIN_TOKEN, otherOrderId, "CONFIRMED", 0).andExpect(status().isForbidden());
    }

    @Test
    void invalidTransitionIs409() throws Exception {
        changeStatus(OPERATOR_TOKEN, otherOrderId, "COMPLETED", 0)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("Transición de estado no permitida: PENDING -> COMPLETED"));
    }

    @Test
    void terminalStateCannotChange() throws Exception {
        changeStatus(OPERATOR_TOKEN, otherOrderId, "CANCELLED", 0).andExpect(status().isOk());
        changeStatus(OPERATOR_TOKEN, otherOrderId, "CONFIRMED", 1).andExpect(status().isConflict());
    }

    @Test
    void staleVersionIs409() throws Exception {
        changeStatus(OPERATOR_TOKEN, otherOrderId, "CONFIRMED", 5)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("La orden fue modificada por otra operación"));
    }

    @Test
    void cancelReleasesStock() throws Exception {
        changeStatus(OPERATOR_TOKEN, otherOrderId, "CANCELLED", 0)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CANCELLED"));
        verify(productClient).release(eq(otherOrderId), anyList());
    }

    @Test
    void cancelWhenReleaseFailsIs503AndKeepsStatus() throws Exception {
        willThrow(new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "Product Service no disponible"))
                .given(productClient).release(eq(otherOrderId), anyList());
        changeStatus(OPERATOR_TOKEN, otherOrderId, "CANCELLED", 0).andExpect(status().isServiceUnavailable());
        Order order = repository.findById(otherOrderId).orElseThrow();
        assertThat(order.getStatus()).isEqualTo(OrderStatus.PENDING);
        assertThat(order.getVersion()).isZero();
    }

    @Test
    void missingVersionIs400() throws Exception {
        mvc.perform(patch("/api/v1/orders/{id}/status", otherOrderId).header("Authorization", OPERATOR_TOKEN)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"status\":\"CONFIRMED\"}"))
                .andExpect(status().isBadRequest());
    }

    private org.springframework.test.web.servlet.ResultActions createAs(String token) throws Exception {
        return mvc.perform(post("/api/v1/orders").header("Authorization", token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"observations\":\"test\",\"items\":[{\"productId\":\"" + productId
                        + "\",\"quantity\":2}]}"));
    }

    private org.springframework.test.web.servlet.ResultActions changeStatus(String token, UUID id, String target,
                                                                            int version) throws Exception {
        return mvc.perform(patch("/api/v1/orders/{id}/status", id).header("Authorization", token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"" + target + "\",\"version\":" + version + "}"));
    }

    private Order save(UUID userId) {
        Order order = new Order();
        order.setId(UUID.randomUUID());
        order.setUserId(userId);
        OrderItem item = new OrderItem();
        item.setProductId(UUID.randomUUID());
        item.setProductName("Producto");
        item.setProductSku("SKU-1");
        item.setUnitPrice(new BigDecimal("10.00"));
        item.setQuantity(1);
        item.setSubtotal(new BigDecimal("10.00"));
        order.addItem(item);
        order.setTotal(new BigDecimal("10.00"));
        return repository.save(order);
    }
}

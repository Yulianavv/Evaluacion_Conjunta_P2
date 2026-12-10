package ec.edu.espe.order.service.impl;

import ec.edu.espe.order.client.ProductClient;
import ec.edu.espe.order.client.ProductSnapshot;
import ec.edu.espe.order.client.StockException;
import ec.edu.espe.order.client.StockItem;
import ec.edu.espe.order.client.UserClient;
import ec.edu.espe.order.client.UserSnapshot;
import ec.edu.espe.order.dto.*;
import ec.edu.espe.order.entity.Order;
import ec.edu.espe.order.entity.OrderItem;
import ec.edu.espe.order.entity.OrderStatus;
import ec.edu.espe.order.exception.BussinessException;
import ec.edu.espe.order.repository.OrderRepository;
import ec.edu.espe.order.repository.ReferenceRegistry;

import static ec.edu.espe.order.repository.ReferenceLabels.label;
import ec.edu.espe.order.service.OrderService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.http.HttpStatus;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class OrderServiceImpl implements OrderService {

    private static final BigDecimal MAX_AMOUNT = new BigDecimal("999999999999.99");
    //órdenes PENDING simultáneas por cliente
    private static final int MAX_PENDING_ORDERS = 5;

    private final OrderRepository repository;
    private final UserClient userClient;
    private final ProductClient productClient;
    private final ReferenceRegistry references;
    private final TransactionTemplate transactionTemplate;

    //sin @Transactional: las llamadas HTTP no deben retener una conexión a MySQL;
    //la transacción solo envuelve el registro de referencias + insert de la orden y sus ítems (cascade)
    @Override
    public OrderResponse create(UUID userId, CreateOrderRequest request) {

        validateDistinctProducts(request.getItems());

        //userId proviene del token validado, nunca del body (CWE-472)
        UserSnapshot user = requireActiveUser(userId);

        //órdenes PENDING reservan stock real: un límite por cliente evita bloquear el inventario (CWE-770)
        if (repository.countByUserIdAndStatusAndDeletedAtIsNull(user.id(), OrderStatus.PENDING) >= MAX_PENDING_ORDERS) {
            throw new BussinessException(HttpStatus.TOO_MANY_REQUESTS,
                    "Límite de órdenes pendientes alcanzado (" + MAX_PENDING_ORDERS + ")");
        }

        Order order = new Order();
        //id asignado aquí: Product Service usa order_id como clave de idempotencia de la reserva
        order.setId(UUID.randomUUID());
        order.setUserId(user.id());
        order.setObservations(request.getObservations());

        Map<UUID, ProductSnapshot> products = new LinkedHashMap<>();
        for (CreateOrderItemRequest item : request.getItems()) {
            ProductSnapshot product = requireAvailableProduct(item);
            products.put(item.getProductId(), product);
            order.addItem(newItem(item, product));
        }

        recalculate(order);

        //descuento real de stock de toda la orden en una sola llamada
        reserveStock(order, products);

        Order savedOrder;
        try {
            savedOrder = transactionTemplate.execute(status -> {
                //la API interna ya confirmó usuario y productos: se registran en las tablas de referencia
                //para que las FK/triggers de MySQL validen la orden (segunda capa en la BBDD)
                references.registerUser(user.id(), label(user.username(), user.id()), true);
                products.forEach((id, product) -> references.registerProduct(id, label(product.sku(), id), true));
                return repository.saveAndFlush(order);
            });
        } catch (RuntimeException exception) {
            //compensación: la orden no se guardó, se devuelve el stock reservado
            releaseQuietly(order);
            throw exception;
        }

        return toResponse(Objects.requireNonNull(savedOrder));
    }

    @Override
    @Transactional(readOnly = true)
    public Page<OrderResponse> findAll(Pageable pageable) {
        return repository.findByDeletedAtIsNull(pageable).map(this::toResponse);
    }

    @Override
    @Transactional(readOnly = true)
    public Page<OrderResponse> findByUser(UUID userId, Pageable pageable) {
        return repository.findByUserIdAndDeletedAtIsNull(userId, pageable).map(this::toResponse);
    }

    @Override
    @Transactional(readOnly = true)
    public OrderResponse findById(UUID id) {
        return toResponse(requireOrder(id));
    }

    @Override
    public OrderResponse replace(UUID id, ReplaceOrderRequest request) {
        throw notAvailable();
    }

    //autorización (solo OPERADOR) y separación de funciones se validan en el controlador
    //la cancelación libera stock dentro de la transacción: si Product Service falla se hace rollback
    //y la orden conserva su estado (503); el UPDATE con versión bloquea la fila mientras tanto
    @Override
    public OrderResponse changeStatus(UUID id, UpdateOrderStatusRequest request) {
        return transactionTemplate.execute(status -> {
            Order order = requireOrder(id);
            if (!Objects.equals(order.getVersion(), request.getVersion())) {
                throw new ObjectOptimisticLockingFailureException(Order.class, id);
            }
            OrderStatus from = order.getStatus();
            OrderStatus to = request.getStatus();
            if (!from.canTransitionTo(to)) {
                throw new BussinessException(HttpStatus.CONFLICT,
                        "Transición de estado no permitida: " + from + " -> " + to);
            }
            order.setStatus(to);
            order.touch();
            Order saved = repository.saveAndFlush(order);
            if (to == OrderStatus.CANCELLED) {
                productClient.release(order.getId(), stockItems(order));
            }
            return toResponse(saved);
        });
    }

    @Override
    public OrderResponse addItem(UUID orderId, CreateOrderItemRequest request) {
        throw notAvailable();
    }

    @Override
    public OrderResponse changeItemQuantity(UUID orderId, UUID itemId, UpdateItemQuantityRequest request) {
        throw notAvailable();
    }

    @Override
    public OrderResponse removeItem(UUID orderId, UUID itemId) {
        throw notAvailable();
    }

    @Override
    public void softDelete(UUID id) {
        throw notAvailable();
    }

    //operaciones no expuestas: fallar explícitamente en vez de devolver null
    private BussinessException notAvailable() {
        return new BussinessException(HttpStatus.NOT_IMPLEMENTED, "Operación no disponible");
    }


    //FUNCIONES AUXILIARES
    private Order requireOrder(UUID id) {
        return repository.findByIdAndDeletedAtIsNull(id)
                .orElseThrow(() -> new BussinessException(HttpStatus.NOT_FOUND, "Orden no encontrada"));
    }

    private OrderItem requireItem(Order order, UUID itemId) {
        return order.getItems().stream().filter(i -> itemId.equals(i.getId())).findFirst()
                .orElseThrow(() -> new BussinessException(HttpStatus.NOT_FOUND,
                        "El ítem no pertenece a la orden"));
    }

    private void requirePending(Order order) {
        if (order.getStatus() != OrderStatus.PENDING) {
            throw new BussinessException(HttpStatus.CONFLICT, "Solo se permiten cambios en órdenes PENDING");
        }
    }

    private void validateDistinctProducts(List<CreateOrderItemRequest> inputs) {
        Set<UUID> seen = new HashSet<>();
        for (CreateOrderItemRequest input : inputs) {
            if (!seen.add(input.getProductId())) {
                throw new BussinessException(HttpStatus.CONFLICT,
                        "No se puede repetir productId dentro de una orden; aumente quantity");
            }
        }
    }

    //User Service: el usuario debe existir y estar activo
    private UserSnapshot requireActiveUser(UUID userId) {
        UserSnapshot user = userClient.findById(userId);
        if (!Boolean.TRUE.equals(user.estado())) {
            throw new BussinessException(HttpStatus.UNPROCESSABLE_ENTITY, "El usuario no está activo");
        }
        return user;
    }

    //Product Service: el producto debe existir y estar activo; el chequeo de stock aquí es solo un
    //fail-fast, la garantía real es la reserva atómica en Product Service (reserveStock)
    private ProductSnapshot requireAvailableProduct(CreateOrderItemRequest input) {
        ProductSnapshot product = productClient.findById(input.getProductId());
        if (!Boolean.TRUE.equals(product.estado())) {
            throw new BussinessException(HttpStatus.UNPROCESSABLE_ENTITY,
                    "El producto " + product.sku() + " no está disponible");
        }
        if (product.precioVenta() == null || product.stock() == null) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "Product Service no disponible");
        }
        if (product.stock() < input.getQuantity()) {
            throw new BussinessException(HttpStatus.CONFLICT,
                    "Stock insuficiente para el producto " + product.sku());
        }
        return product;
    }

    //409 -> stock insuficiente, 422 -> no disponible; 503/timeout -> se libera por si la reserva
    //llegó a aplicarse (release es idempotente y solo devuelve lo reservado por esta orden)
    private void reserveStock(Order order, Map<UUID, ProductSnapshot> products) {
        try {
            productClient.reserve(order.getId(), stockItems(order));
        } catch (StockException exception) {
            String product = productLabel(exception.getProductId(), products);
            if (exception.getStatus() == HttpStatus.CONFLICT) {
                throw new BussinessException(HttpStatus.CONFLICT, "Stock insuficiente para el producto " + product);
            }
            throw new BussinessException(HttpStatus.UNPROCESSABLE_ENTITY, "Producto no disponible: " + product);
        } catch (BussinessException exception) {
            releaseQuietly(order);
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "Product Service no disponible");
        }
    }

    private void releaseQuietly(Order order) {
        try {
            productClient.release(order.getId(), stockItems(order));
        } catch (RuntimeException exception) {
            //queda reservado: release es idempotente y puede reintentarse con el mismo order_id
            log.error("No se pudo liberar el stock reservado de la orden {}", order.getId());
        }
    }

    private List<StockItem> stockItems(Order order) {
        return order.getItems().stream()
                .map(i -> new StockItem(i.getProductId(), i.getQuantity()))
                .toList();
    }

    private String productLabel(UUID productId, Map<UUID, ProductSnapshot> products) {
        if (productId == null) {
            return "solicitado";
        }
        ProductSnapshot product = products.get(productId);
        return product != null && product.sku() != null ? product.sku() : productId.toString();
    }

    private OrderItem newItem(CreateOrderItemRequest input, ProductSnapshot product) {
        OrderItem item = new OrderItem();
        item.setProductId(input.getProductId());
        copyInputToItem(input, product, item);
        return item;
    }

    //snapshot: nombre, SKU y precio vigentes en Product Service al crear la orden
    private void copyInputToItem(CreateOrderItemRequest input, ProductSnapshot product, OrderItem item) {
        item.setProductName(product.nombre());
        item.setProductSku(product.sku());
        item.setUnitPrice(product.precioVenta().setScale(2, RoundingMode.UNNECESSARY));
        item.setQuantity(input.getQuantity());
        item.setSubtotal(calculateLine(item.getUnitPrice(), item.getQuantity()));
    }

    private BigDecimal calculateLine(BigDecimal price, int quantity) {
        BigDecimal subtotal = price.multiply(BigDecimal.valueOf(quantity)).setScale(2, RoundingMode.UNNECESSARY);
        checkAmount(subtotal);
        return subtotal;
    }

    private void recalculate(Order order) {
        BigDecimal total = order.getItems().stream()
                .map(OrderItem::getSubtotal)
                .reduce(BigDecimal.ZERO, BigDecimal::add)
                .setScale(2, RoundingMode.UNNECESSARY);
        checkAmount(total);
        order.setTotal(total);
        order.touch();
    }

    private void checkAmount(BigDecimal amount) {
        if (amount.compareTo(MAX_AMOUNT) > 0) {
            throw new BussinessException(HttpStatus.UNPROCESSABLE_ENTITY,
                    "El monto excede el máximo permitido DECIMAL(14,2)");
        }
    }

    //mapper
    private OrderResponse toResponse(Order order) {
        List<OrderItemResponse> items = order.getItems().stream()
                .map(i -> OrderItemResponse.builder()
                        .id(i.getId())
                        .productId(i.getProductId())
                        .productSku(i.getProductSku())
                        .productName(i.getProductName())
                        .unitPrice(i.getUnitPrice())
                        .quantity(i.getQuantity())
                        .subtotal(i.getSubtotal())
                        .build())
                .toList();
        return OrderResponse.builder()
                .id(order.getId())
                .userId(order.getUserId())
                .status(order.getStatus())
                .observations(order.getObservations())
                .total(order.getTotal())
                .version(order.getVersion())
                .createdAt(order.getCreatedAt())
                .updatedAt(order.getUpdatedAt())
                .items(items)
                .build();
    }

}

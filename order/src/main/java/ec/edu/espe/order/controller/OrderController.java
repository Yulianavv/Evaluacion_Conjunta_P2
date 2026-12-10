package ec.edu.espe.order.controller;

import ec.edu.espe.order.audit.AuditLogger;
import ec.edu.espe.order.dto.CreateOrderRequest;
import ec.edu.espe.order.dto.OrderItemResponse;
import ec.edu.espe.order.dto.OrderResponse;
import ec.edu.espe.order.dto.UpdateOrderStatusRequest;
import ec.edu.espe.order.exception.BussinessException;
import ec.edu.espe.order.security.AuthenticatedUser;
import ec.edu.espe.order.security.Roles;
import ec.edu.espe.order.service.OrderService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

import java.util.Map;
import java.util.Set;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/orders")
@RequiredArgsConstructor
public class OrderController {

    //whitelist de ordenamiento: evita sort por campos internos (deletedAt, version...)
    private static final Set<String> SORTABLE = Set.of("createdAt", "total", "status");

    private final OrderService service;
    private final AuditLogger audit;

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public OrderResponse create(@Valid @RequestBody CreateOrderRequest request, AuthenticatedUser user,
                                HttpServletRequest http) {
        requireKnownRole(user, http);
        //solo un CLIENTE compra; ADMIN, OPERADOR, VENDEDOR... reciben 403 (deny by default)
        if (!user.hasRole(Roles.CLIENTE)) {
            audit.failure(http, "order.access_denied", null, Map.of("reason", "role_not_allowed",
                    "required", Roles.CLIENTE, "method", http.getMethod(), "path", http.getRequestURI()));
            throw new BussinessException(HttpStatus.FORBIDDEN, "Solo un CLIENTE puede crear órdenes");
        }
        //los fallos de creación se auditan en ApiExceptionHandler
        OrderResponse order = service.create(user.userId(), request);
        audit.success(http, "order.create", order.getId(), Map.of(
                "total", order.getTotal(),
                "itemCount", order.getItems().size(),
                "productIds", order.getItems().stream().map(OrderItemResponse::getProductId).toList()));
        return order;
    }

    //ADMIN/OPERADOR ven todas; el resto solo las propias
    @GetMapping
    public Page<OrderResponse> findAll(@ParameterObject @PageableDefault(size = 20, sort = "createdAt",
            direction = Sort.Direction.DESC) Pageable pageable, AuthenticatedUser user, HttpServletRequest http) {
        requireKnownRole(user, http);
        validateSort(pageable);
        boolean all = user.isPrivileged();
        Page<OrderResponse> page = all ? service.findAll(pageable) : service.findByUser(user.userId(), pageable);
        audit.success(http, "order.list", null, Map.of(
                "scope", all ? "all" : "own",
                "page", pageable.getPageNumber(),
                "size", pageable.getPageSize(),
                "returned", page.getNumberOfElements()));
        return page;
    }

    @GetMapping("/{id}")
    public OrderResponse findById(@PathVariable UUID id, AuthenticatedUser user, HttpServletRequest http) {
        requireKnownRole(user, http);
        OrderResponse order;
        try {
            order = service.findById(id);
        } catch (BussinessException exception) {
            audit.failure(http, "order.read", id, Map.of("reason", "not_found"));
            throw exception;
        }
        //IDOR: orden ajena responde igual que inexistente (sin enumeración) y se audita
        if (!user.isPrivileged() && !user.userId().equals(order.getUserId())) {
            audit.failure(http, "order.access_denied", id, Map.of("reason", "not_owner"));
            throw new BussinessException(HttpStatus.NOT_FOUND, "Orden no encontrada");
        }
        audit.success(http, "order.read", id, Map.of());
        return order;
    }

    //solo OPERADOR (recaudador) cambia el estado; nunca de una orden propia (separación de funciones, CWE-269)
    @PatchMapping("/{id}/status")
    public OrderResponse changeStatus(@PathVariable UUID id, @Valid @RequestBody UpdateOrderStatusRequest request,
                                      AuthenticatedUser user, HttpServletRequest http) {
        requireKnownRole(user, http);
        if (!user.hasRole(Roles.OPERADOR)) {
            audit.failure(http, "order.access_denied", id, Map.of("reason", "role_not_allowed",
                    "required", Roles.OPERADOR, "method", http.getMethod(), "path", http.getRequestURI()));
            throw new BussinessException(HttpStatus.FORBIDDEN,
                    "Solo un OPERADOR puede cambiar el estado de una orden");
        }
        OrderResponse current;
        try {
            current = service.findById(id);
        } catch (BussinessException exception) {
            audit.failure(http, "order.status_change", id, Map.of("reason", "not_found"));
            throw exception;
        }
        if (user.userId().equals(current.getUserId())) {
            audit.failure(http, "order.sod_violation", id, Map.of("reason", "operator_owns_order",
                    "from", current.getStatus(), "to", request.getStatus()));
            throw new BussinessException(HttpStatus.FORBIDDEN,
                    "Separación de funciones: no puede cambiar el estado de una orden propia");
        }
        OrderResponse updated;
        try {
            updated = service.changeStatus(id, request);
        } catch (RuntimeException exception) {
            audit.failure(http, "order.status_change", id, Map.of(
                    "from", current.getStatus(),
                    "to", request.getStatus(),
                    "reason", exception instanceof BussinessException business
                            ? business.getMessage() : exception.getClass().getSimpleName()));
            throw exception;
        }
        audit.success(http, "order.status_change", id, Map.of(
                "from", current.getStatus(),
                "to", updated.getStatus(),
                "version", updated.getVersion()));
        return updated;
    }

    //deny by default: sin un rol conocido no hay acceso
    private void requireKnownRole(AuthenticatedUser user, HttpServletRequest http) {
        if (!user.hasAnyRole(Roles.KNOWN)) {
            audit.failure(http, "order.access_denied", null, Map.of("reason", "no_role",
                    "method", http.getMethod(), "path", http.getRequestURI()));
            throw new BussinessException(HttpStatus.FORBIDDEN, "No tiene permisos para esta operación");
        }
    }

    private void validateSort(Pageable pageable) {
        for (Sort.Order order : pageable.getSort()) {
            if (!SORTABLE.contains(order.getProperty())) {
                throw new BussinessException(HttpStatus.BAD_REQUEST, "Campo de ordenamiento no permitido");
            }
        }
    }
}

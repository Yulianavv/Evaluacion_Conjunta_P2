package ec.edu.espe.order.sync;

import ec.edu.espe.order.audit.AuditLogger;
import ec.edu.espe.order.client.ProductClient;
import ec.edu.espe.order.client.ProductReference;
import ec.edu.espe.order.client.ReferencePage;
import ec.edu.espe.order.client.UserClient;
import ec.edu.espe.order.client.UserReference;
import ec.edu.espe.order.repository.ReferenceRegistry;
import ec.edu.espe.order.security.RequestIdFilter;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.MDC;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.DataAccessException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.IntFunction;

import static ec.edu.espe.order.repository.ReferenceLabels.label;

//réplica de TODOS los usuarios y productos (existencia + estado) en users_ref / products_ref,
//para que las FK y triggers de order_db validen cualquier id, no solo los que ya tienen órdenes.
//Usa la API interna (clave interna) y los procedimientos almacenados: order_app sigue sin acceso
//directo a las tablas *_ref. Si un servicio no responde se registra WARN y se reintenta en el
//siguiente ciclo; nunca detiene la aplicación.
@Slf4j
@Component
@RequiredArgsConstructor
@ConditionalOnProperty(name = "services.reference-sync-enabled", havingValue = "true", matchIfMissing = true)
public class ReferenceSyncJob {

    //límite máximo aceptado por /internal/users y /internal/products
    static final int PAGE_SIZE = 500;
    //corte de seguridad ante respuestas inconsistentes (500 x 2000 = 1M de filas)
    static final int MAX_PAGES = 2000;

    private final UserClient userClient;
    private final ProductClient productClient;
    private final ReferenceRegistry references;
    private final TransactionTemplate transactionTemplate;
    private final AuditLogger audit;

    @Scheduled(initialDelayString = "${services.reference-sync-initial-delay:5s}",
            fixedDelayString = "${services.reference-sync-interval:30s}")
    public void synchronize() {
        //id de correlación propio por ciclo (se propaga como X-Request-Id)
        MDC.put(RequestIdFilter.MDC_KEY, "ref-sync-" + UUID.randomUUID());
        try {
            SyncResult users = sync("users", page -> userClient.listReferences(page, PAGE_SIZE), this::registerUser);
            SyncResult products = sync("products", page -> productClient.listReferences(page, PAGE_SIZE),
                    this::registerProduct);

            Map<String, Object> details = new LinkedHashMap<>();
            details.put("users", users.toMap());
            details.put("products", products.toMap());
            audit.system("reference.sync", "reference", details, users.ok() && products.ok());
        } catch (RuntimeException exception) {
            //nunca propagar: el planificador seguiría, pero se deja constancia sin datos sensibles
            log.warn("Sincronización de referencias fallida: {}", exception.getClass().getSimpleName());
        } finally {
            MDC.remove(RequestIdFilter.MDC_KEY);
        }
    }

    //recorre todas las páginas; una transacción por página
    private <T> SyncResult sync(String source, IntFunction<ReferencePage<T>> fetch, Consumer<T> register) {
        SyncResult result = new SyncResult();
        try {
            for (int page = 1; page <= MAX_PAGES; page++) {
                ReferencePage<T> current = fetch.apply(page);
                List<T> items = current.items();
                if (items.isEmpty()) {
                    break;
                }
                transactionTemplate.executeWithoutResult(status -> items.forEach(item -> {
                    try {
                        register.accept(item);
                        result.synced++;
                    } catch (DataAccessException | IllegalArgumentException exception) {
                        //fila rechazada por el procedimiento (id/datos inválidos): se omite, el resto continúa
                        result.rejected++;
                    }
                }));
                result.total = current.total();
                if ((long) page * PAGE_SIZE >= current.total()) {
                    break;
                }
            }
        } catch (RuntimeException exception) {
            //servicio caído, timeout o error de BBDD: se reintenta en el siguiente ciclo
            result.failed = true;
            log.warn("Sincronización de referencias ({}) incompleta, se reintentará: {}",
                    source, exception.getMessage());
        }
        if (result.rejected > 0) {
            log.warn("Sincronización de referencias ({}): {} filas rechazadas", source, result.rejected);
        }
        return result;
    }

    private void registerUser(UserReference user) {
        if (user == null || user.id() == null) {
            throw new IllegalArgumentException("referencia sin id");
        }
        references.registerUser(user.id(), label(user.username(), user.id()), Boolean.TRUE.equals(user.estado()));
    }

    private void registerProduct(ProductReference product) {
        if (product == null || product.id() == null) {
            throw new IllegalArgumentException("referencia sin id");
        }
        references.registerProduct(product.id(), label(product.sku(), product.id()),
                Boolean.TRUE.equals(product.estado()));
    }

    private static final class SyncResult {
        private long synced;
        private long rejected;
        private long total;
        private boolean failed;

        boolean ok() {
            return !failed && rejected == 0;
        }

        Map<String, Object> toMap() {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("total", total);
            map.put("synced", synced);
            map.put("rejected", rejected);
            map.put("completed", !failed);
            return map;
        }
    }
}

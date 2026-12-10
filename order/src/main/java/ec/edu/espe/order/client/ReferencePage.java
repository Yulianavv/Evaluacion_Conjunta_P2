package ec.edu.espe.order.client;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.util.List;

//página de GET /api/v1/internal/users y /api/v1/internal/products (sincronización de referencias)
@JsonIgnoreProperties(ignoreUnknown = true)
public record ReferencePage<T>(List<T> items, Long total, Integer page, Integer limit) {
}

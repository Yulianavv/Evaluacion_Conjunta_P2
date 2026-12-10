package ec.edu.espe.order.client;

import ec.edu.espe.order.exception.BussinessException;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.json.JsonMapper;

import java.util.List;
import java.util.UUID;

//GET /api/v1/internal/products[/{id}] y POST /api/v1/internal/products/stock/{reserve|release} en Product Service
@Component
public class ProductClient {

    private static final String UNAVAILABLE = "Product Service no disponible";
    //límite al leer el cuerpo de error (no confiable)
    private static final int MAX_ERROR_BODY = 4096;

    private final RestClient restClient;
    private final JsonMapper jsonMapper;

    public ProductClient(@Qualifier("productServiceRestClient") RestClient restClient, JsonMapper jsonMapper) {
        this.restClient = restClient;
        this.jsonMapper = jsonMapper;
    }

    public ProductSnapshot findById(UUID id) {
        ProductSnapshot product;
        try {
            product = restClient.get()
                    .uri("/api/v1/internal/products/{id}", id)
                    .retrieve()
                    .onStatus(status -> status.value() == 404 || status.value() == 422, (request, response) -> {
                        throw new BussinessException(HttpStatus.UNPROCESSABLE_ENTITY,
                                "El producto " + id + " no existe");
                    })
                    .body(ProductSnapshot.class);
        } catch (BussinessException exception) {
            throw exception;
        } catch (RestClientException exception) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, UNAVAILABLE);
        }
        if (product == null) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, UNAVAILABLE);
        }
        return product;
    }

    //GET /api/v1/internal/products?page=&limit= : todos los productos (id, sku, estado) para products_ref
    public ReferencePage<ProductReference> listReferences(int page, int limit) {
        ReferencePage<ProductReference> result;
        try {
            result = restClient.get()
                    .uri("/api/v1/internal/products?page={page}&limit={limit}", page, limit)
                    .retrieve()
                    .body(new ParameterizedTypeReference<ReferencePage<ProductReference>>() { });
        } catch (RestClientException exception) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, UNAVAILABLE);
        }
        if (result == null || result.items() == null || result.total() == null) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, UNAVAILABLE);
        }
        return result;
    }

    //descuenta stock de toda la orden de forma atómica en Product Service (idempotente por order_id)
    //409 -> stock insuficiente, 422 -> producto no disponible, otro error o timeout -> 503
    public void reserve(UUID orderId, List<StockItem> items) {
        try {
            restClient.post()
                    .uri("/api/v1/internal/products/stock/reserve")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(new StockRequest(orderId, items))
                    .retrieve()
                    .onStatus(status -> status.value() == 409, (request, response) -> {
                        throw new StockException(HttpStatus.CONFLICT, "Stock insuficiente", productId(response));
                    })
                    .onStatus(status -> status.value() == 422, (request, response) -> {
                        throw new StockException(HttpStatus.UNPROCESSABLE_ENTITY, "Producto no disponible",
                                productId(response));
                    })
                    .toBodilessEntity();
        } catch (BussinessException exception) {
            throw exception;
        } catch (RestClientException exception) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, UNAVAILABLE);
        }
    }

    //devuelve el stock reservado por la orden (idempotente; solo libera lo que esa orden reservó)
    public void release(UUID orderId, List<StockItem> items) {
        try {
            restClient.post()
                    .uri("/api/v1/internal/products/stock/release")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(new StockRequest(orderId, items))
                    .retrieve()
                    .toBodilessEntity();
        } catch (RestClientException exception) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, UNAVAILABLE);
        }
    }

    //product_id del cuerpo de error; ausente o inválido -> null (nunca se propaga el cuerpo crudo)
    private UUID productId(ClientHttpResponse response) {
        try {
            byte[] body = response.getBody().readNBytes(MAX_ERROR_BODY);
            StockError error = jsonMapper.readValue(body, StockError.class);
            return error == null || error.productId() == null ? null : UUID.fromString(error.productId());
        } catch (Exception exception) {
            return null;
        }
    }
}

package ec.edu.espe.order.client;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

//cuerpo de error 409/422 de Product Service: {"detail": "...", "product_id": "..."}
@JsonIgnoreProperties(ignoreUnknown = true)
record StockError(Object detail, @JsonProperty("product_id") String productId) {
}

package ec.edu.espe.order.client;

import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.UUID;

//línea de reserva/liberación de stock en Product Service
public record StockItem(@JsonProperty("product_id") UUID productId, int quantity) {
}

package ec.edu.espe.order.client;

import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.List;
import java.util.UUID;

//cuerpo de POST /api/v1/internal/products/stock/{reserve|release}; idempotente por order_id
public record StockRequest(@JsonProperty("order_id") UUID orderId, List<StockItem> items) {
}

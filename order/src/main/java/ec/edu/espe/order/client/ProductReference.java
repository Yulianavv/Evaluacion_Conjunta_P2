package ec.edu.espe.order.client;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.util.UUID;

//referencia mínima de producto: existencia + estado
@JsonIgnoreProperties(ignoreUnknown = true)
public record ProductReference(UUID id, String sku, Boolean estado) {
}

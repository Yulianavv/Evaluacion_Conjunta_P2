package ec.edu.espe.order.client;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.util.UUID;

//referencia mínima de usuario (sin datos personales): existencia + estado
@JsonIgnoreProperties(ignoreUnknown = true)
public record UserReference(UUID id, String username, Boolean estado) {
}

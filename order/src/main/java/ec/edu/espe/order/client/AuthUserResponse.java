package ec.edu.espe.order.client;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

import java.util.List;
import java.util.UUID;

//respuesta de GET /api/v1/auth/me en User Service
@JsonIgnoreProperties(ignoreUnknown = true)
public record AuthUserResponse(UUID userId, String username, String email, List<String> roles) {
}

package ec.edu.espe.order.client;

import ec.edu.espe.order.exception.BussinessException;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.util.UUID;

//GET /api/v1/internal/users[/{id}] y GET /api/v1/auth/me en User Service
@Component
public class UserClient {

    private final RestClient restClient;

    public UserClient(@Qualifier("userServiceRestClient") RestClient restClient) {
        this.restClient = restClient;
    }

    public UserSnapshot findById(UUID id) {
        UserSnapshot user;
        try {
            user = restClient.get()
                    .uri("/api/v1/internal/users/{id}", id)
                    .retrieve()
                    .onStatus(status -> status.value() == 404 || status.value() == 400, (request, response) -> {
                        throw new BussinessException(HttpStatus.UNPROCESSABLE_ENTITY, "El usuario no existe");
                    })
                    .body(UserSnapshot.class);
        } catch (BussinessException exception) {
            throw exception;
        } catch (RestClientException exception) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "User Service no disponible");
        }
        if (user == null) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "User Service no disponible");
        }
        return user;
    }

    //GET /api/v1/internal/users?page=&limit= : todos los usuarios (id, username, estado) para users_ref
    public ReferencePage<UserReference> listReferences(int page, int limit) {
        ReferencePage<UserReference> result;
        try {
            result = restClient.get()
                    .uri("/api/v1/internal/users?page={page}&limit={limit}", page, limit)
                    .retrieve()
                    .body(new ParameterizedTypeReference<ReferencePage<UserReference>>() { });
        } catch (RestClientException exception) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "User Service no disponible");
        }
        if (result == null || result.items() == null || result.total() == null) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "User Service no disponible");
        }
        return result;
    }

    //introspección del JWT: User Service valida firma, iss, aud, exp, usuario activo y revocación
    public AuthUserResponse me(String authorization) {
        AuthUserResponse me;
        try {
            me = restClient.get()
                    .uri("/api/v1/auth/me")
                    .header(HttpHeaders.AUTHORIZATION, authorization)
                    .retrieve()
                    .onStatus(status -> status.value() == 401 || status.value() == 403, (request, response) -> {
                        throw new BussinessException(HttpStatus.UNAUTHORIZED, "Token inválido o expirado");
                    })
                    .body(AuthUserResponse.class);
        } catch (BussinessException exception) {
            throw exception;
        } catch (RestClientException exception) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "User Service no disponible");
        }
        if (me == null || me.userId() == null) {
            throw new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "User Service no disponible");
        }
        return me;
    }
}

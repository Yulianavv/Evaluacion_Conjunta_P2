package ec.edu.espe.order.security;

import ec.edu.espe.order.audit.AuditLogger;
import ec.edu.espe.order.client.AuthUserResponse;
import ec.edu.espe.order.client.UserClient;
import ec.edu.espe.order.exception.BussinessException;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.Map;
import java.util.regex.Pattern;

//autenticación por introspección: el JWT se valida en User Service (/api/v1/auth/me)
//deny by default: toda ruta excepto /health (y Swagger UI si API_DOCS_ENABLED=true) requiere token
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
@RequiredArgsConstructor
public class AuthenticationFilter extends OncePerRequestFilter {

    //Swagger UI y su contrato; con la documentación apagada estas rutas no existen
    private static final Pattern DOCS = Pattern.compile("^/docs/orders(/.*)?$");

    private static final int MAX_HEADER_LENGTH = 4096;
    private static final String BEARER = "Bearer ";
    //JWT compacto: header.payload.signature en base64url
    private static final Pattern JWT = Pattern.compile("^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$");
    private static final String INVALID_TOKEN = "Token inválido o expirado";

    private final UserClient userClient;
    private final ApiErrorWriter errorWriter;
    private final AuditLogger audit;

    @Value("${springdoc.api-docs.enabled:false}")
    private boolean docsEnabled;

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI().substring(request.getContextPath().length());
        return "/health".equals(path)
                || (docsEnabled && "GET".equals(request.getMethod()) && DOCS.matcher(path).matches());
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (header == null || header.length() > MAX_HEADER_LENGTH
                || !header.regionMatches(true, 0, BEARER, 0, BEARER.length())) {
            unauthorized(request, response, "Se requiere un token Bearer", "missing_or_malformed");
            return;
        }
        String token = header.substring(BEARER.length()).trim();
        if (!JWT.matcher(token).matches()) {
            unauthorized(request, response, INVALID_TOKEN, "malformed_token");
            return;
        }

        AuthUserResponse me;
        try {
            me = userClient.me(BEARER + token);
        } catch (BussinessException exception) {
            if (exception.getStatus() == HttpStatus.UNAUTHORIZED) {
                unauthorized(request, response, INVALID_TOKEN, "rejected_by_user_service");
            } else {
                errorWriter.write(request, response, exception.getStatus(), exception.getMessage());
            }
            return;
        }

        request.setAttribute(AuthenticatedUser.REQUEST_ATTRIBUTE,
                AuthenticatedUser.of(me.userId(), me.username(), me.roles()));
        chain.doFilter(request, response);
    }

    private void unauthorized(HttpServletRequest request, HttpServletResponse response, String message,
                              String reason) throws IOException {
        audit.failure(request, "auth.failure", null, null,
                Map.of("reason", reason, "method", request.getMethod(), "path", request.getRequestURI()));
        response.setHeader(HttpHeaders.WWW_AUTHENTICATE, "Bearer");
        errorWriter.write(request, response, HttpStatus.UNAUTHORIZED, message);
    }
}

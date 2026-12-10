package ec.edu.espe.order.audit;

import ec.edu.espe.order.security.AuthenticatedUser;
import ec.edu.espe.order.security.ClientIp;
import ec.edu.espe.order.security.RequestIdFilter;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

//auditoría: una línea JSON por evento en el logger "AUDIT" (serializada con Jackson, sin concatenar input)
@Component
@RequiredArgsConstructor
public class AuditLogger {

    private static final Logger AUDIT = LoggerFactory.getLogger("AUDIT");
    private static final String SERVICE = "order-service";
    private static final String RESOURCE = "order";

    private final JsonMapper jsonMapper;

    public void success(HttpServletRequest request, String action, Object resourceId, Map<String, ?> details) {
        log(request, action, null, resourceId, details, "success");
    }

    public void failure(HttpServletRequest request, String action, Object resourceId, Map<String, ?> details) {
        log(request, action, null, resourceId, details, "failure");
    }

    //actorId explícito (o null) cuando aún no hay usuario autenticado
    public void failure(HttpServletRequest request, String action, UUID actorId, Object resourceId,
                        Map<String, ?> details) {
        log(request, action, actorId, resourceId, details, "failure");
    }

    //tareas internas del servicio (sin petición HTTP ni usuario), p. ej. sincronización de referencias
    public void system(String action, String resource, Map<String, ?> details, boolean success) {
        log(null, action, null, resource, null, details, success ? "success" : "failure");
    }

    private void log(HttpServletRequest request, String action, UUID actorId, Object resourceId,
                     Map<String, ?> details, String outcome) {
        log(request, action, actorId, RESOURCE, resourceId, details, outcome);
    }

    private void log(HttpServletRequest request, String action, UUID actorId, String resource, Object resourceId,
                     Map<String, ?> details, String outcome) {
        UUID actor = actorId;
        if (actor == null && request != null
                && request.getAttribute(AuthenticatedUser.REQUEST_ATTRIBUTE) instanceof AuthenticatedUser user) {
            actor = user.userId();
        }
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "AUDIT");
        event.put("ts", Instant.now().toString());
        event.put("service", SERVICE);
        event.put("action", action);
        event.put("actorId", actor == null ? null : actor.toString());
        event.put("ip", request == null ? null : ClientIp.resolve(request));
        event.put("requestId", MDC.get(RequestIdFilter.MDC_KEY));
        event.put("resource", resource);
        event.put("resourceId", resourceId == null ? null : resourceId.toString());
        event.put("details", details == null ? Map.of() : details);
        event.put("outcome", outcome);
        try {
            AUDIT.info(jsonMapper.writeValueAsString(event));
        } catch (JacksonException exception) {
            AUDIT.error("{\"type\":\"AUDIT\",\"service\":\"order-service\",\"outcome\":\"serialization_error\"}");
        }
    }
}

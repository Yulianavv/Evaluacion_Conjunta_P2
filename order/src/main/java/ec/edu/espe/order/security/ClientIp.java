package ec.edu.espe.order.security;

import jakarta.servlet.http.HttpServletRequest;

import java.util.regex.Pattern;

public final class ClientIp {

    private static final Pattern IP = Pattern.compile("^[0-9A-Fa-f:.]{2,45}$");

    private ClientIp() {
    }

    //detrás de Traefik: el gateway agrega la IP real al final de X-Forwarded-For;
    //las entradas anteriores las controla el cliente y no son confiables
    public static String resolve(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            String[] parts = forwarded.split(",");
            String last = parts[parts.length - 1].trim();
            if (IP.matcher(last).matches()) {
                return last;
            }
        }
        return request.getRemoteAddr();
    }
}

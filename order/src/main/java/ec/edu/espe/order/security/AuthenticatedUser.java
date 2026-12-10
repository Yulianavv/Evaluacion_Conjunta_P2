package ec.edu.espe.order.security;

import java.util.Collection;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

//identidad validada por User Service (/api/v1/auth/me) para la petición actual
public record AuthenticatedUser(UUID userId, String username, Set<String> roles) {

    public static final String REQUEST_ATTRIBUTE = AuthenticatedUser.class.getName();

    public AuthenticatedUser {
        Objects.requireNonNull(userId, "userId");
        roles = roles == null ? Set.of() : Set.copyOf(roles);
    }

    public static AuthenticatedUser of(UUID userId, String username, Collection<String> roles) {
        Set<String> normalized = roles == null ? Set.of() : roles.stream()
                .filter(Objects::nonNull)
                .map(r -> r.trim().toUpperCase(Locale.ROOT))
                .filter(r -> !r.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
        return new AuthenticatedUser(userId, username, normalized);
    }

    public boolean hasRole(String role) {
        return roles.contains(role);
    }

    public boolean hasAnyRole(Set<String> expected) {
        return roles.stream().anyMatch(expected::contains);
    }

    //ADMIN u OPERADOR ven todas las órdenes
    public boolean isPrivileged() {
        return hasAnyRole(Roles.PRIVILEGED);
    }
}

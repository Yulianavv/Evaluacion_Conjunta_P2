package ec.edu.espe.order.security;

import java.util.Set;

public final class Roles {
    public static final String ADMIN = "ADMIN";
    public static final String OPERADOR = "OPERADOR";
    public static final String CLIENTE = "CLIENTE";
    public static final String VENDEDOR = "VENDEDOR";

    //roles reconocidos por el sistema; cualquier otro no concede acceso
    public static final Set<String> KNOWN = Set.of(ADMIN, OPERADOR, CLIENTE, VENDEDOR);
    //roles que pueden ver órdenes de cualquier usuario
    public static final Set<String> PRIVILEGED = Set.of(ADMIN, OPERADOR);

    private Roles() {
    }
}

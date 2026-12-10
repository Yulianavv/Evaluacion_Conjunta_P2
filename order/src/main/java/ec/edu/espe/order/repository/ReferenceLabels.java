package ec.edu.espe.order.repository;

import java.util.UUID;

//etiqueta (username / sku) para users_ref / products_ref: respeta la longitud de la columna VARCHAR(50)
//y, si viene vacía, usa el id (los procedimientos rechazan etiquetas en blanco)
public final class ReferenceLabels {

    //longitudes de users_ref.username y products_ref.sku
    public static final int REF_LABEL_MAX = 50;

    private ReferenceLabels() {
    }

    public static String label(String value, UUID fallback) {
        String label = value == null || value.isBlank() ? fallback.toString() : value.trim();
        return label.length() > REF_LABEL_MAX ? label.substring(0, REF_LABEL_MAX) : label;
    }
}

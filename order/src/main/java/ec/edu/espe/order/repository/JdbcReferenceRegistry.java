package ec.edu.espe.order.repository;

import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.UUID;

//invoca los procedimientos almacenados de db/init/01-schema.sql (order_app solo tiene EXECUTE sobre ellos);
//parámetros enlazados, sin concatenar SQL (CWE-89). Se llama dentro de la transacción que inserta la orden
@Repository
@RequiredArgsConstructor
public class JdbcReferenceRegistry implements ReferenceRegistry {

    private final JdbcTemplate jdbcTemplate;

    @Override
    public void registerUser(UUID id, String username, boolean estado) {
        jdbcTemplate.update("CALL sp_registrar_usuario_ref(?, ?, ?)", id.toString(), username, estado);
    }

    @Override
    public void registerProduct(UUID id, String sku, boolean estado) {
        jdbcTemplate.update("CALL sp_registrar_producto_ref(?, ?, ?)", id.toString(), sku, estado);
    }
}

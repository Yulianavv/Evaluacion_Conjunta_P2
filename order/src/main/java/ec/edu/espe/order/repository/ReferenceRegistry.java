package ec.edu.espe.order.repository;

import java.util.UUID;

//registro de referencias externas (usuarios y productos de otras BBDD) en users_ref / products_ref,
//para que las FK y triggers de MySQL validen órdenes e ítems a nivel de base de datos
public interface ReferenceRegistry {

    void registerUser(UUID id, String username, boolean estado);

    void registerProduct(UUID id, String sku, boolean estado);
}

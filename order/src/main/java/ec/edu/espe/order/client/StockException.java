package ec.edu.espe.order.client;

import ec.edu.espe.order.exception.BussinessException;
import lombok.Getter;
import org.springframework.http.HttpStatus;

import java.util.UUID;

//rechazo de la reserva de stock (409 sin stock / 422 no disponible) con el producto afectado si se conoce
@Getter
public class StockException extends BussinessException {
    private final UUID productId;

    public StockException(HttpStatus status, String message, UUID productId) {
        super(status, message);
        this.productId = productId;
    }
}

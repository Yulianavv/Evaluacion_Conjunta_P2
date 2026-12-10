package ec.edu.espe.order.dto;

import ec.edu.espe.order.entity.OrderStatus;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

@Getter
@Setter
@NoArgsConstructor
public class UpdateOrderStatusRequest {
    @NotNull
    private OrderStatus status;

    //bloqueo optimista: versión de la orden que el cliente leyó (desactualizada -> 409)
    @NotNull
    @Min(0)
    private Integer version;
}

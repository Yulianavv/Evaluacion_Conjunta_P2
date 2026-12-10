package ec.edu.espe.order.dto;

import jakarta.validation.constraints.*;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.util.UUID;

//sku, nombre y precio se toman de Product Service (snapshot), no del cliente
@Setter
@Getter
@NoArgsConstructor
public class CreateOrderItemRequest {

    @NotNull
    private UUID productId;

    @NotNull
    @Min(1)
    @Max(100)
    private Integer quantity;
}

package ec.edu.espe.order.entity;

import java.util.EnumSet;
import java.util.Set;

//máquina de estados: PENDING -> CONFIRMED | CANCELLED; CONFIRMED -> COMPLETED | CANCELLED;
//COMPLETED y CANCELLED son terminales (replicada en el trigger trg_orders_bu de MySQL)
public enum OrderStatus {
    PENDING,
    CONFIRMED,
    COMPLETED,
    CANCELLED;

    public Set<OrderStatus> allowedTargets() {
        return switch (this) {
            case PENDING -> EnumSet.of(CONFIRMED, CANCELLED);
            case CONFIRMED -> EnumSet.of(COMPLETED, CANCELLED);
            case COMPLETED, CANCELLED -> EnumSet.noneOf(OrderStatus.class);
        };
    }

    public boolean canTransitionTo(OrderStatus target) {
        return target != null && allowedTargets().contains(target);
    }
}

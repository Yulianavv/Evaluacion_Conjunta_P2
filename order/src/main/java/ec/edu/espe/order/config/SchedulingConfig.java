package ec.edu.espe.order.config;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

//tareas programadas (sincronización de users_ref / products_ref); se desactiva con
//services.reference-sync-enabled=false (p. ej. en las pruebas)
@Configuration
@EnableScheduling
@ConditionalOnProperty(name = "services.reference-sync-enabled", havingValue = "true", matchIfMissing = true)
public class SchedulingConfig {
}

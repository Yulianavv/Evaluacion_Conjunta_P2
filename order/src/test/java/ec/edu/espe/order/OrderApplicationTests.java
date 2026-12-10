package ec.edu.espe.order;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(properties = {
		"services.internal-api-key=test-internal-api-key-0123456789abcdef",
		"services.reference-sync-enabled=false",
		"spring.jpa.hibernate.ddl-auto=create-drop"})
class OrderApplicationTests {

	@Test
	void contextLoads() {
	}

}

package ec.edu.espe.order.config;

import ec.edu.espe.order.security.RequestIdFilter;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

import java.time.Duration;

@Configuration
public class ServiceClientsConfig {

    public static final String INTERNAL_API_KEY_HEADER = "X-Internal-Api-Key";

    private final String internalApiKey;
    private final Duration timeout;

    public ServiceClientsConfig(@Value("${services.internal-api-key}") String internalApiKey,
                                @Value("${services.timeout}") Duration timeout) {
        //sin clave los otros servicios responden 401: fallar al arrancar
        if (internalApiKey == null || internalApiKey.length() < 32) {
            throw new IllegalStateException("INTERNAL_API_KEY debe tener al menos 32 caracteres");
        }
        this.internalApiKey = internalApiKey;
        this.timeout = timeout;
    }

    @Bean
    public RestClient userServiceRestClient(@Value("${services.users.url}") String baseUrl) {
        return build(baseUrl);
    }

    @Bean
    public RestClient productServiceRestClient(@Value("${services.products.url}") String baseUrl) {
        return build(baseUrl);
    }

    private RestClient build(String baseUrl) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(timeout);
        factory.setReadTimeout(timeout);
        return RestClient.builder()
                .baseUrl(baseUrl)
                .requestFactory(factory)
                .defaultHeader(INTERNAL_API_KEY_HEADER, internalApiKey)
                //propaga el id de correlación a User/Product Service
                .requestInterceptor((request, body, execution) -> {
                    String requestId = MDC.get(RequestIdFilter.MDC_KEY);
                    if (requestId != null) {
                        request.getHeaders().set(RequestIdFilter.HEADER, requestId);
                    }
                    return execution.execute(request, body);
                })
                .build();
    }
}

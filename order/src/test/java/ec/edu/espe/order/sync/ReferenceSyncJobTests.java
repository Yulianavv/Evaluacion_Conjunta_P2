package ec.edu.espe.order.sync;

import ec.edu.espe.order.audit.AuditLogger;
import ec.edu.espe.order.client.ProductClient;
import ec.edu.espe.order.client.ProductReference;
import ec.edu.espe.order.client.ReferencePage;
import ec.edu.espe.order.client.UserClient;
import ec.edu.espe.order.client.UserReference;
import ec.edu.espe.order.exception.BussinessException;
import ec.edu.espe.order.repository.ReferenceRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.willThrow;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

class ReferenceSyncJobTests {

    private UserClient userClient;
    private ProductClient productClient;
    private ReferenceRegistry references;
    private TransactionTemplate transactionTemplate;
    private AuditLogger audit;
    private ReferenceSyncJob job;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        userClient = mock(UserClient.class);
        productClient = mock(ProductClient.class);
        references = mock(ReferenceRegistry.class);
        transactionTemplate = mock(TransactionTemplate.class);
        audit = mock(AuditLogger.class);
        //ejecuta el callback en línea (sin BBDD real)
        doAnswer(invocation -> {
            ((Consumer<TransactionStatus>) invocation.getArgument(0)).accept(mock(TransactionStatus.class));
            return null;
        }).when(transactionTemplate).executeWithoutResult(any());
        job = new ReferenceSyncJob(userClient, productClient, references, transactionTemplate, audit);
    }

    @Test
    void sincronizaTodasLasPaginasConEstadoYEtiquetaAcotada() {
        List<UserReference> firstPage = new ArrayList<>();
        for (int i = 0; i < ReferenceSyncJob.PAGE_SIZE; i++) {
            firstPage.add(new UserReference(UUID.randomUUID(), "user" + i, true));
        }
        UUID inactive = UUID.randomUUID();
        long total = ReferenceSyncJob.PAGE_SIZE + 1L;
        given(userClient.listReferences(1, ReferenceSyncJob.PAGE_SIZE))
                .willReturn(new ReferencePage<>(firstPage, total, 1, ReferenceSyncJob.PAGE_SIZE));
        given(userClient.listReferences(2, ReferenceSyncJob.PAGE_SIZE))
                .willReturn(new ReferencePage<>(List.of(new UserReference(inactive, "x".repeat(80), false)),
                        total, 2, ReferenceSyncJob.PAGE_SIZE));
        UUID product = UUID.randomUUID();
        given(productClient.listReferences(1, ReferenceSyncJob.PAGE_SIZE))
                .willReturn(new ReferencePage<>(List.of(new ProductReference(product, " ", null)), 1L, 1,
                        ReferenceSyncJob.PAGE_SIZE));

        job.synchronize();

        verify(references, times(ReferenceSyncJob.PAGE_SIZE)).registerUser(any(), anyString(), eq(true));
        verify(references).registerUser(inactive, "x".repeat(50), false);
        //sku en blanco -> id como etiqueta; estado ausente -> inactivo
        verify(references).registerProduct(product, product.toString(), false);
        verify(userClient, never()).listReferences(3, ReferenceSyncJob.PAGE_SIZE);
        verify(transactionTemplate, times(3)).executeWithoutResult(any());
        verify(audit).system(eq("reference.sync"), eq("reference"), anyMap(), eq(true));
    }

    @Test
    void servicioCaidoNoDetieneLaSincronizacionNiLaAplicacion() {
        given(userClient.listReferences(anyInt(), anyInt()))
                .willThrow(new BussinessException(HttpStatus.SERVICE_UNAVAILABLE, "User Service no disponible"));
        UUID product = UUID.randomUUID();
        given(productClient.listReferences(1, ReferenceSyncJob.PAGE_SIZE))
                .willReturn(new ReferencePage<>(List.of(new ProductReference(product, "SKU-1", true)), 1L, 1,
                        ReferenceSyncJob.PAGE_SIZE));

        assertThatCode(job::synchronize).doesNotThrowAnyException();

        verify(references, never()).registerUser(any(), anyString(), anyBoolean());
        verify(references).registerProduct(product, "SKU-1", true);
        verify(audit).system(eq("reference.sync"), eq("reference"),
                argThat((Map<String, ?> details) -> details.get("users").toString().contains("completed=false")),
                eq(false));
    }

    @Test
    void filaRechazadaPorLaBaseNoAbortaLaPagina() {
        UUID bad = UUID.randomUUID();
        UUID good = UUID.randomUUID();
        given(userClient.listReferences(1, ReferenceSyncJob.PAGE_SIZE))
                .willReturn(new ReferencePage<>(List.of(new UserReference(bad, "bad", true),
                        new UserReference(good, "good", true)), 2L, 1, ReferenceSyncJob.PAGE_SIZE));
        given(productClient.listReferences(1, ReferenceSyncJob.PAGE_SIZE))
                .willReturn(new ReferencePage<>(List.of(), 0L, 1, ReferenceSyncJob.PAGE_SIZE));
        willThrow(new DataIntegrityViolationException("Datos de usuario invalidos"))
                .given(references).registerUser(eq(bad), anyString(), anyBoolean());

        job.synchronize();

        verify(references).registerUser(good, "good", true);
        verify(audit).system(eq("reference.sync"), eq("reference"), anyMap(), eq(false));
    }
}

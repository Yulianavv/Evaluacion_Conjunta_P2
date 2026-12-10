package ec.edu.espe.order.exception;

import ec.edu.espe.order.audit.AuditLogger;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.MDC;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.data.core.PropertyReferenceException;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

import java.sql.SQLException;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

//respuestas genéricas: nunca se exponen stacktraces, SQL ni nombres internos (CWE-209)
@Slf4j
@RestControllerAdvice
@RequiredArgsConstructor
public class ApiExceptionHandler {

    //SQLSTATE usados en SIGNAL por db/init/01-schema.sql
    private static final String SQLSTATE_INVALID_REFERENCE = "45000";
    private static final String SQLSTATE_INVALID_TRANSITION = "45001";
    //MySQL: ER_NO_REFERENCED_ROW_2 (FK) y ER_CHECK_CONSTRAINT_VIOLATED
    private static final int MYSQL_FK_CHILD_MISSING = 1452;
    private static final int MYSQL_CHECK_VIOLATED = 3819;

    private final AuditLogger audit;

    @ExceptionHandler(BussinessException.class)
    public ResponseEntity<ApiError> business(BussinessException exception, HttpServletRequest request) {
        auditCreateFailure(request, exception.getMessage());
        return response(exception.getStatus(), exception.getMessage(), request, Map.of());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ApiError> validation(MethodArgumentNotValidException exception, HttpServletRequest request) {
        Map<String, String> errors = new LinkedHashMap<>();
        exception.getBindingResult().getFieldErrors().forEach(
                e -> errors.putIfAbsent(e.getField(), e.getDefaultMessage()));
        auditCreateFailure(request, "Datos de entrada inválidos");
        return response(HttpStatus.BAD_REQUEST, "Datos de entrada inválidos", request, errors);
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    public ResponseEntity<ApiError> malformed(Exception exception, HttpServletRequest request) {
        auditCreateFailure(request, "JSON, tipo de dato o UUID inválido");
        return response(HttpStatus.BAD_REQUEST, "JSON, tipo de dato o UUID inválido", request, Map.of());
    }

    @ExceptionHandler(PropertyReferenceException.class)
    public ResponseEntity<ApiError> property(PropertyReferenceException exception, HttpServletRequest request) {
        return response(HttpStatus.BAD_REQUEST, "Campo de ordenamiento no permitido", request, Map.of());
    }

    @ExceptionHandler(OptimisticLockingFailureException.class)
    public ResponseEntity<ApiError> concurrency(OptimisticLockingFailureException exception,
                                                HttpServletRequest request) {
        return response(HttpStatus.CONFLICT, "La orden fue modificada por otra operación", request, Map.of());
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<ApiError> integrity(DataIntegrityViolationException exception, HttpServletRequest request) {
        ResponseEntity<ApiError> database = databaseValidation(exception, request);
        if (database != null) {
            return database;
        }
        //el detalle (constraint, SQL) solo va al log del servidor
        log.warn("Violación de integridad [requestId={}]: {}", MDC.get("requestId"),
                exception.getMostSpecificCause().getClass().getSimpleName());
        auditCreateFailure(request, "Conflicto de integridad de datos");
        return response(HttpStatus.CONFLICT, "La operación entra en conflicto con datos existentes", request,
                Map.of());
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiError> unexpected(Exception exception, HttpServletRequest request) {
        //SIGNAL de un trigger puede llegar envuelto en otra DataAccessException o TransactionSystemException
        ResponseEntity<ApiError> database = databaseValidation(exception, request);
        if (database != null) {
            return database;
        }
        //excepciones propias de Spring MVC (404, 405, 415...) conservan su código con mensaje genérico
        if (exception instanceof ErrorResponse errorResponse) {
            HttpStatusCode code = errorResponse.getStatusCode();
            HttpStatus status = HttpStatus.resolve(code.value());
            if (status != null && status.is4xxClientError()) {
                return response(status, status.getReasonPhrase(), request, Map.of());
            }
        }
        log.error("Error no controlado [requestId={}]", MDC.get("requestId"), exception);
        auditCreateFailure(request, "Error interno del servidor");
        return response(HttpStatus.INTERNAL_SERVER_ERROR, "Error interno del servidor", request, Map.of());
    }

    //validaciones de la BBDD (db/init/01-schema.sql): SIGNAL de triggers/procedimientos y FK a tablas de
    //referencia -> 422/409 en lugar de 500; el detalle SQL solo va al log del servidor (CWE-209)
    private ResponseEntity<ApiError> databaseValidation(Throwable exception, HttpServletRequest request) {
        SQLException sql = rootSqlException(exception);
        if (sql == null) {
            return null;
        }
        String state = sql.getSQLState();
        int code = sql.getErrorCode();
        HttpStatus status;
        String message;
        if (SQLSTATE_INVALID_REFERENCE.equals(state) || code == MYSQL_FK_CHILD_MISSING) {
            status = HttpStatus.UNPROCESSABLE_ENTITY;
            message = "Referencia inválida (validación en base de datos)";
        } else if (SQLSTATE_INVALID_TRANSITION.equals(state)) {
            status = HttpStatus.CONFLICT;
            message = "Transición de estado no permitida (validación en base de datos)";
        } else if (code == MYSQL_CHECK_VIOLATED) {
            status = HttpStatus.UNPROCESSABLE_ENTITY;
            message = "Datos rechazados por la base de datos";
        } else {
            return null;
        }
        log.warn("Validación de BBDD rechazó la operación [requestId={}]: sqlState={} code={}",
                MDC.get("requestId"), state, code);
        auditCreateFailure(request, message);
        return response(status, message, request, Map.of());
    }

    //la SQLException más interna de la cadena de causas (Spring/Hibernate la envuelven)
    private static SQLException rootSqlException(Throwable exception) {
        SQLException found = null;
        Throwable current = exception;
        for (int depth = 0; current != null && depth < 20; depth++) {
            if (current instanceof SQLException sql) {
                found = sql;
            }
            current = current.getCause() == current ? null : current.getCause();
        }
        return found;
    }

    //auditoría de fallos en POST /api/v1/orders (validación o regla de negocio)
    private void auditCreateFailure(HttpServletRequest request, String reason) {
        if ("POST".equals(request.getMethod()) && "/api/v1/orders".equals(request.getRequestURI())) {
            audit.failure(request, "order.create", null, Map.of("reason", reason));
        }
    }

    private ResponseEntity<ApiError> response(HttpStatus status, String message,
                                              HttpServletRequest request, Map<String, String> errors) {
        return ResponseEntity.status(status).body(ApiError.builder()
                .timestamp(Instant.now())
                .status(status.value())
                .error(status.getReasonPhrase())
                .message(message)
                .path(request.getRequestURI())
                .fieldErrors(errors)
                .build());
    }
}

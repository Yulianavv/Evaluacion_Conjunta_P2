import { BadRequestException } from '@nestjs/common';
import { ValidateBy, type ValidationOptions } from 'class-validator';

/*
 * ============================================================
 * POLÍTICA DE CONTRASEÑAS (única fuente de verdad)
 * ============================================================
 *
 * CWE-521: Weak Password Requirements.
 * CWE-1393: Use of Default Password.
 *
 * Se usa en: registro público, alta por
 * administrador, cambio de contraseña,
 * cambio obligatorio tras el primer acceso
 * y restablecimiento con enlace.
 *
 * - Longitud entre 12 y 128 caracteres.
 * - Al menos 3 de 4 tipos: mayúsculas,
 *   minúsculas, dígitos y símbolos.
 * - No puede ser igual a (ni contener) la
 *   cédula, ni igual al usuario o al correo.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export const PASSWORD_POLICY_MESSAGE =
  'La contraseña debe tener entre 12 y 128 caracteres y combinar al menos 3 de: mayúsculas, minúsculas, números y símbolos';

export interface PasswordContext {
  cedula?: string | null;
  username?: string | null;
  email?: string | null;
}

/*
 * Reglas que no dependen del usuario.
 * Devuelve el mensaje de error o null.
 */
export function passwordStrengthError(password: unknown): string | null {
  if (typeof password !== 'string') return PASSWORD_POLICY_MESSAGE;
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) return PASSWORD_POLICY_MESSAGE;
  if (!password.trim()) return PASSWORD_POLICY_MESSAGE;
  const classes = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(password)).length;
  if (classes < 3) return PASSWORD_POLICY_MESSAGE;
  /*
   * Un mismo carácter repetido en toda la
   * contraseña no aporta entropía.
   */
  if (new Set(password).size < 4) return PASSWORD_POLICY_MESSAGE;
  return null;
}

/*
 * Reglas completas, incluidas las que
 * dependen de los datos del usuario.
 */
export function passwordPolicyError(password: unknown, context: PasswordContext = {}): string | null {
  const strength = passwordStrengthError(password);
  if (strength) return strength;
  const value = (password as string).toLowerCase();
  const cedula = context.cedula?.trim();
  if (cedula && value.includes(cedula.toLowerCase())) {
    return 'La contraseña no puede contener la cédula';
  }
  const username = context.username?.trim().toLowerCase();
  if (username && value === username) {
    return 'La contraseña no puede ser igual al nombre de usuario';
  }
  const email = context.email?.trim().toLowerCase();
  if (email && (value === email || value === email.split('@')[0])) {
    return 'La contraseña no puede ser igual al correo electrónico';
  }
  return null;
}

export function assertPasswordPolicy(password: string, context: PasswordContext = {}): void {
  const error = passwordPolicyError(password, context);
  if (error) throw new BadRequestException(error);
}

/*
 * Decorador para DTO: valida la parte de la
 * política que no depende del usuario (400
 * temprano). Las reglas contextuales se
 * validan en el servicio con assertPasswordPolicy.
 */
export function IsPasswordPolicy(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy({
    name: 'isPasswordPolicy',
    validator: {
      validate: (value: unknown) => passwordStrengthError(value) === null,
      defaultMessage: () => PASSWORD_POLICY_MESSAGE,
    },
  }, options);
}

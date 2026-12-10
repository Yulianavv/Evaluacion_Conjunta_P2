import { BadRequestException } from '@nestjs/common';
import { validate } from 'class-validator';
import {
  IsPasswordPolicy,
  PASSWORD_POLICY_MESSAGE,
  assertPasswordPolicy,
  passwordPolicyError,
  passwordStrengthError,
} from './password-policy.js';

describe('política de contraseñas (CWE-521 / CWE-1393)', () => {
  it('acepta una contraseña robusta', () => {
    expect(passwordStrengthError('Clave_Segura_2026')).toBeNull();
    expect(passwordPolicyError('Clave_Segura_2026', { cedula: '1712345675', username: 'jperez', email: 'jperez@example.com' })).toBeNull();
  });

  it.each([
    ['corta', 'Ab1!short'],
    ['larga', 'Aa1!'.repeat(40)],
    ['solo minúsculas y dígitos', 'abcdefgh12345'],
    ['solo letras', 'abcdefghIJKLMN'],
    ['caracteres repetidos', 'Aa1Aa1Aa1Aa1'],
    ['no es texto', 123456789012],
  ])('rechaza contraseña %s', (_, value) => {
    expect(passwordStrengthError(value)).toBe(PASSWORD_POLICY_MESSAGE);
  });

  it('rechaza la cédula (como contraseña o contenida en ella)', () => {
    expect(passwordPolicyError('Clave#1712345675', { cedula: '1712345675' })).toMatch(/cédula/);
  });

  it('rechaza el nombre de usuario y el correo', () => {
    expect(passwordPolicyError('Juan.PerezL2026', { username: 'juan.perezl2026' })).toMatch(/usuario/);
    expect(passwordPolicyError('Jperez@Example.com', { email: 'jperez@example.com' })).toMatch(/correo/);
  });

  it('assertPasswordPolicy lanza 400', () => {
    expect(() => assertPasswordPolicy('debil')).toThrow(BadRequestException);
  });

  it('el decorador IsPasswordPolicy valida DTOs', async () => {
    class Dto {
      @IsPasswordPolicy()
      password!: string;
    }
    const weak = Object.assign(new Dto(), { password: 'password' });
    const strong = Object.assign(new Dto(), { password: 'Clave_Segura_2026' });
    expect(await validate(weak)).toHaveLength(1);
    expect(await validate(strong)).toHaveLength(0);
  });
});

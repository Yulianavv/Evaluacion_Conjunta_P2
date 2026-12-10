import { OmitType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { IsPasswordPolicy } from '../common/security/password-policy.js';
import { CreateUserDto } from '../users/dto/create-user.dto.js';

export class EmailCodeDto {
  @IsUUID('4')
  challengeId!: string;

  @IsString()
  @Matches(/^[0-9]{6}$/)
  code!: string;
}

export class GoogleCompleteDto {
  @IsUUID('4')
  ticket!: string;

}

export class GoogleRegisterDto extends OmitType(CreateUserDto, ['roleId', 'estado', 'email', 'password'] as const) {
  @IsUUID('4')
  ticket!: string;
}

/*
 * CWE-1393: cambio obligatorio de la
 * contraseña inicial antes de emitir sesión.
 */
export class PasswordChangeRequiredDto {
  @IsUUID('4')
  challengeId!: string;

  @IsString()
  @IsPasswordPolicy()
  newPassword!: string;
}

/*
 * CWE-640 / CWE-204: solicitud de enlace de
 * restablecimiento (respuesta siempre genérica).
 */
export class PasswordResetRequestDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  identifier!: string;
}

export class PasswordResetConfirmDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'Enlace inválido o expirado' })
  token!: string;

  @IsString()
  @IsPasswordPolicy()
  newPassword!: string;
}

import { OmitType } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { CreateUserDto } from './create-user.dto.js';
import { IsPasswordPolicy } from '../../common/security/password-policy.js';

export class RegisterUserDto extends OmitType(CreateUserDto, ['roleId', 'estado', 'password'] as const) {
  @IsString()
  @IsPasswordPolicy()
  password!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  confirmPassword!: string;
}

import { IsString, MaxLength, MinLength } from 'class-validator';
import { IsPasswordPolicy } from '../../common/security/password-policy.js';

export class ResetPasswordDto {
  @IsString()
  @IsPasswordPolicy()
  password!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  confirmPassword!: string;
}

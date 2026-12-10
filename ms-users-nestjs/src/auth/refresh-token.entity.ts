import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/*
 * Refresh tokens con rotación (CWE-294).
 * Solo se guarda el SHA-256 del token;
 * el valor real viaja únicamente en una
 * cookie HttpOnly.
 * Todos los tokens rotados de una misma
 * sesión comparten familyId, lo que permite
 * revocar la familia completa si se detecta
 * la reutilización de un token ya rotado.
 */
@Entity('refresh_tokens')
export class RefreshToken {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Index()
  @Column({ name: 'family_id', type: 'uuid' })
  familyId!: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', type: 'char', length: 64 })
  tokenHash!: string;

  /*
   * tokenVersion del usuario al emitirlo:
   * logout, cambio o reseteo de contraseña
   * lo incrementan e invalidan el token.
   */
  @Column({ name: 'token_version', type: 'integer' })
  tokenVersion!: number;

  @Index()
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

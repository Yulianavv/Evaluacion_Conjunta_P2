import { Type } from 'class-transformer';

import { IsInt, IsOptional, Max, Min } from 'class-validator';

/*
 * Paginación del listado interno de referencias
 * (sincronización de users_ref en Order Service).
 * Límite propio mayor que el público, pero acotado (CWE-770).
 */
export class InternalUsersQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit: number = 500;
}

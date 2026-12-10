import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { Public } from '../auth/decorators/public/public.decorator.js';
import { UsersService } from '../users/users.service.js';
import { InternalUsersQueryDto } from './dto/internal-users-query.dto.js';
import { InternalApiKeyGuard } from './guards/internal-api-key.guard.js';

/*
 * /api/v1/internal/users y /api/v1/internal/users/:id
 * Consulta entre servicios: no usa JWT,
 * se protege con la clave interna y
 * el gateway no enruta /internal.
 */
@Public()
@UseGuards(InternalApiKeyGuard)
@Controller('internal/users')
export class InternalUsersController {
  constructor(private readonly usersService: UsersService) {}

  /*
   * Listado paginado para sincronizar users_ref
   * en order_db (existencia + estado de TODOS los
   * usuarios, incluidos los eliminados lógicamente).
   */
  @Get()
  findAll(@Query() { page, limit }: InternalUsersQueryDto) {
    return this.usersService.findReferences(page, limit);
  }

  @Get(':id')
  async findOne(
    @Param(
      'id',
      new ParseUUIDPipe({
        version: '4',
      }),
    )
    id: string,
  ) {
    const user = await this.usersService.findOne(id);

    /*
     * Solo lo necesario para validar
     * la referencia (existencia, estado).
     */
    return {
      id: user.id,
      username: user.username,
      estado: user.estado,
    };
  }
}

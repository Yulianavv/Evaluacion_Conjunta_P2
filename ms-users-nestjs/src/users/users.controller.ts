import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public/public.decorator.js';
import { RegisterUserDto } from './dto/register-user.dto.js';
import { CreateUserDto } from './dto/create-user.dto.js';
import { UpdateUserDto } from './dto/update-user.dto.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { PreviewUsernameDto } from './dto/preview-username.dto.js';
import { CurrentUser } from '../auth/decorators/current-user/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user/authenticated-user.interface.js';
import { UsersService } from './users.service.js';
import { CedulaPipe } from '../common/pipes/cedula/cedula.pipe.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto/pagination-query.dto.js';
import { Roles } from '../auth/decorators/roles/roles.decorator.js';
import { AuditLogger } from '../common/audit/audit.service.js';
import { PasswordResetService } from './password-reset.service.js';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly audit: AuditLogger,
    private readonly passwordReset: PasswordResetService,
  ) {}

  /*
   * CWE-204: siempre 202 con el mismo mensaje,
   * exista o no la cuenta.
   */
  @Public()
  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  register(@Body() dto: RegisterUserDto) {
    return this.usersService.register(dto);
  }

  @Post()
  @Roles('ADMIN')
  @Throttle({
    default: {
      limit: 10,
      ttl: 60_000,
    },
  })
  create(
    @Body()
    dto: CreateUserDto,
  ) {
    return this.usersService.create(dto);
  }

  @Post('username-preview')
  @Roles('ADMIN')
  @HttpCode(HttpStatus.OK)
  previewUsername(@Body() { nombres, apellidos }: PreviewUsernameDto) {
    return this.usersService.previewUsername(nombres, apellidos);
  }

  @Get()
  @Roles('ADMIN')
  async findAll(
    @Query()
    pagination: PaginationQueryDto,
  ) {
    const result = await this.usersService.findAll(pagination);

    /*
     * Auditoría: un administrador u operador
     * consulta datos de clientes.
     */
    this.audit.log({
      action: 'user.read', resource: 'user', resourceId: null,
      details: { page: pagination.page, limit: pagination.limit, returned: result.data.length },
    });
    return result;
  }

  @Get('cedula/:cedula')
  @Roles('ADMIN')
  async findByCedula(
    @Param('cedula', CedulaPipe)
    cedula: string,
  ) {
    const user = await this.usersService.findByCedula(cedula);
    this.audit.log({ action: 'user.read', resource: 'user', resourceId: user.id, details: { by: 'cedula' } });
    return user;
  }

  @Get('me')
  async profile(@CurrentUser() user: AuthenticatedUser) {
    return { ...(await this.usersService.getProfile(user.userId)), roles: user.roles };
  }

  @Patch('me')
  updateProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(user.userId, dto);
  }

  @Patch('me/password')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.NO_CONTENT)
  changePassword(@CurrentUser() user: AuthenticatedUser, @Body() dto: ChangePasswordDto) {
    return this.usersService.changePassword(user.userId, dto);
  }

  @Get(':id')
  @Roles('ADMIN')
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
    this.audit.log({ action: 'user.read', resource: 'user', resourceId: user.id });
    return user;
  }

  @Get(':id/avatar')
  @Roles('ADMIN')
  async avatar(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    const avatar = await this.usersService.getAvatar(id);
    this.audit.log({ action: 'user.read', resource: 'user', resourceId: id, details: { field: 'avatar' } });
    return avatar;
  }

  @Patch(':id')
  @Roles('ADMIN')
  update(
    @Param(
      'id',
      new ParseUUIDPipe({
        version: '4',
      }),
    )
    id: string,

    @Body()
    dto: UpdateUserDto,
  ) {
    return this.usersService.update(id, dto);
  }

  /*
   * CWE-640: ya no se genera ni se envía una
   * contraseña en texto plano; se envía al
   * titular un enlace de un solo uso (15 min).
   */
  @Patch(':id/password')
  @Roles('ADMIN')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.ACCEPTED)
  async resetPassword(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    const delivered = await this.passwordReset.sendByAdmin(id);
    return {
      message: delivered
        ? 'Se envió al usuario un enlace para restablecer su contraseña (válido 15 minutos).'
        : 'Se generó el enlace, pero no se pudo enviar el correo. Intenta nuevamente más tarde.',
      delivered,
    };
  }

  @Delete(':id')
  @Roles('ADMIN')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param(
      'id',
      new ParseUUIDPipe({
        version: '4',
      }),
    )
    id: string,
  ): Promise<void> {
    await this.usersService.remove(id);
  }
}

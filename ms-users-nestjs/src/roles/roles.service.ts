import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { IsNull, QueryFailedError, Repository } from 'typeorm';

import { CreateRoleDto } from './dto/create-role.dto.js';

import { UpdateRoleDto } from './dto/update-role.dto.js';

import { Role } from './entities/role.entity.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto/pagination-query.dto.js';
import { AuditLogger } from '../common/audit/audit.service.js';

@Injectable()
export class RolesService {
  constructor(
    @InjectRepository(Role)
    private readonly rolesRepository: Repository<Role>,
    private readonly audit: AuditLogger,
  ) {}

  async create(dto: CreateRoleDto, imagenUrl: string | null = null): Promise<Role> {
    const role = this.rolesRepository.create({ ...dto, imagenUrl });

    try {
      const saved = await this.rolesRepository.save(role);
      this.audit.log({
        action: 'role.create', resource: 'role', resourceId: saved.id,
        changes: this.audit.diff({}, { rol: saved.rol, estado: saved.estado, imagenUrl: saved.imagenUrl }),
      });
      return saved;
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (
          error.driverError as {
            code?: string;
          }
        )?.code === '23505'
      ) {
        throw new ConflictException('El rol ya existe');
      }

      throw error;
    }
  }

  async findAll(pagination: PaginationQueryDto) {
    const { page, limit } = pagination;

    const [data, total] = await this.rolesRepository.findAndCount({
      skip: (page - 1) * limit,

      take: limit,

      order: {
        rol: 'ASC',
      },
    });

    return {
      data,

      meta: {
        page,
        limit,
        total,

        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string): Promise<Role> {
    const role = await this.rolesRepository.findOneBy({
      id,
    });

    if (!role) {
      throw new NotFoundException('Rol no encontrado');
    }

    return role;
  }

  async exists(id: string): Promise<boolean> {
    return this.rolesRepository.exists({
      where: {
        id,
      },
    });
  }

  async update(id: string, dto: UpdateRoleDto, imagenUrl?: string): Promise<Role> {
    const changes = imagenUrl === undefined ? dto : { ...dto, imagenUrl };
    if (!Object.values(changes).some(value => value !== undefined)) return this.findOne(id);

    try {
      const previous = await this.findOne(id);
      const result = await this.rolesRepository.update({ id, fechaEliminacion: IsNull() }, changes);
      if (!result.affected) throw new NotFoundException('Rol no encontrado');
      this.audit.log({ action: 'role.update', resource: 'role', resourceId: id, changes: this.audit.diff(previous, changes) });
      return this.findOne(id);
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (
          error.driverError as {
            code?: string;
          }
        )?.code === '23505'
      ) {
        throw new ConflictException('El rol ya existe');
      }

      throw error;
    }
  }

  async remove(id: string): Promise<void> {
    const result = await this.rolesRepository.softDelete(id);

    if (!result.affected) {
      throw new NotFoundException('Rol no encontrado');
    }
    this.audit.log({ action: 'role.delete', resource: 'role', resourceId: id });
  }
}

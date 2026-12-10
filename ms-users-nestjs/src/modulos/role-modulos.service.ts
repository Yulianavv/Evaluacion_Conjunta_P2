import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { RolesService } from '../roles/roles.service.js';
import { UpdateRoleModuloDto } from './dto/update-role-modulo.dto.js';
import { RoleModulo } from './entities/role-modulo.entity.js';
import { ModulosService } from './modulos.service.js';
import { AuditLogger } from '../common/audit/audit.service.js';

@Injectable()
export class RoleModulosService {
  constructor(
    @InjectRepository(RoleModulo) private readonly assignments: Repository<RoleModulo>,
    private readonly roles: RolesService,
    private readonly modulos: ModulosService,
    private readonly audit: AuditLogger,
  ) {}

  async assign(roleId: string, moduloId: string) {
    const [, modulo] = await Promise.all([
      this.roles.findOne(roleId),
      this.modulos.findOne(moduloId),
    ]);
    const assignment = { roleId, moduloId, estado: true, fechaAsignacion: new Date() };

    try {
      await this.assignments.insert(assignment);
    } catch (error) {
      if (error instanceof QueryFailedError && (error.driverError as { code?: string }).code === '23505') {
        throw new ConflictException('El rol ya tiene asignado este módulo');
      }
      throw error;
    }

    this.audit.log({ action: 'role-modulo.create', resource: 'role-modulo', resourceId: `${roleId}:${moduloId}` });
    return { ...assignment, modulo };
  }

  async findByRole(roleId: string) {
    await this.roles.findOne(roleId);
    return this.assignments.createQueryBuilder('asignacion')
      .innerJoinAndSelect('asignacion.modulo', 'modulo')
      .where('asignacion.roleId = :roleId', { roleId })
      .orderBy('modulo.codigo', 'ASC')
      .getMany();
  }

  async update(roleId: string, moduloId: string, dto: UpdateRoleModuloDto): Promise<void> {
    await this.roles.findOne(roleId);
    if (dto.moduloId !== undefined) await this.modulos.findOne(dto.moduloId);
    if (dto.moduloId === undefined && dto.estado === undefined) {
      if (!(await this.assignments.existsBy({ roleId, moduloId }))) {
        throw new NotFoundException('El rol no tiene asignado este módulo');
      }
      return;
    }
    try {
      const previous = await this.assignments.findOneBy({ roleId, moduloId });
      const result = await this.assignments.update({ roleId, moduloId }, dto);
      if (!result.affected) throw new NotFoundException('El rol no tiene asignado este módulo');
      this.audit.log({
        action: 'role-modulo.update', resource: 'role-modulo', resourceId: `${roleId}:${moduloId}`,
        changes: this.audit.diff(previous ?? {}, dto),
      });
    } catch (error) {
      if (error instanceof QueryFailedError && (error.driverError as { code?: string }).code === '23505') {
        throw new ConflictException('El rol ya tiene asignado este módulo');
      }
      throw error;
    }
  }

  async remove(roleId: string, moduloId: string): Promise<void> {
    await this.roles.findOne(roleId);
    const result = await this.assignments.delete({ roleId, moduloId });
    if (!result.affected) throw new NotFoundException('El rol no tiene asignado este módulo');
    this.audit.log({ action: 'role-modulo.delete', resource: 'role-modulo', resourceId: `${roleId}:${moduloId}` });
  }
}


import { Global, Module } from '@nestjs/common';
import { AuditLogger } from './audit.service.js';

@Global()
@Module({
  providers: [AuditLogger],
  exports: [AuditLogger],
})
export class AuditModule {}

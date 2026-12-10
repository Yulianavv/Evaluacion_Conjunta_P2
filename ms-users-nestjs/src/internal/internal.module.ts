import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { InternalApiKeyGuard } from './guards/internal-api-key.guard.js';
import { InternalUsersController } from './internal-users.controller.js';

@Module({
  imports: [UsersModule],
  controllers: [InternalUsersController],
  providers: [InternalApiKeyGuard],
})
export class InternalModule {}

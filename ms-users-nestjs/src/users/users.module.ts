import { Module } from '@nestjs/common';
import { GmailSender } from '../auth/gmail-sender.service.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserNotices } from './user-notices.service.js';
import { UserEmailNotice } from './entities/user-email-notice.entity.js';
import { User } from './entities/user.entity.js';
import { PasswordResetToken } from './entities/password-reset-token.entity.js';
import { PasswordResetService } from './password-reset.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([User, UserEmailNotice, PasswordResetToken])],
  controllers: [UsersController],
  providers: [UsersService, GmailSender, UserNotices, PasswordResetService],
  exports: [UsersService, GmailSender, UserNotices, PasswordResetService],
})
export class UsersModule {}

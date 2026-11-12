import { Global, Module } from '@nestjs/common';
import { AccountEmailService } from './account-email.service';
import { AuthController } from './auth.controller';
import { EmailTokensService } from './email-tokens.service';
import { AuthService } from './auth.service';
import { AdminGuard, RolesGuard } from './decorators';
import { SessionAuthGuard } from './session-auth.guard';
import { SessionService } from './session.service';
import { TwoFactorController } from './two-factor.controller';
import { TwoFactorService } from './two-factor.service';

@Global()
@Module({
  controllers: [AuthController, TwoFactorController],
  providers: [
    AuthService,
    SessionService,
    TwoFactorService,
    EmailTokensService,
    AccountEmailService,
    SessionAuthGuard,
    RolesGuard,
    AdminGuard,
  ],
  exports: [SessionService, SessionAuthGuard, RolesGuard, AdminGuard],
})
export class AuthModule {}

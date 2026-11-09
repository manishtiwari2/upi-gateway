import { Module } from '@nestjs/common';
import { AdminController } from '../admin/admin.controller';
import { ApiKeysService } from './api-keys.service';
import { MerchantController } from './merchant.controller';
import { PaymentAccountsService } from './payment-accounts.service';

@Module({
  controllers: [MerchantController, AdminController],
  providers: [ApiKeysService, PaymentAccountsService],
})
export class MerchantModule {}

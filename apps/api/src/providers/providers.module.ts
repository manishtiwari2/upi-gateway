import { Module } from '@nestjs/common';
import { PaymentEvidenceService } from './payment-evidence.service';
import { ProviderRegistry } from './payment-provider';

@Module({
  providers: [ProviderRegistry, PaymentEvidenceService],
  exports: [ProviderRegistry, PaymentEvidenceService],
})
export class ProvidersModule {}

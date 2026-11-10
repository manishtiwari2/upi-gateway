import { Module } from '@nestjs/common';
import { PaymentEvidenceService } from './payment-evidence.service';
import { ProviderRegistry } from './payment-provider';
import { ProviderGatewayService } from './provider-gateway.service';

@Module({
  providers: [ProviderRegistry, PaymentEvidenceService, ProviderGatewayService],
  exports: [ProviderRegistry, PaymentEvidenceService, ProviderGatewayService],
})
export class ProvidersModule {}

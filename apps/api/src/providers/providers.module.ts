import { Module } from '@nestjs/common';
import { CallbacksController } from './callbacks.controller';
import { CallbacksService } from './callbacks.service';
import { PaymentEvidenceService } from './payment-evidence.service';
import { ProviderRegistry } from './payment-provider';
import { PaytmProvider } from './paytm/paytm.provider';
import { PhonePeProvider } from './phonepe/phonepe.provider';
import { ProviderGatewayService } from './provider-gateway.service';
import { ProviderHttpClient } from './provider-http.client';

@Module({
  controllers: [CallbacksController],
  providers: [
    ProviderRegistry,
    ProviderHttpClient,
    PaymentEvidenceService,
    ProviderGatewayService,
    CallbacksService,
    PhonePeProvider,
    PaytmProvider,
  ],
  exports: [ProviderRegistry, ProviderHttpClient, PaymentEvidenceService, ProviderGatewayService],
})
export class ProvidersModule {}

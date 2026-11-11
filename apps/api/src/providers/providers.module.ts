import { Module } from '@nestjs/common';
import { CallbacksController } from './callbacks.controller';
import { CallbacksService } from './callbacks.service';
import { PaymentEvidenceService } from './payment-evidence.service';
import { CashfreeProvider } from './cashfree/cashfree.provider';
import { ProviderRegistry } from './payment-provider';
import { PaytmProvider } from './paytm/paytm.provider';
import { PhonePeProvider } from './phonepe/phonepe.provider';
import { ProviderGatewayService } from './provider-gateway.service';
import { ProviderHttpClient } from './provider-http.client';
import { StatusPollerService } from './status-poller.service';
import { RazorpayProvider } from './razorpay/razorpay.provider';
import { WebhookEventsModule } from '../webhooks/webhook-events.module';

@Module({
  imports: [WebhookEventsModule],
  controllers: [CallbacksController],
  providers: [
    ProviderRegistry,
    ProviderHttpClient,
    PaymentEvidenceService,
    ProviderGatewayService,
    CallbacksService,
    PhonePeProvider,
    PaytmProvider,
    RazorpayProvider,
    CashfreeProvider,
    StatusPollerService,
  ],
  exports: [ProviderRegistry, ProviderHttpClient, PaymentEvidenceService, ProviderGatewayService, StatusPollerService],
})
export class ProvidersModule {}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PaymentAccount, Prisma, Provider } from '@prisma/client';
import {
  CREDENTIAL_IDENTIFIER_FIELD,
  paiseToRupees,
  providerCredentialSchemas,
  rupeesToPaise,
  type CreatePaymentAccountInput,
  type GatewayProviderValue,
  type UpdatePaymentAccountInput,
} from '@upi/shared';
import type { AuthUser } from '../auth/auth.types';
import { CredentialsCipher } from '../common/credentials-cipher.service';
import { randomToken } from '../common/crypto';
import { PlanService } from '../plans/plan.service';
import { PrismaService } from '../prisma/prisma.service';
import { callbackUrl, publicApiUrl } from '../providers/callback-url';

@Injectable()
export class PaymentAccountsService {
  private readonly publicApiUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: CredentialsCipher,
    private readonly plans: PlanService,
    config: ConfigService,
  ) {
    this.publicApiUrl = publicApiUrl(config);
  }

  async create(merchantId: string, input: CreatePaymentAccountInput, actor?: AuthUser, ip?: string) {
    const account = await this.prisma.$transaction(async (tx) => {
      // One change at a time per merchant, so the plan limit cannot be passed by parallel requests.
      await this.lockMerchant(tx, merchantId);
      await this.plans.assertCanActivatePaymentAccount(tx, merchantId);
      // The first account becomes the default automatically.
      const existing = await tx.paymentAccount.count({ where: { merchantId, environment: 'LIVE' } });
      const makeDefault = input.is_default === true || existing === 0;
      if (makeDefault) await this.clearDefault(tx, merchantId);

      const common = {
        merchantId,
        environment: 'LIVE' as const,
        provider: input.provider.toUpperCase() as Provider,
        label: input.label,
        dailyLimitPaise: input.daily_limit == null ? null : rupeesToPaise(input.daily_limit),
        isDefault: makeDefault,
      };

      const created = await tx.paymentAccount.create({
        data:
          input.provider === 'manual_upi'
            ? { ...common, upiId: input.upi_id, payeeName: input.payee_name }
            : {
                ...common,
                credentialsEnc: this.cipher.encrypt(input.credentials),
                providerTestMode: input.test_mode ?? false,
                callbackToken: randomToken(24),
              },
      });
      if (actor) {
        // A manual UPI id is where customers' money goes: record which one was added.
        const details =
          input.provider === 'manual_upi'
            ? { provider: input.provider, upi_id: input.upi_id, payee_name: input.payee_name }
            : { provider: input.provider };
        await this.audit(tx, actor, 'payment_account.create', created.id, details, ip);
      }
      return created;
    });
    return this.toApi(account);
  }

  async list(merchantId: string) {
    const accounts = await this.prisma.paymentAccount.findMany({
      where: { merchantId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return accounts.map((account) => this.toApi(account));
  }

  async update(merchantId: string, id: string, input: UpdatePaymentAccountInput, actor?: AuthUser, ip?: string) {
    const account = await this.prisma.$transaction(async (tx) => {
      await this.lockMerchant(tx, merchantId);
      const current = await tx.paymentAccount.findFirst({ where: { id, merchantId } });
      if (!current) throw new NotFoundException('Payment account not found.');
      // Turning an account back on takes a slot again.
      if (input.active === true && !current.active) await this.plans.assertCanActivatePaymentAccount(tx, merchantId);

      const isGateway = current.provider !== 'MANUAL_UPI';
      if (!isGateway && (input.credentials !== undefined || input.test_mode !== undefined)) {
        throw new UnprocessableEntityException('Only gateway accounts have credentials and a test mode.');
      }
      if (input.test_mode !== undefined && input.test_mode !== current.providerTestMode) {
        // Switching between the provider's sandbox and live endpoints under open orders would mix them up.
        const open = await tx.order.count({ where: { paymentAccountId: id, status: 'PENDING' } });
        if (open > 0) {
          throw new ConflictException('Change test mode only when no payments are in progress on this account.');
        }
      }
      const credentialsEnc =
        input.credentials === undefined
          ? undefined
          : this.cipher.encrypt(this.parseCredentials(current, input.credentials));

      if (input.is_default) await this.clearDefault(tx, merchantId);

      const updated = await tx.paymentAccount.update({
        where: { id },
        data: {
          label: input.label,
          active: input.active,
          isDefault: input.is_default ? true : undefined,
          credentialsEnc,
          providerTestMode: input.test_mode,
          dailyLimitPaise:
            input.daily_limit === undefined
              ? undefined
              : input.daily_limit === null
                ? null
                : rupeesToPaise(input.daily_limit),
        },
      });
      if (actor && (credentialsEnc !== undefined || input.test_mode !== undefined)) {
        await this.audit(
          tx,
          actor,
          'payment_account.credentials_update',
          id,
          { credentialsRotated: credentialsEnc !== undefined, testMode: updated.providerTestMode },
          ip,
        );
      }
      return updated;
    });
    return this.toApi(account);
  }

  /** Checks rotated credentials against the account's own provider schema. */
  private parseCredentials(account: PaymentAccount, credentials: Record<string, string>): Record<string, string> {
    const schema = providerCredentialSchemas[account.provider.toLowerCase() as GatewayProviderValue];
    const result = schema.safeParse(credentials);
    if (!result.success) {
      throw new BadRequestException({
        message: 'Validation failed',
        errors: result.error.issues.map((issue) => ({
          field: ['credentials', ...issue.path.map(String)].join('.'),
          message: issue.message,
        })),
      });
    }
    return result.data;
  }

  private async lockMerchant(tx: Prisma.TransactionClient, merchantId: string) {
    await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id = ${merchantId} FOR UPDATE`;
  }

  private clearDefault(tx: Prisma.TransactionClient, merchantId: string) {
    return tx.paymentAccount.updateMany({
      where: { merchantId, isDefault: true },
      data: { isDefault: false },
    });
  }

  private audit(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    action: string,
    accountId: string,
    metadata: Prisma.InputJsonObject,
    ip?: string,
  ) {
    return tx.auditLog.create({
      data: {
        actorId: actor.userId,
        actorEmail: actor.email,
        action,
        targetType: 'payment_account',
        targetId: accountId,
        metadata,
        ip,
      },
    });
  }

  /** "…1234": the last 4 characters of the public identifier. Short values show nothing. */
  private maskedIdentifier(account: PaymentAccount): string | null {
    if (!account.credentialsEnc) return null;
    try {
      const provider = account.provider.toLowerCase() as GatewayProviderValue;
      const value = this.cipher.decrypt<Record<string, string>>(account.credentialsEnc)[
        CREDENTIAL_IDENTIFIER_FIELD[provider]
      ];
      return value && value.length >= 8 ? `…${value.slice(-4)}` : '••••';
    } catch {
      return null;
    }
  }

  /** Public shape of an account. Credentials are never included. */
  private toApi(account: PaymentAccount) {
    const gateway = account.provider !== 'MANUAL_UPI';
    return {
      id: account.id,
      provider: account.provider.toLowerCase(),
      label: account.label,
      upi_id: account.upiId,
      payee_name: account.payeeName,
      daily_limit: account.dailyLimitPaise == null ? null : paiseToRupees(account.dailyLimitPaise),
      is_default: account.isDefault,
      active: account.active,
      test_mode: gateway ? account.providerTestMode : null,
      credential_hint: gateway ? this.maskedIdentifier(account) : null,
      callback_url:
        gateway && account.callbackToken
          ? callbackUrl(this.publicApiUrl, account.provider, account.callbackToken)
          : null,
      created_at: account.createdAt,
    };
  }
}

import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildOpenApiDocument } from './openapi.document';

/** Public, no auth: the docs site on the web app (`/docs`) reads the API reference from here. */
@Controller()
export class OpenApiController {
  private readonly document: ReturnType<typeof buildOpenApiDocument>;

  constructor(config: ConfigService) {
    // Built once: it only depends on code and the public API URL.
    this.document = buildOpenApiDocument(config.get<string>('PUBLIC_API_URL') ?? 'http://localhost:4000');
  }

  @Get('openapi.json')
  get() {
    return this.document;
  }
}

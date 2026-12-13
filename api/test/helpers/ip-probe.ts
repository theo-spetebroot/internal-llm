import { Controller, Get, Module, Req } from '@nestjs/common';
import type { Request } from 'express';

import { Public } from '../../src/auth/decorators/public.decorator.js';

@Controller('test-ip')
class IpProbeController {
  @Public()
  @Get('probe')
  probe(@Req() request: Request): { ip: string | undefined } {
    return { ip: request.ip };
  }
}

/**
 * Test-only module declaring one public route that returns the client address Express resolved
 * (`req.ip`). It is passed to `createTestApp` and is never imported by the application.
 */
@Module({ controllers: [IpProbeController] })
export class IpProbeModule {}

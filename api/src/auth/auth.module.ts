import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';

import type { Env } from '../config/env.schema.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { JwtStrategy } from './jwt.strategy.js';
import {
  LOGIN_RATE_LIMIT_OPTIONS,
  type LoginRateLimitOptions,
  LoginRateLimiter,
} from './login-rate-limiter.js';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_SECRET', { infer: true }),
        signOptions: { expiresIn: config.get('JWT_EXPIRES_IN_SECONDS', { infer: true }) },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtStrategy,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    {
      provide: LOGIN_RATE_LIMIT_OPTIONS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): LoginRateLimitOptions => ({
        emailMax: config.get('LOGIN_RATE_LIMIT_EMAIL_MAX', { infer: true }),
        ipMax: config.get('LOGIN_RATE_LIMIT_IP_MAX', { infer: true }),
        windowMs: config.get('LOGIN_RATE_LIMIT_WINDOW_SECONDS', { infer: true }) * 1000,
      }),
    },
    LoginRateLimiter,
  ],
})
export class AuthModule {}

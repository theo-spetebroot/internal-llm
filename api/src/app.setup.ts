import type { INestApplication } from '@nestjs/common';
// Not exported by the package root, although callers pass it as a plain object.
import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface.js';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import type { Application } from 'express';
import { Logger } from 'nestjs-pino';

import type { Env } from './config/env.schema.js';

export const API_PREFIX = 'api';

/**
 * Options of `NestFactory.create` and `createNestApplication`, for the server, the tests and
 * the OpenAPI export alike: the start-up logs are held back until `configureApp` has set the
 * logger, so that they go through it too.
 */
export const APP_FACTORY_OPTIONS = Object.assign(new NestApplicationContextOptions(), {
  bufferLogs: true,
});

/**
 * Makes Express trust `hops` reverse proxies: `req.ip` becomes the address `X-Forwarded-For`
 * holds `hops` entries from the right, i.e. the one the outermost trusted proxy saw. Anything
 * a client puts further left is ignored, so it cannot forge its address. With 0 the header is
 * ignored and `req.ip` is the socket address.
 */
export function applyTrustProxy(app: INestApplication, hops: number): void {
  // The Express adapter's instance is the Express application (typed `any` by Nest).
  const express = app.getHttpAdapter().getInstance() as Application;
  express.set('trust proxy', hops);
}

/** HTTP setup shared by the real server and the e2e tests, so both behave identically. */
export function configureApp(app: INestApplication): void {
  app.useLogger(app.get(Logger));
  applyTrustProxy(app, app.get(ConfigService<Env, true>).get('TRUST_PROXY', { infer: true }));
  app.setGlobalPrefix(API_PREFIX);
  app.use(cookieParser());
  app.enableShutdownHooks();
}

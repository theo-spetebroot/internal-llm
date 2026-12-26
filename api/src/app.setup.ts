import type { INestApplication } from '@nestjs/common';
// Not exported by the package root, although callers pass it as a plain object.
import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface.js';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import type { Application } from 'express';
import helmet from 'helmet';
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

/**
 * Security headers of the API, set by helmet on every response (errors and streams included).
 * Tuned for a JSON API that only ever answers to the web client through the Nginx of the same
 * origin:
 * - no `Content-Security-Policy`: it protects documents, and the API serves none but the Swagger
 *   UI, whose inline script a strict policy would break. The policy of the web client is Nginx's
 *   (#27);
 * - no `Strict-Transport-Security`: it is only honoured over HTTPS, which is terminated in front
 *   of the API, so it belongs to that proxy, and `includeSubDomains` would bind the whole domain;
 * - `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`: nothing here is meant to be
 *   framed, and no address of the API has any use to a third party.
 * Everything else keeps helmet's defaults (`nosniff`, same-origin `Cross-Origin-*-Policy`,
 * no `X-Powered-By`, …).
 */
export const SECURITY_HEADERS = helmet({
  contentSecurityPolicy: false,
  strictTransportSecurity: false,
  frameguard: { action: 'deny' },
  referrerPolicy: { policy: 'no-referrer' },
});

/** HTTP setup shared by the real server and the e2e tests, so both behave identically. */
export function configureApp(app: INestApplication): void {
  app.useLogger(app.get(Logger));
  applyTrustProxy(app, app.get(ConfigService<Env, true>).get('TRUST_PROXY', { infer: true }));
  app.setGlobalPrefix(API_PREFIX);
  app.use(SECURITY_HEADERS);
  app.use(cookieParser());
  app.enableShutdownHooks();
}

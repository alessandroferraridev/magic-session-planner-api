/**
 * Vercel serverless entry (Build Output API via @workflow/nest). Imports the
 * compiled app from dist/ so SWC-emitted decorator metadata is preserved.
 * The Workflow queue consumer is emitted as a separate function.
 */
import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
// @ts-expect-error compiled output, produced by `nest build` before bundling
import { createApp } from '../dist/app.setup.js';
// @ts-expect-error compiled output, produced by `nest build` before bundling
import { loadConfig } from '../dist/config/app-config.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let ready: Promise<Handler> | undefined;

async function createHandler(): Promise<Handler> {
  const app = await createApp(loadConfig(process.env));
  return app.getHttpAdapter().getInstance() as Handler;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  ready ??= createHandler();
  const instance = await ready;
  return instance(req, res);
}

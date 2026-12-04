import { buildApp } from './app';
import { config } from './config';

const { app, rt } = await buildApp();
await app.listen({ port: config.port, host: config.host });
rt.bridge.ensureSipRouting().catch((e) => app.log.error({ err: e }, 'Could not set up SIP routing on LiveKit'));

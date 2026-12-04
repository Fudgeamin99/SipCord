import { buildApp } from './app';
import { config } from './config';

const { app, rt } = await buildApp();
await app.listen({ port: config.port, host: config.host });
// The voice server may still be starting (e.g. all containers start together), so keep trying for ~5 minutes.
const setUpSipRouting = (attempt = 1): void => {
  rt.bridge.ensureSipRouting().catch((e) => {
    if (attempt >= 30) return app.log.error({ err: e }, 'Could not set up SIP routing on LiveKit');
    app.log.warn(`Voice server not ready yet (${e?.message ?? e}); retrying SIP routing setup in 10 s`);
    setTimeout(() => setUpSipRouting(attempt + 1), 10_000).unref();
  });
};
setUpSipRouting();

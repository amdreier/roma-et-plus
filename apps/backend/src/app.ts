import { createHttpApp, finishHttpApp } from '@rep/common';
import { serverStatusResponseSchema } from '@rep/contracts';
import type { MinecraftStatusPort } from '@rep/integrations';

export function createBackend(options: {
  release: string;
  frontendSecret: string;
  minecraft: MinecraftStatusPort;
}) {
  const { app, log, requireFrontend } = createHttpApp({
    service: 'backend',
    release: options.release,
    frontendSecret: options.frontendSecret,
  });
  app.use(requireFrontend);
  app.get('/server/status', async (_req, res) => {
    res.json(serverStatusResponseSchema.parse({ data: await options.minecraft.status() }));
  });
  finishHttpApp(app, log);
  return { app, log };
}

import { tsImport } from 'tsx/esm/api';

export async function startApp(options) {
  const { syntheticApp } = await tsImport('../../src/web/synthetic-app.ts', import.meta.url);
  const { webServer, listen } = await tsImport('../../src/web/server.ts', import.meta.url);
  const { profile, run } = syntheticApp(options);
  const server = webServer(profile, run);
  await listen(server, 0);
  return server;
}

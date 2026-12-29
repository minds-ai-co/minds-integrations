import { mkdirSync, rmdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { previewHandler, towerStagingServices } from './figma-staging.js';

// Manual prototype only. The Mac forwards its loopback port to a single
// private Unix socket, never to a network listener on the shared machine.
const directory = process.argv[2];
if (!/^\/tmp\/minds-figma-[A-F0-9-]{36}$/i.test(directory)) throw new Error('Use the Mac starter.');
try {
  const services = towerStagingServices();
  await services.forecast();
  mkdirSync(directory, { mode: 0o700 });
  const server = createServer(previewHandler(services));
  server.on('close', () => rmdirSync(directory));
  server.listen(directory + '/bridge.sock', () => console.log('Minds ist bereit. Öffne das Plugin in Figma. Zum Beenden Ctrl+C drücken.'));
  const stop = () => { server.close(); server.closeAllConnections(); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop);
} catch {
  console.error('Die Verbindung zu Mosaic auf Staging konnte nicht geprüft werden.');
  process.exitCode = 1;
}

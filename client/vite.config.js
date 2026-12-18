import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveApiProxyTarget(mode) {
  const clientEnv = loadEnv(mode, __dirname, '');
  if (clientEnv.VITE_API_URL) {
    return clientEnv.VITE_API_URL.replace(/\/$/, '');
  }

  const serverEnvPath = path.resolve(__dirname, '../server/.env');
  if (fs.existsSync(serverEnvPath)) {
    const content = fs.readFileSync(serverEnvPath, 'utf8');
    const portMatch = content.match(/^\s*PORT\s*=\s*(\d+)\s*$/m);
    if (portMatch) {
      return `http://localhost:${portMatch[1]}`;
    }
  }

  return 'http://localhost:5000';
}

export default defineConfig(({ mode }) => {
  const apiTarget = resolveApiProxyTarget(mode);

  return {
    plugins: [react()],
    server: {
      host: true,
      allowedHosts: true,
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          timeout: 180000,
          proxyTimeout: 180000,
          configure: (proxy) => {
            proxy.on('error', (_err, _req, res) => {
              if (res && typeof res.writeHead === 'function' && !res.headersSent) {
                res.writeHead(503, { 'Content-Type': 'application/json' });
                res.end(
                  JSON.stringify({
                    ok: false,
                    errorCode: 'BACKEND_UNAVAILABLE',
                    error: `SpendFlow API server is unreachable at ${apiTarget}. Start or restart the backend and Vite dev servers.`
                  })
                );
              }
            });
          }
        }
      }
    }
  };
});

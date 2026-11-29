/* ==========================================================================
   F.R.I.D.A.Y. // AGENT PLUGIN (dev + preview server middleware)
   --------------------------------------------------------------------------
   Composes same-origin security guards, background runtime lifecycles
   (scheduler, app index, MCP servers, folder watchers), and modular API
   route groups under server/routes/.
   ========================================================================== */

import { createChat } from './server/lib/providers.js';
import { primeStartAppsCache } from './server/lib/app-launcher.js';
import { installOriginGuard } from './server/middleware/origin-guard.js';
import { installApiAuth } from './server/middleware/api-auth.js';
import { startScheduler, stopScheduler } from './server/lib/scheduler.js';
import { runScheduledTask } from './server/lib/scheduled-task.js';
import { notify } from './server/lib/notify.js';
import { stopAllWatchers } from './server/lib/knowledge-watcher.js';
import { applySettingsToEnv } from './server/lib/settings.js';
import { closeAllMcpServers, connectEnabledServers } from './server/lib/mcp-client.js';
import { registerAgentRoute } from './server/routes/agent-sse.js';
import { registerWorkspaceRoutes } from './server/routes/workspace-routes.js';
import { registerAutomationRoutes } from './server/routes/automation-routes.js';
import { registerSystemRoutes } from './server/routes/system-routes.js';

/** A due job becomes a native OS notification + HUD toast + spoken line. */
function deliverReminder(job) {
  if (job.action && typeof job.action.skill === 'string') return runScheduledTask(job);
  return notify({ title: 'F.R.I.D.A.Y. REMINDER', body: job.text, speak: true, jobId: job.id });
}

export default function fridayAgentPlugin(env = {}, options = {}) {
  const getChat = () => options.chat || createChat(applySettingsToEnv(env));

  function attach(server) {
    installOriginGuard(server);
    installApiAuth(server);

    if (options.primeApps !== false) primeStartAppsCache();
    if (options.startScheduler !== false) startScheduler({ onFire: deliverReminder });
    if (options.connectMcp !== false) connectEnabledServers().catch(() => {});

    server.httpServer?.once('close', () => {
      stopScheduler();
      stopAllWatchers();
      closeAllMcpServers();
    });

    registerAgentRoute(server, getChat);
    registerSystemRoutes(server);
    registerWorkspaceRoutes(server);
    registerAutomationRoutes(server);
  }

  return {
    name: 'friday-agent',
    configureServer(server) { attach(server); },
    configurePreviewServer(server) { attach(server); }
  };
}

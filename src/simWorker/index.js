// Worker entry points for the autonomous motorsport sim (DESIGN.md §5.1).
//
//   handleSimAPI(request, env, url, { json, isAuthorized })  → Response | null   (wired from src/worker.js)
//   scheduledHandler(controller, env, ctx)                    → hourly cron "7 * * * *"
//
// The sim core (src/sim/step.js, templates, static seed) is loaded lazily by cron.js only when a day is
// stepped or the universe is seeded, so the public read routes never depend on it.

import { handlePublicRoute } from './routes.js';
import { handleAdminRoute } from './admin.js';
import { runDueDays } from './cron.js';

export { runDueDays };

export async function handleSimAPI(request, env, url, helpers) {
  if (url.pathname !== '/api/sim' && !url.pathname.startsWith('/api/sim/')) return null;
  const { json } = helpers;
  try {
    if (url.pathname.startsWith('/api/sim/admin/')) {
      return (await handleAdminRoute(request, env, url, helpers)) || json({ error: 'Not found' }, 404);
    }
    return (await handlePublicRoute(request, env, url, helpers)) || json({ error: 'Not found' }, 404);
  } catch (err) {
    if (/no such table/i.test(String(err && err.message))) return json({ error: 'Simulation schema not applied' }, 503);
    return json({ error: 'Simulation API error', detail: String(err && err.message) }, 500);
  }
}

export async function scheduledHandler(controller, env, ctx) {
  const work = runDueDays(env, { trigger: 'cron' }).catch((err) => {
    console.error('sim cron failed', err);
  });
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
  else await work;
}

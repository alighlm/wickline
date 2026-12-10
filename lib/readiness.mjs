// This check is served only behind the owner session. Keep the public Docker
// liveness probe independent of market providers and Telegram availability.
export function readiness({ profile, preferences, worker }) {
  const check = (service, inspect) => {
    if (!service) return 'missing';
    try { inspect(); return 'ok'; }
    catch { return 'unavailable'; }
  };
  const checks = {
    profile: check(profile, () => profile.snapshot('')),
    preferences: check(preferences, () => preferences.snapshot()),
    worker: check(worker, () => worker.status()),
  };
  return { ready: Object.values(checks).every(value => value === 'ok'), checks };
}

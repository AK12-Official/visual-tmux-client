import { pathToFileURL } from 'node:url';

// A deliberately skipped application suite is valid only for confirmed docs.
// Desktop release packaging runs only on release tags and must succeed there.
export function assertCIStatus(needs, isTag = false) {
  if (needs.changes?.result !== 'success') {
    throw new Error('Change classification and lightweight checks must succeed');
  }
  const full = needs.changes.outputs?.full;
  if (full !== 'true' && full !== 'false') {
    throw new Error('Missing or invalid change classification');
  }
  if (isTag && full !== 'true') {
    throw new Error('Release tags must run full CI');
  }
  const expected = full === 'true' ? 'success' : 'skipped';
  for (const job of ['validate', 'package', 'assemble']) {
    if (needs[job]?.result !== expected) {
      throw new Error(`${job}: expected ${expected}, got ${needs[job]?.result ?? 'missing'}`);
    }
  }
  const expectedDesktop = isTag ? 'success' : 'skipped';
  if (needs['package-desktop']?.result !== expectedDesktop) {
    throw new Error(`package-desktop: expected ${expectedDesktop}, got ${needs['package-desktop']?.result ?? 'missing'}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rawIsTag = process.env.IS_TAG;
  if (rawIsTag !== 'true' && rawIsTag !== 'false') {
    throw new Error('Missing or invalid IS_TAG');
  }
  assertCIStatus(JSON.parse(process.env.NEEDS_JSON ?? '{}'), rawIsTag === 'true');
  console.log('All required CI checks passed');
}

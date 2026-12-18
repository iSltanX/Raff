// The areas a later phase fills (conventions §3): each `src/js/<area>/index.js`
// exports `register(registry)` and adds its actions there. Called once when
// the panel starts; an area that fails to register is reported and skipped,
// so it can never take the panel down with it.

import { registry } from './registry.js';
import { register as tools } from '../tools/index.js';
import { register as transforms } from '../transforms/index.js';
import { register as templates } from '../templates/index.js';
import { register as privacy } from '../privacy/index.js';
import { register as presentation } from '../presentation/index.js';

export const AREAS = Object.freeze({ tools, transforms, templates, privacy, presentation });

let registered = false;

export function registerAreas(target = registry) {
  if (registered) return;
  registered = true;
  for (const [name, register] of Object.entries(AREAS)) {
    try {
      register(target);
    } catch (err) {
      console.error(`raff: the ${name} area did not register`, err);
    }
  }
}

// The panel's «transforms» area: the custom transforms add their actions here, through the
// registry they are handed (src/js/actions/registry.js), and nowhere else —
// `src/js/actions/areas.js` calls this once when the panel starts.
//
// Empty until the phase that owns this area fills it (conventions §3).

/** Adds this area's actions to `registry` (`registerAction` and friends). */
export function register(registry) {
  void registry;
}

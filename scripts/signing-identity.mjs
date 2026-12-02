// The identity a built Raff.app is re-signed with after the icon patch
// (apply-app-icon.mjs): the one `tauri build` signed it with, given as
// `APPLE_SIGNING_IDENTITY` — a release's stable certificate (ت١١١), which
// keeps the Accessibility permission across updates — or ad-hoc (`-`) when
// none is given, as tauri.conf.json's `signingIdentity` says.

/** `env.APPLE_SIGNING_IDENTITY`, trimmed, or `-` when it is absent or blank. */
export function resignIdentity(env = process.env) {
  const identity = (env.APPLE_SIGNING_IDENTITY ?? '').trim();
  return identity === '' ? '-' : identity;
}

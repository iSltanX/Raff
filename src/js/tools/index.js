// The panel's «tools» area (3.4): the content and picture tools add their
// actions here, through the registry they are handed, and nowhere else —
// `src/js/actions/areas.js` calls this once when the panel starts. The card
// they open (`view.js`) needs the page, so it is loaded when one is run.

import { toolsFor } from './kinds.js';

/** `[action id, tool it belongs to, label key]`, in the menu's order. */
export const TOOL_ACTIONS = Object.freeze([
  ['tools:ocr', 'ocr', 'tools.ocr.action'],
  ['tools:extract', 'extract', 'tools.extract.action'],
  ['tools:color', 'color', 'tools.color.action'],
  ['tools:link', 'link', 'tools.link.action'],
  ['tools:json-format', 'json', 'tools.json.format'],
  ['tools:json-compact', 'json', 'tools.json.compact'],
  ['tools:path', 'path', 'tools.path.action'],
]);

/** Adds this area's actions to `registry` (`registerAction` and friends). */
export function register(registry) {
  for (const [id, tool, label] of TOOL_ACTIONS) {
    registry.registerAction({
      id,
      group: 'tools',
      label,
      applies: (ctx) => toolsFor(ctx?.item, { asText: ctx?.asText }).has(tool),
      run: async (ctx) => (await import('./view.js')).runTool(id, ctx.item),
    });
  }
}

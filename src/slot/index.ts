/**
 * slot: pins each request to one of Ollama's parallel slots, so a conversation keeps the slot that
 * holds its cache. Ollama picks a slot per request and can move a conversation to another one, even
 * with nothing else running. On models that can't reuse part of another slot's cache (sliding-window
 * or hybrid/recurrent attention: Gemma 4, Qwen4) every move re-reads the whole prompt, which takes
 * minutes on a long session and slows anything using the other slot.
 *
 * It adds `id_slot` to the request body for the configured providers' local models, never for a
 * `*-cloud` one. Ollama has to forward the field to llama-server: stock Ollama drops it
 * (ollama/ollama#20227), and a slot outside 0 to OLLAMA_NUM_PARALLEL-1 fails the request.
 *
 * Off by default. `/slot` shows this session's slot, `/slot N` moves the session to slot N, `/slot off`
 * stops pinning it and `/slot reset` goes back to the configured one, so two sessions can use two slots.
 */

import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { loadConfig } from '../config.ts';

/** Ollama's cloud models (`gpt-oss:120b-cloud`, `gemma4:31b-cloud`) run elsewhere: nothing to pin. */
const CLOUD = /[:-]cloud$/;

/** The payload with `id_slot` added, or undefined to leave it as it is. */
export function pinPayload(payload: unknown, slot: number | undefined): unknown {
  if (slot === undefined || !payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  return { ...(payload as Record<string, unknown>), id_slot: slot };
}

/** `/slot`'s argument: a slot number, 'off', 'reset', '' to show, or an error message. */
export function parseSlotArg(arg: string): { slot: number } | { off: true } | { reset: true } | { show: true } | { error: string } {
  const a = arg.trim().toLowerCase();
  if (a === '') return { show: true };
  if (a === 'off') return { off: true };
  if (a === 'reset') return { reset: true };
  if (/^\d+$/.test(a)) return { slot: Number(a) };
  return { error: `/slot takes a slot number (0 or more), "off" or "reset", not "${arg.trim()}"` };
}

export default function (pi: ExtensionAPI) {
  const settings = loadConfig().slot;
  if (!settings.enabled) return;

  let slot: number | undefined = settings.id;
  const pinned = (model: ExtensionContext['model']) =>
    !!model && settings.providers.includes(model.provider) && !CLOUD.test(model.id);
  const showStatus = (ctx: ExtensionContext) => {
    if (ctx.hasUI) ctx.ui.setStatus('slot', slot === undefined ? undefined : `slot ${slot}`);
  };

  pi.on('session_start', (_event, ctx) => showStatus(ctx));
  pi.on('before_provider_request', (event, ctx) => (pinned(ctx.model) ? pinPayload(event.payload, slot) : undefined));

  pi.registerCommand('slot', {
    description: 'Show or set the Ollama slot this session pins its requests to: /slot [N|off|reset]',
    getArgumentCompletions: (prefix) =>
      ['off', 'reset'].filter((s) => s.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (args, ctx) => {
      const parsed = parseSlotArg(args);
      const say = (message: string, type: 'info' | 'warning' = 'info') => ctx.ui.notify(message, type);
      if ('error' in parsed) return say(parsed.error, 'warning');
      if ('slot' in parsed) slot = parsed.slot;
      else if ('off' in parsed) slot = undefined;
      else if ('reset' in parsed) slot = settings.id;
      showStatus(ctx);
      const where = pinned(ctx.model)
        ? ''
        : ` (the current model, ${ctx.model?.provider ?? '?'}/${ctx.model?.id ?? '?'}, isn't pinned: only local ${settings.providers.join(', ')} models are)`;
      say(slot === undefined ? `Not pinning: Ollama picks the slot${where}` : `Requests go to slot ${slot}${where}`);
    },
  });
}

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import slot, { parseSlotArg, pinPayload } from '../../src/slot/index.ts';

const LOCAL = { provider: 'ollama', id: 'qwen4-35b-a3b-lib-128k:latest' };

/** slot loaded against a fake pi with the given tacklebox.json `slot` section. */
function setup(config?: object) {
  const agent = mkdtempSync(join(tmpdir(), 'tacklebox-'));
  if (config) writeFileSync(join(agent, 'tacklebox.json'), JSON.stringify({ slot: config }));
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  const commands = new Map<string, any>();
  process.env.PI_CODING_AGENT_DIR = agent;
  try {
    slot({
      on: (name: string, h: any) => void handlers.set(name, h),
      registerCommand: (name: string, c: any) => void commands.set(name, c),
    } as never);
  } finally {
    delete process.env.PI_CODING_AGENT_DIR;
  }
  const notes: string[] = [];
  const status = new Map<string, string | undefined>();
  const ctx = {
    model: LOCAL as { provider: string; id: string } | undefined,
    hasUI: true,
    ui: { notify: (m: string) => void notes.push(m), setStatus: (k: string, v: string | undefined) => void status.set(k, v) },
  };
  const request = (payload: unknown = { model: 'm', messages: [] }) => handlers.get('before_provider_request')?.({ payload }, ctx);
  const command = (args: string) => commands.get('slot').handler(args, ctx);
  return { handlers, commands, ctx, notes, status, request, command };
}

test('off by default, so stock Ollama never gets a slot it might not have', () => {
  const { handlers, commands } = setup();
  assert.equal(handlers.size, 0);
  assert.equal(commands.size, 0);
});

test('pins local Ollama requests to the configured slot, slot 0 included', () => {
  assert.deepEqual(setup({ enabled: true }).request(), { model: 'm', messages: [], id_slot: 2 });
  assert.deepEqual(setup({ enabled: true, id: 0 }).request(), { model: 'm', messages: [], id_slot: 0 });
});

test('leaves cloud models, other providers and odd payloads alone', () => {
  const s = setup({ enabled: true });
  for (const model of [
    { provider: 'ollama', id: 'gpt-oss:120b-cloud' },
    { provider: 'ollama', id: 'gemma4:31b-cloud' },
    { provider: 'anthropic', id: 'claude-x' },
    undefined,
  ]) {
    s.ctx.model = model;
    assert.equal(s.request(), undefined, JSON.stringify(model));
  }
  s.ctx.model = LOCAL;
  assert.equal(s.request('text'), undefined);
  assert.equal(s.request([1]), undefined);
  assert.equal(s.request(null), undefined);
});

test('the providers setting decides who is pinned', () => {
  const s = setup({ enabled: true, providers: ['lmstudio'] });
  assert.equal(s.request(), undefined);
  s.ctx.model = { provider: 'lmstudio', id: 'gemma' };
  assert.equal((s.request() as any).id_slot, 2);
});

test('/slot moves this session, turns pinning off and back, and shows it in the footer', async () => {
  const s = setup({ enabled: true });
  s.handlers.get('session_start')?.({}, s.ctx);
  assert.equal(s.status.get('slot'), 'slot 2');

  await s.command('1');
  assert.equal((s.request() as any).id_slot, 1);
  assert.equal(s.status.get('slot'), 'slot 1');
  assert.match(s.notes.at(-1)!, /slot 1/);

  await s.command('off');
  assert.equal(s.request(), undefined);
  assert.equal(s.status.get('slot'), undefined);
  assert.match(s.notes.at(-1)!, /Not pinning/);

  await s.command('reset');
  assert.equal((s.request() as any).id_slot, 2);

  await s.command('nope');
  assert.equal((s.request() as any).id_slot, 2, 'a bad argument changes nothing');
  assert.match(s.notes.at(-1)!, /slot number/);
});

test('/slot says when the current model is not one it pins', async () => {
  const s = setup({ enabled: true });
  s.ctx.model = { provider: 'ollama', id: 'gpt-oss:120b-cloud' };
  await s.command('');
  assert.match(s.notes.at(-1)!, /isn't pinned/);
});

test('pinPayload and parseSlotArg', () => {
  assert.equal(pinPayload({ a: 1 }, undefined), undefined);
  assert.deepEqual(pinPayload({ a: 1, id_slot: 9 }, 0), { a: 1, id_slot: 0 });
  assert.deepEqual(parseSlotArg(' 3 '), { slot: 3 });
  assert.deepEqual(parseSlotArg('OFF'), { off: true });
  assert.deepEqual(parseSlotArg(''), { show: true });
  assert.ok('error' in parseSlotArg('-1'));
  assert.ok('error' in parseSlotArg('1.5'));
});

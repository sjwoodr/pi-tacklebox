import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runLoop } from '../../src/loop/loop.ts';
import { checkModels, runWorkflow, validateWorkflow, type Workflow } from '../../src/loop/workflow.ts';
import { FAKE_PI, fakePi, gitRepo, testConfig } from './helpers.ts';

const log = (file: string) => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('validation names each problem', () => {
  const errs = (w: unknown, main = false) => validateWorkflow(w, { mainModel: main }).join(' | ');
  assert.match(errs({ nodes: [] }), /non-empty "nodes"/);
  assert.match(errs({ nodes: [{ id: 'a', agent: 'wizard', prompt: 'x' }] }), /agent "wizard" is not a role/);
  assert.match(errs({ nodes: [{ id: 'a', agent: 'implementer', prompt: 'x', after: ['b'] }, { id: 'b', agent: 'implementer', prompt: 'y' }] }), /after "b", which isn't an earlier node/);
  assert.match(errs({ nodes: [{ id: 'a', agent: 'implementer', prompt: 'x' }, { id: 'a', agent: 'implementer', prompt: 'y' }] }), /duplicate id "a"/);
  assert.match(errs({ nodes: [{ id: 'a', agent: 'implementer', prompt: 'use {zz}' }] }), /no agent or checks node "zz"/);
  assert.match(errs({ nodes: [{ id: 'a', agent: 'implementer', prompt: 'x' }, { id: 'b', agent: 'implementer', prompt: '{a.patch}' }] }), /needs "a" to be an agent node with "workspace": "own"/);
  assert.match(errs({ nodes: [{ id: 'r', until: 'clean', repeat: [{ id: 'a', agent: 'implementer', prompt: 'x' }] }] }), /needs a step with a verdict: give the checking step "verdict": true/);
  assert.match(errs({ nodes: [{ id: 'a', agent: 'main', prompt: 'x' }] }), /"main" needs a main model/);
  assert.equal(errs({ nodes: [{ id: 'a', agent: 'main', prompt: 'x' }] }, true), '');
  assert.match(errs({ nodes: [{ id: 'a', checks: 'gates', onFail: { fix: 'nope' } }] }), /onFail.fix "nope" is not an agent node/);
  // A checks node's output and any node's saved file are variables; a command takes only {task} and {round}.
  assert.equal(errs({ nodes: [{ id: 'c', checks: ['echo {task} {round} ${HOME} {print}'] }, { id: 'a', agent: 'implementer', prompt: '{c} {c.file} {a.file}' }] }), '');
  assert.match(errs({ nodes: [{ id: 'a', agent: 'implementer', prompt: 'x' }, { id: 'c', checks: ['echo {a}'] }] }), /a command can't use \{a\}: only \{task\} and \{round\}/);
  assert.match(errs({ nodes: [{ id: 'c', checks: ['true'] }, { id: 'a', agent: 'implementer', prompt: '{c.patch}' }] }), /\{c\.patch\} needs "c" to be an agent node with "workspace": "own"/);
  assert.match(errs({ nodes: [{ id: 'c', checks: ['true'], stopOnFail: 'yes' }] }), /"stopOnFail" must be true or false/);
  assert.match(errs({ nodes: [{ id: 'c', checks: ['true'], setsCwd: 'yes' }] }), /"setsCwd" must be true or false/);
  assert.match(errs({ nodes: [{ id: 'a', agent: 'implementer', prompt: 'x' }, { id: 'c', checks: ['true'], setsCwd: true }] }), /only the first node can set the run's directory/);
  assert.match(errs({ nodes: [{ id: 'c', checks: ['true'], setsCwd: true }, { id: 'a', agent: 'implementer', prompt: 'x', after: [] }] }), /"a": "after": \[\] would start it before "c" sets the run's directory/);
  assert.equal(errs({ nodes: [{ id: 'c', checks: ['true'], setsCwd: true }, { id: 'a', agent: 'implementer', prompt: 'x' }, { id: 'b', agent: 'implementer', prompt: 'y', after: ['c'] }] }), '');
  assert.equal(errs({ gates: false, nodes: [{ id: 'c', checks: ['true'] }] }), '');
  assert.match(errs({ gates: 'no', nodes: [{ id: 'c', checks: ['true'] }] }), /"gates" must be true or false/);
  assert.match(errs({ gates: false, nodes: [{ id: 'r', until: 'clean', max: 2, repeat: [{ id: 'v', agent: 'reviewer', prompt: 'x' }, { id: 'c', checks: 'gates' }] }] }), /"c": "checks": "gates" in a workflow with "gates": false/);
});

test('nodes with no dependency between them run at the same time; a later node gets both outputs', async () => {
  const { dir, log: file } = fakePi({ implementer: { turns: 3, delayMs: 60, echoPrompt: true } });
  const wf: Workflow = { nodes: [
    { id: 'a', agent: 'implementer', prompt: 'do A' },
    { id: 'b', agent: 'ollama/other:model', prompt: 'do B', after: [] },
    { id: 'z', agent: 'implementer', prompt: 'combine [{a}] [{b}]', after: ['a', 'b'] },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'finished');
  // Each pi process logs its pid; find a, b and z by what they were asked, not by the order they started.
  const entries = log(file);
  const pidOf = (prompt: string) => entries.find((e) => e.cmd === 'prompt' && e.message.startsWith(prompt))!.pid;
  const at = (pid: number, cmd: string) => entries.find((e) => e.pid === pid && e.cmd === cmd)!;
  const [a, b, z] = [pidOf('do A'), pidOf('do B'), pidOf('combine')];
  assert.equal(entries.filter((e) => e.cmd === 'start').length, 3);
  assert.ok(at(b, 'start').ts < at(a, 'exit').ts && at(a, 'start').ts < at(b, 'exit').ts, 'a and b overlapped');
  assert.ok(at(b, 'start').args.includes('ollama/other:model'), 'a model pattern is used as given');
  assert.equal(entries.find((e) => e.pid === z && e.cmd === 'prompt').message, 'combine [OUT:do A] [OUT:do B]');
  assert.ok(at(z, 'start').ts >= Math.max(at(a, 'exit').ts, at(b, 'exit').ts), 'z waited for both');
});

test('an own workspace keeps the repo untouched and leaves a patch the next step can use', async () => {
  const { dir, log: file } = fakePi({ implementer: { turns: 1, writeFile: 'idea.txt', echoPrompt: true } });
  const repo = gitRepo();
  const wf: Workflow = { nodes: [
    { id: 'try', agent: 'implementer', prompt: 'try it', workspace: 'own' },
    { id: 'judge', agent: 'reviewer', role: 'helper', verdict: false, workspace: 'copy', prompt: 'look at {try.patch}' },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: repo, config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.ok(!existsSync(join(repo, 'idea.txt')), 'the repo is untouched');
  const patch = r.steps.find((s) => s.id === 'try')!.patchFile!;
  assert.match(readFileSync(patch, 'utf8'), /idea\.txt/);
  const judgePrompt = log(file).filter((e) => e.cmd === 'prompt').map((e) => e.message).find((m) => m.startsWith('look at'));
  assert.equal(judgePrompt, `look at ${patch}`);
});

test('checks with their own commands; a failure goes to the named step', async () => {
  const { dir } = fakePi({ implementer: { turns: 1, writeFile: 'w.txt' } });
  const wf: Workflow = { nodes: [
    { id: 'build', agent: 'implementer', prompt: 'build' },
    { id: 'verify', checks: ['test "$(wc -l < w.txt)" -ge 2'], onFail: { fix: 'build', times: 2 } },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.deepEqual(r.steps.map((s) => s.label), ['build', 'fix failed checks']);
  assert.equal(r.steps[1].gates?.[0].ok, true);
});

test('a checks step can set up for the rest: {task} goes in quoted, its output and file come out as {id} and {id.file}', async () => {
  const { dir, log: file } = fakePi({ implementer: { turns: 1, texts: ['read it'] } });
  const task = "it's $(touch pwned) `id` ; done";
  const wf: Workflow = { nodes: [
    { id: 'setup', checks: ['printf "got[%s] round %s\\n" {task} {round}'], stopOnFail: true },
    { id: 'use', agent: 'implementer', prompt: 'SETUP:{setup}FILE:{setup.file}', workspace: 'copy' },
    { id: 'after', agent: 'implementer', prompt: 'prev at {use.file}', workspace: 'copy' },
  ] };
  const cwd = gitRepo();
  const r = await runWorkflow({ workflow: wf, name: 'test', task, cwd, config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'finished');
  assert.ok(!existsSync(join(cwd, 'pwned')), 'the task is one quoted word, never run');
  const prompts = log(file).filter((e) => e.cmd === 'prompt').map((e) => e.message as string);
  const setupFile = join(r.sessionDir, 'setup-r0.txt');
  assert.equal(readFileSync(setupFile, 'utf8'), `got[${task}] round 0\n`);
  assert.ok(prompts.includes(`SETUP:got[${task}] round 0\nFILE:${setupFile}`), prompts.join(' | '));
  assert.ok(prompts.includes(`prev at ${r.steps[0].outputFile}`));
});

test('stopOnFail: a failed setup stops the run before any later step', async () => {
  const { dir, log: file } = fakePi({ implementer: { turns: 1 } });
  const wf: Workflow = { nodes: [
    { id: 'setup', checks: ['echo "merge conflicts" >&2; exit 4'], stopOnFail: true },
    { id: 'use', agent: 'implementer', prompt: 'x {setup}' },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'error');
  assert.match(r.detail, /setup: `echo "merge conflicts" >&2; exit 4` failed \(exit 4\): merge conflicts/);
  assert.equal(r.steps.length, 0);
  assert.ok(!existsSync(file) || !log(file).some((e) => e.cmd === 'start'), 'no pi was started');
});

test('setsCwd: later steps, checks and the report use the directory the setup names', async () => {
  const { dir } = fakePi({ implementer: { turns: 1, writeFile: 'here.txt' } });
  const started = gitRepo();
  const named = gitRepo();
  const wf: Workflow = { gates: false, nodes: [
    { id: 'setup', checks: [`echo "LOOP_CWD=/nope"; echo noise; echo "LOOP_CWD=${named}"; echo done`], setsCwd: true },
    { id: 'a', agent: 'implementer', prompt: 'x' },
    { id: 'b', agent: 'implementer', prompt: 'y', after: ['setup'] },
    { id: 'where', checks: ['pwd'], after: ['a', 'b'] },
  ] };
  const events: string[] = [];
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: started, config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI, onEvent: (e) => { if (e.kind === 'cwd') events.push(e.dir); } });
  assert.equal(r.outcome, 'finished', r.detail);
  // a and b run at the same time, so either may write first.
  assert.deepEqual(readFileSync(join(named, 'here.txt'), 'utf8').trim().split('\n').sort(), ['call 0', 'call 1'], 'both steps worked in the named directory');
  assert.ok(!existsSync(join(started, 'here.txt')), 'and not where pi started');
  assert.equal(readFileSync(join(r.sessionDir, 'where-r0.txt'), 'utf8').trim(), named);
  assert.deepEqual(events, [named], 'the last LOOP_CWD line counts');
  assert.equal(r.workDir, named);
  assert.match(r.markdown, new RegExp(`Worked in \`${named}\``));
});

test('setsCwd: no usable directory stops the run before any step starts', async () => {
  const { dir, log: file } = fakePi({ implementer: { turns: 1 } });
  const run = (cmd: string) => runWorkflow({
    workflow: { gates: false, nodes: [{ id: 'setup', checks: [cmd], setsCwd: true }, { id: 'a', agent: 'implementer', prompt: 'x' }] },
    name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI,
  });
  const none = await run('echo set up');
  assert.equal(none.outcome, 'error');
  assert.match(none.detail, /setup: printed no LOOP_CWD=<directory> line/);
  const relative = await run('echo LOOP_CWD=some/dir');
  assert.match(relative.detail, /LOOP_CWD=some\/dir is not an absolute path to a directory/);
  const missing = await run(`echo LOOP_CWD=${join(dir, 'no-such-dir')}`);
  assert.match(missing.detail, /is not an absolute path to a directory/);
  const failed = await run(`echo LOOP_CWD=${dir}; exit 3`);
  assert.match(failed.detail, /setup: .* failed \(exit 3\)/, 'a failed setsCwd setup stops even without stopOnFail');
  for (const r of [none, relative, missing, failed]) assert.equal(r.steps.length, 0);
  assert.ok(!existsSync(file) || !log(file).some((e) => e.cmd === 'start'), 'no pi was started');
});

test('a check that cannot start fails as a check instead of ending the run', async () => {
  const { dir } = fakePi({ implementer: { turns: 1 } });
  const wf: Workflow = { nodes: [{ id: 'setup', checks: ['true'], stopOnFail: true }] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: join(dir, 'no-such-dir'), config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'error');
  assert.match(r.detail, /setup: `true` failed \(exit null\): could not run it: spawn bash ENOENT/);
});

test('"gates": false skips the final checks even when a step worked in the repo', async () => {
  const { dir } = fakePi({ implementer: { turns: 1 } });
  const wf: Workflow = { gates: false, nodes: [{ id: 'a', agent: 'implementer', prompt: 'x' }] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: ['false'] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'finished');
  assert.deepEqual(r.finalGates, [], 'gates: ["false"] would have failed if run');
  assert.match(r.markdown, /not run \(the workflow has "gates": false\)/);
});

test('a step that ends with no answer is asked once more; still empty, and used later, it stops the run', async () => {
  const wf: Workflow = { nodes: [
    { id: 'a', agent: 'implementer', prompt: 'look', workspace: 'copy' },
    { id: 'b', agent: 'implementer', prompt: 'use {a}', workspace: 'copy' },
  ] };
  // Asked again, it answers: the run goes on with that answer.
  const ok = fakePi({ implementer: { turns: 1, texts: [''] }, wrapUp: { texts: ['the answer'] } });
  const r1 = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(ok.dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r1.steps[0].text, 'the answer');
  assert.ok(log(ok.log).some((e) => e.cmd === 'prompt' && /You ended without writing an answer/.test(e.message)));
  assert.ok(log(ok.log).some((e) => e.cmd === 'prompt' && e.message === 'use the answer'));
  // Asked again, still nothing: the run stops before b.
  const bad = fakePi({ implementer: { turns: 1, texts: [''] }, wrapUp: { texts: [''] } });
  const r2 = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(bad.dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r2.outcome, 'error');
  assert.match(r2.detail, /^a gave no answer, even when asked again, and later steps use it$/);
  assert.equal(r2.steps.length, 1);
});

test('"main" runs on the conversation model', async () => {
  const { dir, log: file } = fakePi({ implementer: { turns: 1 } });
  const wf: Workflow = { nodes: [{ id: 'm', agent: 'main', prompt: 'hi' }] };
  await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI, mainModel: 'ollama/gemma4:latest' });
  assert.ok(log(file).find((e) => e.cmd === 'start').args.includes('ollama/gemma4:latest'));
});

test('the built-in review workflow reviews and reports the verdict', async () => {
  const { dir } = fakePi({ reviewer: { turns: 1, texts: ['[high] bug\nVERDICT: CHANGES'] } });
  const r = await runLoop({ task: 't', cwd: gitRepo(), workflow: 'review', config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'finished');
  assert.match(r.detail, /CHANGES \(0 critical, 1 high/);
  assert.deepEqual(r.steps.map((s) => s.label), ['review']);
});

test('a workflow named in tacklebox.json runs by name, and a broken one is refused when loaded', async () => {
  const { loopConfig } = await import('../../src/loop/settings.ts');
  const { dir } = fakePi({ implementer: { turns: 1 } });
  writeFileSync(join(dir, 'tacklebox.json'), JSON.stringify({ loop: { workflows: { quick: { nodes: [{ id: 'only', agent: 'implementer', prompt: '{task}' }] } } } }));
  const cfg = { ...loopConfig({}, dir), ...testConfig(join(dir, 'runs'), { gates: [] }), workflows: loopConfig({}, dir).workflows };
  const r = await runLoop({ task: 't', cwd: gitRepo(), workflow: 'quick', config: cfg, piCommand: FAKE_PI });
  assert.equal(r.workflow, 'quick');
  assert.deepEqual(r.steps.map((s) => s.label), ['only']);
  writeFileSync(join(dir, 'tacklebox.json'), JSON.stringify({ loop: { workflows: { broken: { nodes: [{ id: 'x', agent: 'nobody', prompt: 'p' }] } } } }));
  assert.throws(() => loopConfig({}, dir), /loop\.workflows\.broken: .*agent "nobody"/);
  await assert.rejects(runLoop({ task: 't', cwd: gitRepo(), workflow: 'missing', config: cfg, piCommand: FAKE_PI }), /no workflow named "missing"/);
});

test('a stop in one branch keeps later nodes from starting', async () => {
  const { dir, log: file } = fakePi({ reviewer: { turns: 1, texts: ['no verdict here'] }, implementer: { turns: 1 }, wrapUp: { text: 'still none' } });
  const wf: Workflow = { nodes: [
    { id: 'rev', agent: 'reviewer', prompt: 'review' },
    { id: 'after-rev', agent: 'implementer', prompt: 'never' },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: [] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'no verdict');
  assert.ok(!log(file).some((e) => e.cmd === 'prompt' && e.message === 'never'));
});

test('a step whose pi exits before its first turn stops the run as an error, with pi\'s message', async () => {
  const { dir, log: file } = fakePi({ implementer: { turns: 1, failStart: 'Error: Model "gpt-oss/gpt-oss:120b-cloud" not found.' } });
  const wf: Workflow = { nodes: [
    { id: 'story', agent: 'implementer', prompt: 'write it', workspace: 'copy' },
    { id: 'correct', agent: 'reviewer', role: 'helper', verdict: false, workspace: 'copy', prompt: 'correct {story}' },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs')), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'error');
  assert.match(r.detail, /story didn't run: Error: Model "gpt-oss\/gpt-oss:120b-cloud" not found/);
  assert.match(r.steps[0].error!, /not found/);
  assert.deepEqual(r.steps.map((s) => s.id), ['story'], 'the next step never starts with an empty {story}');
  assert.ok(!log(file).some((e) => e.cmd === 'prompt' && e.message.startsWith('correct')));
  assert.match(r.markdown, /FAILED: Error: Model/);
});

test('an own patch holds only what the step changed, not the repo\'s uncommitted work or the node_modules link', async () => {
  const { dir } = fakePi({ implementer: { turns: 1, writeFile: 'idea.txt' }, reviewer: { turns: 1 } });
  const repo = gitRepo();
  writeFileSync(join(repo, 'a.txt'), 'one\nwork in progress\n');
  writeFileSync(join(repo, 'untracked.txt'), 'mine\n');
  mkdirSync(join(repo, 'node_modules'));
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  const wf: Workflow = { nodes: [
    { id: 'try', agent: 'implementer', prompt: 'try it', workspace: 'own' },
    { id: 'idle', agent: 'reviewer', verdict: false, prompt: 'just answer', workspace: 'own', after: [] },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'test', task: 't', cwd: repo, config: testConfig(join(dir, 'runs')), piCommand: FAKE_PI });
  const patch = readFileSync(r.steps.find((s) => s.id === 'try')!.patchFile!, 'utf8');
  assert.match(patch, /idea\.txt/);
  assert.doesNotMatch(patch, /b\/a\.txt|untracked\.txt|node_modules|gitignore/);
  const idle = r.steps.find((s) => s.id === 'idle')!;
  assert.equal(idle.patchFile, undefined);
  assert.equal(idle.noChanges, true);
  assert.match(r.markdown, /no file changes/);
});

test('the report shows the last step\'s answer and the models that ran; every answer is saved; checks skip when no step used the repo', async () => {
  // Both steps run as the fake's "implementer" (a helper isn't told it reviews): one text per call, in order.
  const { dir } = fakePi({ implementer: { turns: 1, texts: ['Il était une fois un fromage.', 'Il était une fois un fromage, corrigé.'] } });
  const wf: Workflow = { nodes: [
    { id: 'story', agent: 'implementer', prompt: 'write', workspace: 'copy' },
    { id: 'correct', agent: 'reviewer', role: 'helper', verdict: false, prompt: 'correct {story}', workspace: 'copy' },
  ] };
  const r = await runWorkflow({ workflow: wf, name: 'flow', task: 't', cwd: gitRepo(), config: testConfig(join(dir, 'runs'), { gates: ['false'] }), piCommand: FAKE_PI });
  assert.equal(r.outcome, 'finished');
  assert.match(r.markdown, /## Output: correct \(rev\)\n\nIl était une fois un fromage, corrigé\./);
  assert.match(r.markdown, /Models: `fake\/impl`, `fake\/rev`\./);
  assert.equal(readFileSync(r.steps[0].outputFile!, 'utf8'), 'Il était une fois un fromage.\n');
  assert.deepEqual(r.finalGates, [], 'gates: ["false"] would have failed if run');
  assert.match(r.markdown, /not run \(no step worked in the repo\)/);
});

test('model names must match one pi model exactly; near misses get suggestions', () => {
  const known = [
    { provider: 'ollama', id: 'gpt-oss:120b-cloud' },
    { provider: 'ollama', id: 'gpt-oss:20b' },
    { provider: 'mac-lmstudio', id: 'qwen/qwen3.8-27b' },
    { provider: 'ollama', id: 'gemma4:latest' },
    { provider: 'other', id: 'gemma4:latest' },
  ];
  const cfg = testConfig('/tmp', { implementer: { model: 'ollama/gpt-oss:120b-cloud:low', tools: [], maxTurns: 1, maxMinutes: 1 }, reviewer: { model: 'qwen/qwen3.8-27b:off', tools: [], maxTurns: 1, maxMinutes: 1 } });
  const errs = (agents: string[], main?: string) =>
    checkModels({ nodes: agents.map((agent, i) => ({ id: `s${i}`, agent, prompt: 'x', after: [] })) }, cfg, main, known);
  assert.deepEqual(errs(['implementer', 'reviewer', 'mac-lmstudio/qwen/qwen3.8-27b:high', 'gpt-oss:20b']), [], 'exact names, bare unique ids and thinking levels pass');
  const [bad] = errs(['gpt-oss/gpt-oss:120b-cloud']);
  assert.match(bad, /"s0": pi has no model "gpt-oss\/gpt-oss:120b-cloud"; did you mean ollama\/gpt-oss:120b-cloud, ollama\/gpt-oss:20b\?/);
  assert.match(errs(['gpt-oss'])[0], /no model "gpt-oss"/, 'a partial name pi would resolve on its own is refused');
  assert.match(errs(['gemma4:latest'])[0], /more than one provider; name one: ollama\/gemma4:latest, other\/gemma4:latest/);
  assert.deepEqual(errs(['main']), [], 'no main model: validation reports that, not this');
  assert.match(errs(['main'], 'nope/x')[0], /main: pi has no model "nope\/x"/);
  const unset = testConfig('/tmp', { implementer: { model: '', tools: [], maxTurns: 1, maxMinutes: 1 } });
  assert.match(checkModels({ nodes: [{ id: 'a', agent: 'implementer', prompt: 'x' }] }, unset, undefined, known)[0], /implementer: no model set \(loop\.implementer\.model in tacklebox\.json\)/);
});

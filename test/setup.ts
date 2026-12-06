// Every test process starts with an empty pi agent dir, so the developer's own tacklebox.json (a
// sandbox that is on, say) never changes what a test runs. A test that needs settings sets its own.
//
// Each test process also gets its own temp root as TMPDIR, removed when it exits. os.tmpdir()
// reads TMPDIR on every call, so the temp dirs of the tests, the extensions and the processes they
// start all land there instead of piling up in /tmp.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'tacklebox-test-'));
process.env.TMPDIR = root;
process.on('exit', () => rmSync(root, { recursive: true, force: true }));

process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), 'tacklebox-agent-'));

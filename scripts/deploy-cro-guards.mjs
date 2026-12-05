import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from '../src/config.js';

if (process.argv.length !== 2) throw new Error('This deployment takes no arguments.');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv(path.join(root, '.env.deploy'));
const target = process.env.EMAIL_FALLBACK_DEPLOY_TARGET;
if (!/^[a-z_][a-z0-9_-]*@[a-z0-9.-]+$/i.test(target || '')) {
  throw new Error('Set EMAIL_FALLBACK_DEPLOY_TARGET in the private .env.deploy file.');
}

const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const baseline = '2ae03e5cbf52f2ede1eb6187119a715d2c40e149';
const earlierConfig = 'aa5dd9112cadeed4447175547ce71225e5285214';
const sources = ['batchStrategy.js', 'bot.js', 'config.js', 'instrumentRules.js', 'makerOrders.js', 'webServer.js'];
const tests = ['test-market-data-safety.mjs', 'test-order-minimum.mjs'];
const digest = data => createHash('sha256').update(data).digest('hex');
function blob(ref, name) {
  return execFileSync('git', ['show', ref + ':' + name], { cwd: root });
}
const files = {};
for (const name of [...sources.map(n => 'src/' + n), ...tests.map(n => 'scripts/' + n)]) {
  const data = blob(revision, name);
  const entry = { data: data.toString('base64'), sha256: digest(data) };
  if (name.startsWith('src/')) entry.baselines = [digest(blob(baseline, name))];
  if (name === 'src/config.js') entry.baselines.push(digest(blob(earlierConfig, name)));
  files[name] = entry;
}

const receiver = blob(revision, 'scripts/deploy-cro-guards.py').toString('utf8');
const ssh = ['-T', '-a', '-o', 'ForwardAgent=no', '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=10',
  target, '/usr/bin/python3 -I -B -'];
for (const operation of ['install', 'verify']) {
  const request = Buffer.from(JSON.stringify({ operation, revision, files })).toString('base64');
  const input = receiver + "\nmain(json.loads(base64.b64decode('" + request + "')))\n";
  const result = spawnSync('ssh', ssh, { input, encoding: 'utf8', timeout: 120000 });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error || result.status !== 0) throw new Error('CRO guard deployment failed during ' + operation);
}

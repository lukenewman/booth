/**
 * List every version B2 keeps of one object in a cloud's folder, hidden ones
 * included: whether a deleted backup object has really gone (the lifecycle
 * rule removes hidden versions a day after a delete). Never prints the key.
 *
 *   bun scripts/b2-versions.ts --env ~/.booth/b2-sandbox.env <name inside the folder>
 */
import { AwsClient } from 'aws4fetch';
import { createStorage, storageConfigFromEnv } from '../cloud/storage';
import { readEnvFile } from './b2-env';
const args = process.argv.slice(2);
const envPath = args[args.indexOf('--env') + 1];
const name = args.find((a, i) => a !== '--env' && args[i - 1] !== '--env');
if (!args.includes('--env') || !envPath || !name) { console.error('usage: bun scripts/b2-versions.ts --env <file> <name>'); process.exit(1); }
const cfg = storageConfigFromEnv(readEnvFile(envPath, (m) => { console.error(m); process.exit(1); }))!;
console.log('head size:', await createStorage(cfg).head(name));
const aws = new AwsClient({ accessKeyId: cfg.keyId, secretAccessKey: cfg.appKey, service: 's3', region: cfg.region });
const r = await aws.fetch(`${cfg.endpoint}/${cfg.bucket}?versions&prefix=${encodeURIComponent(cfg.prefix + name)}`);
const xml = await r.text();
if (!r.ok) { console.log('versions failed', r.status); process.exit(1); }
const v = [...xml.matchAll(/<(Version|DeleteMarker)>([\s\S]*?)<\/\1>/g)].map((m) => `${m[1]} latest=${/<IsLatest>(\w+)/.exec(m[2])?.[1]} modified=${/<LastModified>([^<]+)/.exec(m[2])?.[1]}`);
console.log(v.length ? v.join('\n') : 'no versions at all');

import { findPackageJSON } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { protectPiRuntime } from '../server/src/infrastructure/update/pi-runtime-protections.js';

// Resolve exactly the SDK used by the server, including npm's hoisted layouts.
const manifest = findPackageJSON('@earendil-works/pi-coding-agent', pathToFileURL(join(process.cwd(), 'server', 'package.json')));
if (manifest === undefined) throw new Error('The pi dependency is not installed');
protectPiRuntime(dirname(manifest));
console.log('pi patch check passed (read-only Copilot catalog, isolated transient failures, Codex refusal status/code)');

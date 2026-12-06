import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

/** Bump whenever the reviewed patch/probe protection contract changes. */
export const PI_PROTECTION_REVISION = 'pi-1.8.0-pop-1';

/** Resolve from the actual SDK, never assume npm's nested/hoisted layout. */
export function piAiRoot(packageRoot: string): string {
  const manifest = findPackageJSON('@earendil-works/pi-ai', pathToFileURL(join(packageRoot, 'package.json')));
  if (manifest === undefined) throw new Error('pi runtime provider package is missing');
  return dirname(manifest);
}

const protections = [
  {
    path: "auth/oauth/github-copilot.js",
    original: "ad34c66e188dad8db14c4f7d69a28370d4425ed730ef91b1b9b4f9c747106293",
    protected: "65e6039bec4a83c84b5eadc3cdcc22e48d6fe496c55008a0a317607e38927037",
    transform(source: string): string {
      source = source.replace("import { GITHUB_COPILOT_MODELS } from \"../../providers/github-copilot.models.js\";\nimport { sleep } from \"../../utils/sleep.js\";\n", "");
      source = source.replace("    const usePolicyFallback = allowPolicyFallback && pickerModelIds.length === 0;\n", "");
      source = replaceSection(source, "    const policyModelIds = accountModels\n        .filter((model) => model.policyState === \"unconfigu", "esponse;\n        await response.body?.cancel();\n        await sleep(delayMs, requestSignal);\n    }\n}", "    return { availableModelIds, classifierModelIds };\n}\n// Catalog availability is optional metadata, not evidence that OAuth failed.\nasync function optionalCopilotModels(token, domain, signal, previous) {\n    try {\n        return await fetchGitHubCopilotModels(token, domain, signal);\n    }\n    catch (error) {\n        if (signal.aborted)\n            throw error;\n        if (error?.status === 429 || error?.status >= 500 || error?.name === \"TimeoutError\")\n            return { availableModelIds: previous?.availableModelIds, classifierModelIds: previous?.availableClassifierModelIds };\n        throw error;\n    }\n}");
      source = source.replace("async function fetchGitHubCopilotModels(copilotToken, enterpriseDomain, signal, retryPolicy)", "async function fetchGitHubCopilotModels(copilotToken, enterpriseDomain, signal)");
      source = source.replace("const response = await fetchWithRateLimitRetry(`${baseUrl}/models`, {", "const response = await fetch(`${baseUrl}/models`, {");
      source = source.replace("    }, signal, retryPolicy);", "        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),\n    });");
      source = replaceSection(source, "/**\n * Enable a model for the user's GitHub Copilot account.\n * This is required for some models (li", "rted)\n                throw error;\n            break;\n        }\n    }\n    return enabledModelIds;\n}\n", "");
      source = source.replace("throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);", "throw Object.assign(new Error(`${response.status} ${response.statusText}: ${await response.text()}`), { status: response.status });");
      source = source.replace("throw new Error(`${response.status} ${response.statusText}: ${text}`);", "throw Object.assign(new Error(`${response.status} ${response.statusText}: ${text}`), { status: response.status });");
      source = source.replace("async function refreshGitHubCopilotToken(refreshToken, enterpriseDomain, signal)", "async function refreshGitHubCopilotToken(refreshToken, enterpriseDomain, signal, previous)");
      source = source.replace("await fetchGitHubCopilotModels(credentials.access, enterpriseDomain, signal, { maxRetries: 0, maxElapsedMs: 0 })", "await optionalCopilotModels(credentials.access, enterpriseDomain, signal, previous)");
      source = source.replace("    const models = await fetchGitHubCopilotModels(credentials.access, enterpriseDomain ?? undefined, interaction.signal, {\n        maxRetries: 2,\n        maxElapsedMs: 5000,\n    });\n    let enabledModelIds = [];\n    if (models.policyModelIds.length > 0) {\n        interaction.notify({ type: \"progress\", message: \"Enabling models...\" });\n        enabledModelIds = await enableGitHubCopilotModels(credentials.access, models.policyModelIds, enterpriseDomain ?? undefined, interaction.signal);\n    }\n", "    interaction.notify({ type: \"progress\", message: \"Loading available models...\" });\n    const models = await optionalCopilotModels(credentials.access, enterpriseDomain ?? undefined, interaction.signal);\n");
      source = source.replace("availableModelIds: [...new Set([...models.availableModelIds, ...enabledModelIds])],", "availableModelIds: models.availableModelIds,");
      source = source.replace("refreshGitHubCopilotToken(credential.refresh, copilotEnterpriseDomain(credential), signal),", "refreshGitHubCopilotToken(credential.refresh, copilotEnterpriseDomain(credential), signal, credential),");
      return source;
    },
  },
  {
    path: "api/openai-codex-responses.js",
    original: "8bcfc825f0304c77b2d13c6bbe4502987c75c3e88c53fc87fea07d8f2c6e71ce",
    protected: "65c1b48ad792a1296f2ffaa9130c4da6fb4b6de66795132bec94f8f6736a9851",
    transform(source: string): string {
      source = source.replace("throw new Error(info.friendlyMessage || info.message);", "// Preserve the refusal status when replacing the body with friendly prose.\n                    throw new Error(`${response.status}: ${info.friendlyMessage || info.message}`);");
      source = source.replace("super(message);\n        this.name = \"CodexApiError\";", "super(options?.code ? `Codex error (${options.code}): ${message}` : message);\n        this.name = \"CodexApiError\";");
      return source;
    },
  },
 ] as const;

function replaceSection(source: string, start: string, end: string, replacement: string): string {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  if (first < 0 || last < first) throw new Error('pi protection patch context mismatch');
  return source.slice(0, first) + replacement + source.slice(last + end.length);
}

function digest(source: string): string {
  return createHash('sha256').update(source).digest('hex');
}

/** Only reviewed bytes may run. Apply only inside isolated staging, before its probe. */
export function protectPiRuntime(packageRoot: string, apply = false): void {
  const aiRoot = piAiRoot(packageRoot);
  for (const protection of protections) {
    const path = join(aiRoot, 'dist', protection.path);
    const source = readFileSync(path, 'utf8');
    const actual = digest(source);
    if (actual === protection.protected) continue;
    if (!apply || actual !== protection.original) {
      throw new Error(`pi runtime protection verification failed: ${protection.path}`);
    }
    const patched = protection.transform(source);
    if (digest(patched) !== protection.protected) throw new Error('pi runtime protection patch mismatch');
    writeFileSync(path, patched);
  }
}

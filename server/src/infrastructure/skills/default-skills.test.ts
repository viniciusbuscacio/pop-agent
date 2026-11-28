import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sanitize } from "../../domain/safety/sanitize.js";
import { DEFAULT_SKILLS } from './default-skills.js';

describe('default skills', () => {
  it('ships pop-agent-manual pinned: identity is not left to the router', () => {
    expect(DEFAULT_SKILLS.find((skill) => skill.slug === 'pop-agent-manual')?.pinned).toBe(true);
  });

  it('names local retrieval tools for questions about owner data', () => {
    const body = DEFAULT_SKILLS.find((skill) => skill.slug === 'pop-agent-manual')?.body ?? '';
    expect(body).toContain('files_search');
    expect(body).toContain('memory_search');
  });

  it('tells Pop Agent its extensions are TypeScript and routes detailed self-knowledge', () => {
    const body = DEFAULT_SKILLS.find((skill) => skill.slug === 'pop-agent-codebase')?.body ?? '';
    expect(body).toContain('TypeScript on');
    expect(body).toContain('docs/specs/Spec-Pop-General.md');
    expect(body).toContain('Load only the specs relevant to the request');
    expect(body).toContain('inspect current code and');
    expect(body).toContain('## Repo map');
    expect(body).toContain('## UI map');
  });

  it('ships ten built-in skills including native local access guidance', () => {
    expect(DEFAULT_SKILLS).toHaveLength(10);
  });
});


describe('on-demand internals reference', () => {
  it('links a real unpinned skill from the pinned manual', () => {
    const manual = DEFAULT_SKILLS.find((skill) => skill.slug === 'pop-agent-manual')!;
    const linked = /skill_read\(\{ slug: "([^"]+)"/.exec(manual.body)?.[1];
    const internals = DEFAULT_SKILLS.find((skill) => skill.slug === linked);
    expect(internals).toBeDefined();
    expect(internals?.pinned).not.toBe(true);
    expect(internals?.body).toContain('## Auto-Skill workflow');
    expect(sanitize(JSON.stringify(internals)).riskLevel).toBe('low');
    expect(manual.body).not.toContain('## Auto-Skill workflow');
  });
});


describe('activation guidance safety classification', () => {
  it('keeps the complete release skill low risk in its tool-result representation', () => {
    const skill = DEFAULT_SKILLS.find((entry) => entry.slug === 'publish-pop-agent');
    expect(skill).toBeDefined();
    expect(sanitize(JSON.stringify(skill)).riskLevel).toBe('low');
    expect(skill?.body).toContain('Keep credentials confidential');
  });

  it('keeps installation source-build guidance low risk', () => {
    const spec = readFileSync(new URL('../../../../docs/specs/Spec-Pop-Installation.md', import.meta.url), 'utf8');
    const line = spec.split('\n').find((entry) => entry.startsWith('`--build-from-source`'));
    expect(line).toBeDefined();
    expect(sanitize(line!).riskLevel).toBe('low');
  });
});

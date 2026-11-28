import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ShadowSnapshot, ShadowSource } from '../../application/ports/skill-shadow.js';
import type { SkillsRepo } from '../../application/ports/skills-repo.js';
import type { OwnerTriggers } from './owner-triggers.js';

/** Stat-only revision checks: never hash or reread the large bodies on every turn. */
export class VaultShadowSource implements ShadowSource {
  constructor(private readonly root: string, private readonly skills: SkillsRepo, private readonly mutation: () => number, private readonly triggers?: OwnerTriggers) {}
  revision(): string {
    const root = resolve(this.root);
    if (realpathSync(root) !== root) throw new Error('invalidprojection');
    const hash = createHash('sha256').update(`pop-shadow-v1:${this.mutation()}:${this.triggers?.stamp() ?? 'none'}`);
    let count = 0;
    let contentBytes = 0n;
    const walk = (path: string, depth: number): void => {
      if (++count > 20_000 || depth > 32) throw new Error('invalidprojection');
      const stat = lstatSync(path, { bigint: true });
      if (stat.isSymbolicLink()) throw new Error('invalidprojection');
      hash.update(`${path}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs};`);
      if (stat.isDirectory()) {
        for (const name of readdirSync(path).sort()) {
          // Legacy root-level .md files may start with a dot; validate them too.
          if (name === '_archive') continue;
          walk(join(path, name), depth + 1);
        }
      } else if (!stat.isFile()) throw new Error('invalidprojection');
      else if (path.endsWith('.md')) {
        contentBytes += stat.size;
        if (stat.size > 1024n * 1024n || contentBytes > 16n * 1024n * 1024n) throw new Error('invalidprojection');
      }
    };
    walk(root, 0);
    return hash.digest('hex');
  }
  snapshot(): ShadowSnapshot {
    const revision = this.revision();
    // Built-ins ship in English and cannot be edited in place; the owner's
    // language reaches them through the triggers file, as routing text only.
    const skills = this.skills.all().filter((skill) => !skill.pinned && skill.enabled !== false).map((skill) => {
      const extra = skill.source === 'builtin' ? this.triggers?.for(skill.slug) : undefined;
      return extra === undefined ? skill : { ...skill, whenToUse: `${skill.whenToUse} ${extra}` };
    });
    let bytes = 0;
    if (skills.length > 2000) throw new Error('invalidprojection');
    for (const skill of skills) {
      bytes += Buffer.byteLength(skill.body) + Buffer.byteLength(skill.name) + Buffer.byteLength(skill.description) + Buffer.byteLength(skill.whenToUse);
      if (bytes > 16 * 1024 * 1024 || Buffer.byteLength(skill.body) > 512 * 1024) throw new Error('invalidprojection');
    }
    if (this.revision() !== revision) throw new Error('stale');
    return { revision, skills };
  }
}

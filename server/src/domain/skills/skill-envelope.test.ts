import { describe, expect, it } from 'vitest';
import { announcedSkills, skillAnnouncement, skillRevision } from './skill-envelope.js';

const french = { slug: 'tutor-french', name: 'Tutor French', description: 'Correct exercises\nand explain grammar.', whenToUse: 'When a beginner asks. Português: estudar francês.', body: '1. Correct the exercise item by item.' };
const backup = { slug: 'backup-vault', name: 'Back up the vault', description: 'Archive the vault.', whenToUse: 'Before risky edits.', body: 'tar czf vault.tgz skills' };

describe('skillAnnouncement', () => {
  it('announces the front matter and never the procedure', () => {
    const text = skillAnnouncement([french, backup]);
    expect(text).toContain(`--- skill: tutor-french (rev ${skillRevision(french)})`);
    expect(text).toContain('name: Tutor French');
    expect(text).toContain('description: Correct exercises and explain grammar.');
    expect(text).toContain('whenToUse: When a beginner asks. Português: estudar francês.');
    expect(text).toContain('skill_read({ slug })');
    expect(text).toContain('not a user request');
    expect(text).not.toContain(french.body);
    expect(text).not.toContain(backup.body);
    expect(text.endsWith(']\n\n')).toBe(true);
  });

  it('adds nothing when there is nothing new to announce', () => {
    expect(skillAnnouncement([])).toBe('');
  });
});

describe('announcedSkills', () => {
  it('reads back what a conversation was already told', () => {
    const history = [`${skillAnnouncement([french])}como conjugo être?`, 'ok', `${skillAnnouncement([backup])}e o backup?`];
    expect(announcedSkills(history)).toEqual(new Map([['tutor-french', skillRevision(french)], ['backup-vault', skillRevision(backup)]]));
  });

  it('sees an edited skill as a different revision', () => {
    const edited = { ...french, body: `${french.body}\n2. Explain the rule.` };
    expect(skillRevision(edited)).not.toBe(skillRevision(french));
    expect(announcedSkills([skillAnnouncement([french])]).get('tutor-french')).not.toBe(skillRevision(edited));
    // A reworded trigger is also something the model has not been told.
    expect(skillRevision({ ...french, whenToUse: 'When asked.' })).not.toBe(skillRevision(french));
  });

  it('keeps the latest revision when a skill was announced twice', () => {
    const edited = { ...french, body: 'new' };
    expect(announcedSkills([skillAnnouncement([french]), skillAnnouncement([edited])]).get('tutor-french')).toBe(skillRevision(edited));
  });

  it('finds nothing in ordinary text', () => {
    expect(announcedSkills(['--- skill: Not A Slug (rev zzzzzzzz)', 'skill: x', ''])).toEqual(new Map());
  });
});

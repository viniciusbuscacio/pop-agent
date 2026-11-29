import { describe, expect, it } from 'vitest';
import { t } from './index';

describe('counted words', () => {
  it('picks the singular for one and the plural otherwise', () => {
    expect(t('files.count', { count: 1 })).toBe('1 file');
    expect(t('files.count', { count: 0 })).toBe('0 files');
    expect(t('files.deleteSelectedMixedConfirm', { files: 1, folders: 2 })).toContain('1 file and 2 folders');
  });
});

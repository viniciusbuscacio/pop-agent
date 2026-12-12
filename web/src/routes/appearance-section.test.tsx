// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AppearanceSection } from './appearance-section';
import { useThemeStore } from '../store/theme';
import { readDevice } from '../store/theme-device';

beforeEach(() => {
  localStorage.clear();
  useThemeStore.setState(readDevice());
  useThemeStore.getState().refresh();
  render(<AppearanceSection />);
});
afterEach(cleanup);

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('duplicates the selected base, previews without applying, saves or cancels edits, and deletes with fallback', () => {
  click('Carvão & Índigo');
  click('Duplicate & edit');
  change('Theme name', 'Night sky');
  change('Edit and preview mode', 'dark');
  change('Owner bubble', '#353587');
  expect(screen.getByRole('region', { name: 'Theme preview' }).style.getPropertyValue('--bubble-bg')).toBe('#353587');
  expect(document.documentElement.style.getPropertyValue('--bubble-bg')).toBe('');
  expect(readDevice().saved).toEqual([]);
  click('Save and apply');
  const { palette } = readDevice();
  expect(readDevice().saved).toEqual([{ id: palette, palette: { name: 'Night sky', base: 'charcoal-indigo', dark: { 'bubble-bg': '#353587' }, light: {} } }]);
  click('Edit theme');
  change('Theme name', 'Not saved');
  click('Cancel');
  expect(screen.getByRole('button', { name: 'Night sky' }).getAttribute('aria-pressed')).toBe('true');
  click('Edit theme');
  change('Theme name', 'Renamed');
  click('Save and apply');
  expect(readDevice()).toMatchObject({ palette, saved: [{ id: palette, palette: { name: 'Renamed' } }] });
  click('Delete theme'); click('Cancel');
  expect(readDevice().saved).toHaveLength(1);
  click('Delete theme'); click('Confirm delete');
  expect(readDevice()).toMatchObject({ saved: [], palette: 'pop' });
  expect(document.documentElement.dataset['customPalette']).toBeUndefined();
});

it('imports without changing the page, identifies a failing contrast pair, then exports portable JSON', () => {
  click('Import JSON');
  change('Palette JSON', '{}'); click('Preview import');
  expect(screen.getByRole('alert').textContent).toContain('name');
  const suggested = { name: 'Workshop', base: 'pop', light: {}, dark: { 'bubble-bg': '#ffffff', 'bubble-fg': '#ffffff' } };
  change('Palette JSON', JSON.stringify(suggested)); click('Preview import');
  expect(screen.getByRole('alert').textContent).toMatch(/dark: Owner bubble text.*1.00:1; needs 4.5:1/);
  expect(screen.getByRole('button', { name: 'Save and apply' })).toHaveProperty('disabled', true);
  change('Edit and preview mode', 'dark'); change('Owner bubble', '#353587');
  expect(screen.getByRole('status').textContent).toContain('passes');
  click('Save and apply'); click('Export JSON');
  expect(JSON.parse((screen.getByLabelText('Palette JSON') as HTMLTextAreaElement).value)).toEqual({ ...suggested, dark: { ...suggested.dark, 'bubble-bg': '#353587' } });
  click('Done');
  click('Pop'); click('Workshop');
  expect(document.documentElement.dataset['customPalette']).toBe('true');
});

// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SettingsSaveBar,
  SettingsTabPanel,
  SettingsTabs,
} from './settings-tabs';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('SettingsSaveBar', () => {
  it('focuses a deep-linked field inside the selected tab', () => {
    HTMLElement.prototype.scrollIntoView = () => undefined;
    render(
      <SettingsTabs
        tabs={[{ value: 'credentials', label: 'Credentials' }]}
        initialTab="credentials"
        focusTarget="timezone"
      >
        <SettingsTabPanel value="credentials">
          <select id="timezone" aria-label="Timezone"><option>UTC</option></select>
        </SettingsTabPanel>
      </SettingsTabs>,
    );

    expect(document.activeElement).toBe(screen.getByLabelText('Timezone'));
  });

  it('connects each tab to a named tabpanel', () => {
    render(
      <SettingsTabs
        tabs={[
          { value: 'profile', label: 'Profile' },
          { value: 'account', label: 'Account' },
        ]}
        initialTab="profile"
      >
        <SettingsTabPanel value="profile">Profile fields</SettingsTabPanel>
        <SettingsTabPanel value="account">Danger zone</SettingsTabPanel>
      </SettingsTabs>,
    );

    const profileTab = screen.getByRole('tab', { name: 'Profile' });
    const profilePanel = screen.getByRole('tabpanel', { name: 'Profile' });

    expect(profileTab.getAttribute('aria-controls')).toBe(profilePanel.id);
    expect(profilePanel.getAttribute('aria-labelledby')).toBe(profileTab.id);
  });

  it('uses CSS-hidden display on non-form tabs so Tailwind flex cannot override it', () => {
    render(
      <SettingsTabs
        tabs={[
          { value: 'profile', label: 'Profile' },
          { value: 'account', label: 'Account' },
        ]}
        initialTab="profile"
      >
        <SettingsTabPanel value="profile">Profile fields</SettingsTabPanel>
        <SettingsTabPanel value="account">Danger zone</SettingsTabPanel>
        <SettingsSaveBar formTabs={['profile']}>
          <button type="button">Save profile</button>
        </SettingsSaveBar>
      </SettingsTabs>,
    );

    const saveBar = screen.getByRole('button', { name: 'Save profile' }).parentElement;
    expect(saveBar?.className).toContain('flex');
    expect(saveBar?.className).not.toContain('hidden');

    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));

    expect(saveBar?.getAttribute('hidden')).toBe('');
    expect(saveBar?.className).toContain('hidden');
    expect(saveBar?.className).not.toContain(' flex ');
  });
});

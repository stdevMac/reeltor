// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileCompletionCard } from './profile-completion-card';
import type { ProfilePublicField } from '@/lib/profile-completeness';
import { AvatarUploader } from './avatar-uploader';

afterEach(cleanup);
const labels = { title: 'Complete your profile', body: 'Build buyer trust.', complete: 'Profile complete', cta: 'Add', missing: 'Missing' };

describe('ProfileCompletionCard', () => {
  const cases: Array<[ProfilePublicField[], number, string | null]> = [
    [['avatar', 'specialty', 'city', 'bio'], 0, '#profile-avatar-control'],
    [['specialty', 'city', 'bio'], 25, '#specialty'],
    [['city', 'bio'], 50, '#city'],
    [['bio'], 75, '#bio'],
    [[], 100, null],
  ];
  it.each(cases)('renders gaps %j as %i%% and links to the first gap', (gaps, percent, href) => {
    render(<ProfileCompletionCard gaps={gaps} labels={labels} fieldLabels={{ avatar: 'Photo', specialty: 'Specialty', city: 'City', bio: 'Bio' }} />);
    const progress = screen.getByRole('progressbar');
    expect(progress.getAttribute('aria-valuenow')).toBe(String(percent));
    expect(screen.getByText(`${percent}%`)).toBeTruthy();
    const link = screen.queryByRole('link');
    expect(link?.getAttribute('href') ?? null).toBe(href);
  });

  it.each([
    ['avatar', 'profile-avatar-control', 'button'],
    ['specialty', 'specialty', 'input'],
    ['city', 'city', 'input'],
    ['bio', 'bio', 'textarea'],
  ] as const)('focuses the actual %s control when its CTA is clicked', (gap, id, tag) => {
    render(<>
      <ProfileCompletionCard gaps={[gap]} labels={labels} fieldLabels={{ avatar: 'Photo', specialty: 'Specialty', city: 'City', bio: 'Bio' }} />
      {tag === 'button' ? <button id={id}>Upload</button> : tag === 'textarea' ? <textarea id={id} /> : <input id={id} />}
    </>);
    const cta = screen.getByRole('link');
    expect(cta.getAttribute('href')).toBe(`#${id}`);
    fireEvent.click(cta);
    expect(document.activeElement?.id).toBe(id);
  });

  it('focuses the real avatar upload control with a visible focus-within ring contract', () => {
    render(<>
      <ProfileCompletionCard gaps={['avatar']} labels={labels} fieldLabels={{ avatar: 'Photo', specialty: 'Specialty', city: 'City', bio: 'Bio' }} />
      <AvatarUploader initialUrl={null} initialKey={null} controlId="profile-avatar-control" labels={{ label: 'Photo', hint: 'Portrait', pick: 'Upload', uploading: 'Uploading', remove: 'Remove', alt: 'Avatar', uploadError: 'Error' }} />
    </>);
    fireEvent.click(screen.getByRole('link'));
    const input = document.getElementById('profile-avatar-control');
    expect(document.activeElement).toBe(input);
    expect(input?.closest('label')?.className).toContain('focus-within:ring-2');
  });

  it('does not request smooth scrolling when reduced motion is preferred', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    render(<><ProfileCompletionCard gaps={['bio']} labels={labels} fieldLabels={{ avatar: 'Photo', specialty: 'Specialty', city: 'City', bio: 'Bio' }} /><textarea id="bio" /></>);
    const bio = document.getElementById('bio')!;
    const scrollIntoView = vi.fn();
    bio.scrollIntoView = scrollIntoView;
    fireEvent.click(screen.getByRole('link'));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
    vi.unstubAllGlobals();
  });
});

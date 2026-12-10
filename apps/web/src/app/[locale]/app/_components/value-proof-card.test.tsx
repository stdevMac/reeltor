// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ValueProofCard } from './value-proof-card';

const labels = {
  title: 'What the AI did for you',
  since: 'last 7 days',
  speedTitle: 'Speed to lead',
  speedAi: 'AI first reply',
  speedHuman: 'Your first reply',
  speedIndustry: 'Industry average',
  speedNoData: 'No first replies measured yet.',
  enquiries: 'Enquiries received',
  resolved: 'Resolved without you',
  offHours: 'Answered outside your hours',
  viewings: 'Viewings booked',
  unit: { seconds: '{value}s', minutes: '{value} min', hours: '{value} h' },
};

afterEach(() => cleanup());

describe('ValueProofCard', () => {
  it('shows the AI median next to the industry benchmark', () => {
    render(
      <ValueProofCard
        locale="en"
        labels={labels}
        speed={{ aiMedianSeconds: 2, humanMedianSeconds: 5400, sampleSize: 12 }}
        stats={{ enquiries: 8, resolvedWithoutAgent: 6, answeredOffHours: 41, viewingsBooked: 3 }}
      />,
    );
    expect(screen.getByText('2s')).toBeTruthy();
    expect(screen.getByText('15 h')).toBeTruthy(); // 917 min benchmark
    expect(screen.getByText('75%')).toBeTruthy(); // resolved without you
    expect(screen.getByText('41')).toBeTruthy();
  });

  it('degrades to an honest empty state with no samples', () => {
    render(
      <ValueProofCard
        locale="en"
        labels={labels}
        speed={{ aiMedianSeconds: null, humanMedianSeconds: null, sampleSize: 0 }}
        stats={{ enquiries: 0, resolvedWithoutAgent: 0, answeredOffHours: 0, viewingsBooked: 0 }}
      />,
    );
    expect(screen.getByText('No first replies measured yet.')).toBeTruthy();
  });

  it('uses the empty copy instead of a zeroed grid when provided', () => {
    render(
      <ValueProofCard
        locale="en"
        labels={{ ...labels, empty: 'Nothing measured yet.' }}
        speed={{ aiMedianSeconds: null, humanMedianSeconds: null, sampleSize: 0 }}
        stats={{ enquiries: 0, resolvedWithoutAgent: 0, answeredOffHours: 0, viewingsBooked: 0 }}
      />,
    );
    expect(screen.getByText('Nothing measured yet.')).toBeTruthy();
    expect(screen.queryByText('No first replies measured yet.')).toBeNull();
    expect(screen.queryByText('Industry average')).toBeNull();
  });
});

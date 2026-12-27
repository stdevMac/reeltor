// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AgentReportPanel } from './agent-report-panel';

const labels = {
  leadsTitle: 'Leads by source',
  leadsTotal: 'Leads',
  sourceWhatsapp: 'WhatsApp',
  sourceWeb: 'Listing page',
  sourceDirect: 'Direct',
  conversionTitle: 'Lead to viewing',
  responseTitle: 'First response',
  responseAi: 'AI',
  responseHuman: 'You',
  noShowTitle: 'No-show rate',
  noShowSample: '{count} viewings with a recorded outcome',
  noData: 'Not measured yet',
  unit: { seconds: '{value}s', minutes: '{value} min', hours: '{value} h' },
};

const report = {
  leadsTotal: 12,
  leadsBySource: [
    { source: 'whatsapp', leads: 9 },
    { source: 'web', leads: 3 },
  ],
  viewingsBooked: 3,
  leadsWithViewing: 3,
  leadToViewingPct: 25,
  firstResponse: { aiMedianSeconds: 3, humanMedianSeconds: 5400, sampleSize: 12 },
  viewingsWithOutcome: 8,
  noShows: 2,
  noShowRatePct: 25,
};

afterEach(() => cleanup());

describe('AgentReportPanel', () => {
  it('renders every headline number with its known source label', () => {
    render(<AgentReportPanel locale="en" labels={labels} report={report} />);
    expect(screen.getByText('WhatsApp')).toBeTruthy();
    expect(screen.getByText('Listing page')).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();
    expect(screen.getAllByText('25%').length).toBe(2); // conversion + no-show
    expect(screen.getByText('3s')).toBeTruthy();
    expect(screen.getByText('8 viewings with a recorded outcome')).toBeTruthy();
  });

  it('shows an unknown channel verbatim instead of dropping it', () => {
    render(
      <AgentReportPanel
        locale="en"
        labels={labels}
        report={{ ...report, leadsBySource: [{ source: 'portal_feed', leads: 4 }] }}
      />,
    );
    expect(screen.getByText('portal_feed')).toBeTruthy();
  });

  it('says "not measured yet" instead of printing a fake zero', () => {
    render(
      <AgentReportPanel
        locale="en"
        labels={labels}
        report={{
          leadsTotal: 0,
          leadsBySource: [],
          viewingsBooked: 0,
          leadsWithViewing: 0,
          leadToViewingPct: null,
          firstResponse: { aiMedianSeconds: null, humanMedianSeconds: null, sampleSize: 0 },
          viewingsWithOutcome: 0,
          noShows: 0,
          noShowRatePct: null,
        }}
      />,
    );
    expect(screen.getAllByText('Not measured yet').length).toBeGreaterThanOrEqual(3);
  });
});

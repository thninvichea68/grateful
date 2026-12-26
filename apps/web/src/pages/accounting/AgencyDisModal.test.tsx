import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
const candidates = [
  {
    declarationId: 'd1',
    shipmentId: 's1',
    declareNo: 'E 380001',
    declareDate: '2027-01-05',
    shipmentReference: 'SHP-26-0600',
    hbl: 'HBL1',
    thcDate: '2026-12-20',
  },
  {
    declarationId: null,
    shipmentId: 's2',
    declareNo: null,
    declareDate: null,
    shipmentReference: 'SHP-26-0601',
    hbl: null,
    thcDate: null,
  },
  {
    declarationId: 'd3',
    shipmentId: 's3',
    declareNo: 'E 345493',
    declareDate: '2026-11-19',
    shipmentReference: 'SHP-26-0563',
    hbl: null,
    thcDate: null,
  },
];
vi.mock('../../features/billing', () => ({
  useAgencyCandidates: () => ({ data: candidates, isLoading: false, error: null }),
  useOpenAgencyLine: () => ({ mutateAsync: open, isPending: false, error: null }),
}));
vi.mock('../../components/Toast', () => ({ useToast: () => () => {} }));

import { AgencyDisModal } from './BillingDialogs';

describe('AgencyDisModal declaration field', () => {
  beforeEach(() => {
    open.mockReset().mockResolvedValue({ recordId: 'r1' });
    render(
      <MemoryRouter>
        <AgencyDisModal clientId="c" clientCode="JR" month="2026-12" back="" onClose={() => {}} />
      </MemoryRouter>,
    );
  });
  const field = () => screen.getByLabelText('Declaration');
  const create = () => screen.getByRole('button', { name: 'Create DIS' });

  it.each(['E 380001', 'e380001', '380001'])('finds the shipment typed as %s', async (text) => {
    await userEvent.type(field(), text);
    expect(screen.getByLabelText('DIS date')).toHaveValue('2026-12-20');
    await userEvent.click(create());
    expect(open).toHaveBeenCalledWith({
      declarationId: 'd1',
      shipmentId: undefined,
      declareDate: undefined,
      date: '2026-12-20',
    });
  });

  it('keeps Create off for a partial or unknown number', async () => {
    await userEvent.type(field(), '3800');
    expect(create()).toBeDisabled();
    expect(screen.getByText(/Type the full declare no/)).toBeInTheDocument();
    await userEvent.type(field(), '99');
    expect(create()).toBeDisabled();
    expect(screen.getByText(/No shipment with THC left to bill matches/)).toBeInTheDocument();
  });

  it('bills a late THC of a shipment declared before the month', async () => {
    await userEvent.type(field(), 'E 345493');
    expect(screen.getByText(/already made for the shipment stay as they are/)).toBeInTheDocument();
    expect(create()).toBeEnabled();
  });

  it('asks for the estimated declare date of a shipment not declared yet', async () => {
    await userEvent.type(field(), 'SHP-26-0601');
    expect(screen.getByLabelText('Estimated declare date')).toBeInTheDocument();
    expect(create()).toBeDisabled();
  });
});

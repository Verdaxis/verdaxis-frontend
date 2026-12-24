import { describe, expect, it } from 'vitest';
import {
  CREATE_ORGANIZATION_ORG_TYPES,
  organizationTypesForRole,
} from '../pages/CreateOrganizationPage';

describe('CREATE_ORGANIZATION_ORG_TYPES', () => {
  it('shows only clearly buy-side or sell-side organization types', () => {
    expect(CREATE_ORGANIZATION_ORG_TYPES.map(({ value, side }) => ({ value, side }))).toEqual([
      { value: 'SHIPPING_LINE', side: 'BUYER' },
      { value: 'SHIP_MANAGER', side: 'BUYER' },
      { value: 'FUEL_BUYER', side: 'BUYER' },
      { value: 'CHARTERER', side: 'BUYER' },
      { value: 'FUEL_SUPPLIER', side: 'SELLER' },
    ]);
  });

  it('offers only organization types matching the selected account side', () => {
    expect(organizationTypesForRole('SUPPLIER').map(({ value }) => value)).toEqual(['FUEL_SUPPLIER']);
    expect(organizationTypesForRole('BUYER').map(({ value }) => value)).toEqual([
      'SHIPPING_LINE',
      'SHIP_MANAGER',
      'FUEL_BUYER',
      'CHARTERER',
    ]);
  });
});

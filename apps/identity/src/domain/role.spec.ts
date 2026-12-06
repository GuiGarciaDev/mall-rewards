import { Role, ROLES } from './role';

describe('Role', () => {
  it('FR-ID07: defines exactly CUSTOMER, MERCHANT and ADMIN', () => {
    expect(ROLES).toEqual([Role.CUSTOMER, Role.MERCHANT, Role.ADMIN]);
    expect(ROLES).toEqual(['CUSTOMER', 'MERCHANT', 'ADMIN']);
  });
});

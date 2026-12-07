import { isNewerThan, type StoreCopy } from './store';

const store = (revision: number): StoreCopy => ({
  storeId: '00000000-0000-4000-8000-00000000005a',
  name: 'Shoes',
  category: 'FASHION',
  active: true,
  revision,
});

describe('StoreCopy', () => {
  it('FR-RW04: a copy replaces only an older revision', () => {
    expect(isNewerThan(store(1), null)).toBe(true);
    expect(isNewerThan(store(3), store(2))).toBe(true);
    expect(isNewerThan(store(2), store(2))).toBe(false);
    expect(isNewerThan(store(1), store(2))).toBe(false);
  });
});

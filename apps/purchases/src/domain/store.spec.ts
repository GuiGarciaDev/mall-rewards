import { STORE_CATEGORIES } from '@mall/contracts';
import { STORE_CNPJ } from '../../test/invoice-keys';
import { Cnpj } from './cnpj';
import { InvalidStoreCategoryError, InvalidStoreNameError } from './errors';
import { Store, StoreCategory } from './store';

const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');
const LATER = new Date('2026-12-02T10:00:00.000Z');

function register(overrides: { name?: string; category?: string } = {}): Store {
  return Store.register({
    id: 'store-1',
    name: 'Demo Store',
    cnpj: Cnpj.create(STORE_CNPJ),
    category: 'FASHION',
    now: CREATED_AT,
    ...overrides,
  });
}

describe('Store', () => {
  it('FR-PU01: a new store is active, at revision 1, with a trimmed name', () => {
    expect(register({ name: '  Demo Store  ' }).toProps()).toEqual({
      id: 'store-1',
      name: 'Demo Store',
      cnpj: Cnpj.create(STORE_CNPJ),
      category: StoreCategory.FASHION,
      active: true,
      revision: 1,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
  });

  it.each(['', '   ', 'x'.repeat(121)])('FR-PU01: refuses the name "%s"', (name) => {
    expect(() => register({ name })).toThrow(InvalidStoreNameError);
  });

  it('FR-PU01: accepts a name of exactly 120 characters', () => {
    expect(register({ name: 'x'.repeat(120) }).name).toHaveLength(120);
  });

  it.each(['PETS', 'fashion', ''])('FR-PU01: refuses the category "%s"', (category) => {
    expect(() => register({ category })).toThrow(new InvalidStoreCategoryError(category));
  });

  it('FR-PU01: an edit changes the name and category and moves to the next revision', () => {
    const store = register();

    expect(store.change({ name: 'Renamed', category: 'FOOD' }, LATER)).toBe(true);

    expect(store.toProps()).toMatchObject({
      name: 'Renamed',
      category: StoreCategory.FOOD,
      active: true,
      revision: 2,
      createdAt: CREATED_AT,
      updatedAt: LATER,
    });
  });

  it('FR-PU01: deactivating and reactivating are revisions too', () => {
    const store = register();

    store.change({ active: false }, LATER);
    expect(store).toMatchObject({ active: false, revision: 2 });
    store.change({ active: true }, LATER);
    expect(store).toMatchObject({ active: true, revision: 3 });
  });

  it('FR-PU01: changing the category alone is a revision', () => {
    const store = register();

    expect(store.change({ category: 'FOOD' }, LATER)).toBe(true);
    expect(store).toMatchObject({ category: StoreCategory.FOOD, revision: 2, updatedAt: LATER });
  });

  it('FR-PU02: an edit that changes nothing is not a revision', () => {
    const store = register();

    expect(store.change({ name: ' Demo Store ', category: 'FASHION', active: true }, LATER)).toBe(
      false,
    );
    expect(store.change({}, LATER)).toBe(false);
    expect(store).toMatchObject({ revision: 1, updatedAt: CREATED_AT });
  });

  it('FR-PU01: an invalid edit changes nothing', () => {
    const store = register();

    expect(() => store.change({ name: 'Renamed', category: 'PETS' }, LATER)).toThrow(
      InvalidStoreCategoryError,
    );
    expect(store).toMatchObject({ name: 'Demo Store', revision: 1 });
  });

  it('has exactly the categories of the contracts, which the Wallet keys its rules by', () => {
    expect(Object.values(StoreCategory)).toEqual([...STORE_CATEGORIES]);
  });
});

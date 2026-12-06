import type { Cnpj } from './cnpj';
import { InvalidStoreCategoryError, InvalidStoreNameError } from './errors';

/** A fixed list, so the rules of Wallet and Rewards can name a category that surely exists. */
export enum StoreCategory {
  FASHION = 'FASHION',
  FOOD = 'FOOD',
  ELECTRONICS = 'ELECTRONICS',
  HOME = 'HOME',
  BEAUTY = 'BEAUTY',
  SPORTS = 'SPORTS',
  BOOKS = 'BOOKS',
  ENTERTAINMENT = 'ENTERTAINMENT',
  SERVICES = 'SERVICES',
  OTHER = 'OTHER',
}

const MAX_NAME_LENGTH = 120;
const CATEGORIES = new Map<string, StoreCategory>(
  Object.values(StoreCategory).map((category) => [category, category]),
);

export function storeCategoryOf(value: string): StoreCategory {
  const category = CATEGORIES.get(value);
  if (category === undefined) {
    throw new InvalidStoreCategoryError(value);
  }
  return category;
}

function storeNameOf(value: string): string {
  const name = value.trim();
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
    throw new InvalidStoreNameError();
  }
  return name;
}

export interface StoreProps {
  id: string;
  name: string;
  cnpj: Cnpj;
  category: StoreCategory;
  active: boolean;
  /** Grows with every change, so a consumer can ignore an older copy that arrives late. */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoreChanges {
  name?: string;
  category?: string;
  active?: boolean;
}

/**
 * FR-PU01. The CNPJ is the identity of the store for SEFAZ and never changes; a store with another
 * CNPJ is another store.
 */
export class Store {
  private constructor(private props: StoreProps) {}

  static register(input: {
    id: string;
    name: string;
    cnpj: Cnpj;
    category: string;
    now: Date;
  }): Store {
    return new Store({
      id: input.id,
      name: storeNameOf(input.name),
      cnpj: input.cnpj,
      category: storeCategoryOf(input.category),
      active: true,
      revision: 1,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  static restore(props: StoreProps): Store {
    return new Store({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get name(): string {
    return this.props.name;
  }

  get cnpj(): Cnpj {
    return this.props.cnpj;
  }

  get category(): StoreCategory {
    return this.props.category;
  }

  get active(): boolean {
    return this.props.active;
  }

  get revision(): number {
    return this.props.revision;
  }

  get createdAt(): Date {
    return this.props.createdAt;
  }

  get updatedAt(): Date {
    return this.props.updatedAt;
  }

  /** Returns whether anything changed: an edit that changes nothing is not a new revision. */
  change(changes: StoreChanges, now: Date): boolean {
    const next = {
      name: changes.name === undefined ? this.props.name : storeNameOf(changes.name),
      category:
        changes.category === undefined ? this.props.category : storeCategoryOf(changes.category),
      active: changes.active ?? this.props.active,
    };
    if (
      next.name === this.props.name &&
      next.category === this.props.category &&
      next.active === this.props.active
    ) {
      return false;
    }
    this.props = { ...this.props, ...next, revision: this.props.revision + 1, updatedAt: now };
    return true;
  }

  toProps(): StoreProps {
    return { ...this.props };
  }
}

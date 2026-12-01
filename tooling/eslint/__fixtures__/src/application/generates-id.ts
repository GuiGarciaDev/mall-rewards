import { randomUUID } from 'node:crypto';

export const nextId = (): string => randomUUID();

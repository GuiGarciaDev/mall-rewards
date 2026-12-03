import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { IMAGES } from './images';

interface ComposeFile {
  services: Record<string, { image?: string }>;
}

const compose = parse(
  readFileSync(path.resolve(__dirname, '../../../../docker-compose.yml'), 'utf8'),
) as ComposeFile;

/** Images of the compose services of one kind: `redis` covers `redis-identity` and `redis-gateway`. */
function composeImagesOf(kind: string): (string | undefined)[] {
  return Object.entries(compose.services)
    .filter(([name]) => name === kind || name.startsWith(`${kind}-`))
    .map(([, service]) => service.image);
}

describe('IMAGES', () => {
  it.each(Object.entries(IMAGES))(
    'uses the same %s image as every matching docker-compose service, so tests run against the local stack versions',
    (kind, image) => {
      const images = composeImagesOf(kind);

      expect(images.length).toBeGreaterThan(0);
      expect(images).toEqual(images.map(() => image));
    },
  );
});

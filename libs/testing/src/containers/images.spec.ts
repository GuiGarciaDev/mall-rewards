import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { IMAGES } from './images';

interface ComposeFile {
  services: Record<string, { image?: string }>;
}

describe('IMAGES', () => {
  const compose = parse(
    readFileSync(path.resolve(__dirname, '../../../../docker-compose.yml'), 'utf8'),
  ) as ComposeFile;

  it.each(Object.entries(IMAGES))(
    'uses the same %s image as docker-compose so tests run against the local stack versions',
    (service, image) => {
      expect(compose.services[service]?.image).toBe(image);
    },
  );
});

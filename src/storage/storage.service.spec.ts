import type { AppConfigService } from '../config/app-config.service.js';
import { StorageService } from './storage.service.js';

const baseEnv: Record<string, unknown> = {
  STORAGE_ENDPOINT: 'minio',
  STORAGE_PORT: 9000,
  STORAGE_USE_SSL: false,
  STORAGE_ACCESS_KEY: 'key',
  STORAGE_SECRET_KEY: 'secret-secret',
  STORAGE_REGION: 'us-east-1',
  STORAGE_PUBLIC_BUCKET: 'pub',
  STORAGE_PRIVATE_BUCKET: 'priv',
  STORAGE_PRESIGNED_TTL_SECONDS: 300,
};

const service = (env: Record<string, unknown>) =>
  new StorageService({ get: (k: string) => ({ ...baseEnv, ...env })[k] } as unknown as AppConfigService);

describe('StorageService.presignedGetUrl', () => {
  it('signs for the internal endpoint by default', async () => {
    const url = new URL(await service({}).presignedGetUrl('docs/a.pdf'));
    expect(url.origin).toBe('http://minio:9000');
    expect(url.pathname).toBe('/priv/docs/a.pdf');
  });

  it('signs for the public origin when STORAGE_PRESIGN_ORIGIN is set', async () => {
    const url = new URL(await service({ STORAGE_PRESIGN_ORIGIN: 'https://files.example.com' }).presignedGetUrl('docs/a.pdf', 'Datasheet.pdf'));
    expect(url.origin).toBe('https://files.example.com');
    expect(url.pathname).toBe('/priv/docs/a.pdf');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('response-content-disposition')).toContain('Datasheet.pdf');
  });
});

import { envSchema, placeholderSecrets } from './env.schema.js';

const base = {
  DB_HOST: 'localhost',
  DB_USERNAME: 'users_app',
  DB_PASSWORD: 'App_Test_1234',
  DB_DATABASE: 'users_db',
  JWT_SECRET: 'q9Vw3Lr8Zt1Kp6Nx2Hc7Bm4Jd5Gf0Ys8Ua3Ei',
  INTERNAL_API_KEY: 'Xk2Lm9Pq4Rs7Tv1Wy6Za3Bc8De5Fg0Hj2Kn4',
};

describe('envSchema (CWE-798 / CWE-250)', () => {
  it('por defecto asume producción y DB_SYNCHRONIZE=false', () => {
    const parsed = envSchema.parse(base);
    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.DB_SYNCHRONIZE).toBe('false');
  });

  it('detecta valores de ejemplo', () => {
    expect(placeholderSecrets({ JWT_SECRET: 'CHANGE_ME_WITH_A_SECURE_RANDOM_SECRET' })).toEqual(['JWT_SECRET']);
    expect(placeholderSecrets({ INTERNAL_API_KEY: 'replace_with_something' })).toEqual(['INTERNAL_API_KEY']);
    expect(placeholderSecrets({ SEED_USERS_PASSWORD: 'MySecretPassword' })).toEqual(['SEED_USERS_PASSWORD']);
    expect(placeholderSecrets({ JWT_SECRET: base.JWT_SECRET })).toEqual([]);
  });

  it.each(['JWT_SECRET', 'INTERNAL_API_KEY', 'SEED_USERS_PASSWORD'])('rechaza %s de ejemplo en producción', key => {
    const result = envSchema.safeParse({ ...base, NODE_ENV: 'production', [key]: 'CHANGE_ME_WITH_A_SECURE_RANDOM_VALUE_123' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some(issue => issue.path[0] === key)).toBe(true);
  });

  it('rechaza DEMO_ACCESS_CODE en producción', () => {
    const result = envSchema.safeParse({ ...base, NODE_ENV: 'production', DEMO_ACCESS_CODE: '123456' });
    expect(result.success).toBe(false);
  });

  it('en desarrollo solo advierte', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = envSchema.safeParse({
      ...base, NODE_ENV: 'development', JWT_SECRET: 'CHANGE_ME_WITH_A_SECURE_RANDOM_SECRET', DEMO_ACCESS_CODE: '123456',
    });
    expect(result.success).toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

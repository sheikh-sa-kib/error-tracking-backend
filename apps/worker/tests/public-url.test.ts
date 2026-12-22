import { describe, expect, it } from 'vitest';
import { isPublicHttpsUrl } from '../src/public-url';

describe('webhook URL guard', () => {
  it('rejects plain http and private addresses', async () => {
    for (const url of ['http://93.184.216.34/', 'https://127.0.0.1/', 'https://10.1.2.3/', 'https://169.254.169.254/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://localhost/', 'not a url']) {
      expect(await isPublicHttpsUrl(url), url).toBe(false);
    }
  });
  it('allows a public https address', async () => {
    expect(await isPublicHttpsUrl('https://93.184.216.34/hook')).toBe(true);
  });
});

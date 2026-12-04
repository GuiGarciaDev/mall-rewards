import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FixedClock } from '@mall/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { AuthModule } from './auth.module';
import { Authenticated, CurrentUser } from './guards';
import { type AuthenticatedUser, localJwks } from './jwt-verifier';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const nowSeconds = NOW.getTime() / 1000;

@Controller()
class ProtectedController {
  @Get('me')
  @Authenticated()
  me(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }

  @Get('admin')
  @Authenticated('ADMIN')
  admin(@CurrentUser() user: AuthenticatedUser): AuthenticatedUser {
    return user;
  }

  @Get('staff')
  @Authenticated('ADMIN', 'MERCHANT')
  staff(): { ok: true } {
    return { ok: true };
  }

  @Get('public')
  open(): { ok: true } {
    return { ok: true };
  }
}

describe('Authenticated', () => {
  let app: INestApplication;
  let privateKey: CryptoKey;

  function token(role: string): Promise<string> {
    return new SignJWT({ role })
      .setProtectedHeader({ alg: 'RS256', kid: 'kid-1' })
      .setSubject('user-1')
      .setIssuer('identity')
      .setAudience('mall')
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + 60)
      .sign(privateKey);
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'kid-1', alg: 'RS256' };

    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthModule.register({
          useFactory: () => ({
            keys: localJwks({ keys: [jwk] }),
            issuer: 'identity',
            audience: 'mall',
            clock: new FixedClock(NOW),
          }),
        }),
      ],
      controllers: [ProtectedController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('NFR-G10: lets a valid token through and exposes the current user', async () => {
    const response = await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', `Bearer ${await token('CUSTOMER')}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: 'user-1',
      role: 'CUSTOMER',
      sessionId: null,
      issuedAt: NOW.toISOString(),
    });
  });

  it('NFR-G10: answers 401 without an Authorization header', async () => {
    const response = await request(app.getHttpServer()).get('/me');

    expect(response.status).toBe(401);
  });

  it.each([
    ['an empty bearer token', 'Bearer '],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['an invalid token', 'Bearer not.a.token'],
  ])('NFR-G10: answers 401 to %s', async (_case, header) => {
    const response = await request(app.getHttpServer()).get('/me').set('Authorization', header);

    expect(response.status).toBe(401);
  });

  it('NFR-G10: answers 403 when the role is not allowed', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin')
      .set('Authorization', `Bearer ${await token('CUSTOMER')}`);

    expect(response.status).toBe(403);
  });

  it('NFR-G10: lets an allowed role through', async () => {
    const admin = await request(app.getHttpServer())
      .get('/admin')
      .set('Authorization', `Bearer ${await token('ADMIN')}`);
    const merchant = await request(app.getHttpServer())
      .get('/staff')
      .set('Authorization', `Bearer ${await token('MERCHANT')}`);

    expect(admin.status).toBe(200);
    expect(admin.body).toEqual({
      id: 'user-1',
      role: 'ADMIN',
      sessionId: null,
      issuedAt: NOW.toISOString(),
    });
    expect(merchant.status).toBe(200);
  });

  it('checks the token before the role', async () => {
    const response = await request(app.getHttpServer()).get('/admin');

    expect(response.status).toBe(401);
  });

  it('leaves routes without the decorator public', async () => {
    const response = await request(app.getHttpServer()).get('/public');

    expect(response.status).toBe(200);
  });
});

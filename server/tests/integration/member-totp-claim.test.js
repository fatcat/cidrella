/**
 * A member asks the controller to claim the two-factor step a sign-in uses,
 * so one code signs in once across the estate, and goes by itself when the
 * controller does not answer (SEC-070-07). The controller's route refuses a
 * step used already.
 */
import express from 'express';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestDb, cleanupTestDb } from '../helpers/test-db.js';
import { makeController, makeMember } from '../helpers/member-mode.js';

const callController = vi.fn();
vi.mock('../../src/sync/controller-call.js', async (importOriginal) => ({
  ...(await importOriginal()),
  callController: (...args) => callController(...args),
}));

const { default: request } = await import('supertest');
const { authMiddleware } = await import('../../src/auth/middleware.js');
const { default: authRouter } = await import('../../src/auth/routes.js');
const { generateTotpSecret, totpCode, totpStep } = await import('../../src/auth/totp.js');
const { claimTotpStep } = await import('../../src/models/user.js');

let tmpDir;
let db;
let app;
const PASSWORD = 'Member-totp-2026!';

function addTotpUser(username) {
  const id = db
    .prepare(
      'INSERT INTO users (username, password_hash, role, must_change_password) VALUES (?, ?, ?, 0)',
    )
    .run(username, bcrypt.hashSync(PASSWORD, 4), 'admin').lastInsertRowid;
  const secret = generateTotpSecret();
  db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?').run(secret, id);
  return { id, secret };
}

async function signIn(username, code) {
  const first = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
  return request(app).post('/api/auth/login/totp').send({ challenge: first.body.challenge, code });
}

const answer = (status, body = {}) => ({ status, body: Buffer.from(JSON.stringify(body)) });

beforeAll(async () => {
  ({ db, tmpDir } = await setupTestDb());
  app = express();
  app.use(express.json());
  app.use(authMiddleware);
  app.use('/api/auth', authRouter);
});
beforeEach(() => {
  callController.mockReset();
  makeMember(db);
});
afterAll(() => {
  makeController(db);
  cleanupTestDb(tmpDir);
});

describe('a two-factor sign-in on a member', () => {
  it('is refused when the controller says the step was used', async () => {
    const { secret } = addTotpUser('t-used');
    callController.mockResolvedValue(answer(409, { code: 'totp_step_used' }));
    const res = await signIn('t-used', totpCode(secret));
    expect(res.status).toBe(401);
    expect(callController).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ path: '/api/sync/totp-step', method: 'POST' }),
    );
  });

  it('goes through when the controller claims it, and when it cannot be reached', async () => {
    const { id, secret } = addTotpUser('t-ok');
    callController.mockResolvedValue(answer(204));
    expect((await signIn('t-ok', totpCode(secret))).status).toBe(200);
    expect(callController.mock.calls[0][1].body).toMatchObject({ user_id: id });

    const other = addTotpUser('t-away');
    callController.mockRejectedValue(Object.assign(new Error('down'), { code: 'unreachable' }));
    expect((await signIn('t-away', totpCode(other.secret))).status).toBe(200);
    // The same code again is refused by this box's own record.
    expect((await signIn('t-away', totpCode(other.secret))).status).toBe(401);
  });
});

describe('the controller', () => {
  it('claims a step once, and refuses one no later than the last', () => {
    makeController(db);
    const { id } = addTotpUser('t-claim');
    const step = totpStep();
    expect(claimTotpStep(db, id, step)).toBe(true);
    expect(claimTotpStep(db, id, step)).toBe(false);
    expect(claimTotpStep(db, id, step - 1)).toBe(false);
    expect(claimTotpStep(db, id, step + 1)).toBe(true);
  });
});

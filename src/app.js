import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { HttpError, requireAuth } from './http.js';
import { authRoutes } from './routes/auth.js';
import { peopleRoutes } from './routes/people.js';
import { transactionRoutes } from './routes/transactions.js';
import { paymentRoutes } from './routes/payments.js';
import { reportRoutes } from './routes/reports.js';
import { restoreRoutes } from './routes/restore.js';

export function createApp(deps) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: { directives: { 'style-src': ["'self'", "'unsafe-inline'"], 'upgrade-insecure-requests': deps.config.production ? [] : null } } }));
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', cors({ origin: deps.config.origins, exposedHeaders: ['content-disposition'] }));
  const auth = requireAuth(deps);
  // Backups are large; only a signed-in user may send a large body.
  app.use('/api/restore', auth, express.json({ limit: '5mb' }), restoreRoutes(deps));
  app.use('/api', express.json({ limit: '50kb' }));

  const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in 15 minutes.' } });
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.use(['/api/auth/login', '/api/auth/register', '/api/auth/password', '/api/auth/send-otp', '/api/auth/verify-otp', '/api/auth/reset-password'], limiter);
  app.use('/api/auth', authRoutes(deps, auth));
  app.use('/api/people', auth, peopleRoutes(deps));
  app.use('/api/transactions', auth, transactionRoutes(deps));
  app.use('/api/payments', auth, paymentRoutes(deps));
  app.use('/api', auth, reportRoutes(deps));
  app.use('/api', () => { throw new HttpError(404, 'Unknown API route'); });
  deps.web?.(app);

  app.use((err, req, res, next) => {
    if (err.code === 11000 || err.code === 'ER_DUP_ENTRY' || err.errno === 1062) return res.status(409).json({ error: 'Error 409', code: 409 });
    const status = err.status ?? (err.name === 'ValidationError' || err.name === 'CastError' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: `Error ${status}`, code: status, ...err.extra });
  });
  return app;
}

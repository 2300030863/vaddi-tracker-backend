export function loadConfig(env = process.env) {
  const {
    JWT_SECRET,
    TIDB_URI,
    DATABASE_URL,
    MYSQL_URI,
    BREVO_API_KEY = '',
    BREVO_SENDER_EMAIL = 'no-reply@vadditrack.in',
    BREVO_SENDER_NAME = 'VaddiTrack',
    PORT = 5000,
    CLIENT_ORIGIN = 'http://localhost:5173,https://vaddik.vercel.app',
    NODE_ENV = 'development',
  } = env;
  const dbUri = TIDB_URI || DATABASE_URL || MYSQL_URI;
  if (!JWT_SECRET || JWT_SECRET.length < 32 || JWT_SECRET.startsWith('change-me')) {
    throw new Error('JWT_SECRET must be a random string of at least 32 characters (see .env.example).');
  }
  if (!dbUri) throw new Error('TIDB_URI (or DATABASE_URL) is required (see .env.example).');
  const defaultOrigins = ['http://localhost:5173', 'https://vaddik.vercel.app'];
  const envOrigins = CLIENT_ORIGIN.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return {
    jwtSecret: JWT_SECRET,
    dbUri,
    brevoApiKey: BREVO_API_KEY.trim(),
    brevoSenderEmail: BREVO_SENDER_EMAIL.trim(),
    brevoSenderName: BREVO_SENDER_NAME.trim(),
    port: Number(PORT),
    origins: [...new Set([...defaultOrigins, ...envOrigins])],
    production: NODE_ENV === 'production',
  };
}

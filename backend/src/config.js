import 'dotenv/config';

export const config = {
  port: process.env.PORT || 3000,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY, // NEVER expose this to the frontend
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  // Cap on simultaneous in-flight AI provider calls. Tune based on your rate limits / cost tolerance.
  queueConcurrency: parseInt(process.env.QUEUE_CONCURRENCY || '10', 10),
  maxFileSizeMb: 15,
  jwtSecret: process.env.JWT_SECRET, // REQUIRED in production — generate with `openssl rand -hex 32`
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  bcryptRounds: 12,
};

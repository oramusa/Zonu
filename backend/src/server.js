import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { analyzeRouter } from './routes/analyze.js';
import { historyRouter } from './routes/history.js';
import { connectionsRouter } from './routes/connections.js';
import { teamsRouter } from './routes/teams.js';
import { bulkRouter } from './routes/bulk.js';
import { accountRouter } from './routes/account.js';

const app = express();
app.use(cors());
app.use(express.json());

app.use('/api', authRouter);        // public: /api/auth/signup, /api/auth/login
app.use('/api', analyzeRouter);     // protected by requireAuth inside the router
app.use('/api', historyRouter);     // protected by requireAuth inside the router
app.use('/api', connectionsRouter); // protected by requireAuth inside the router
app.use('/api', teamsRouter);       // protected by requireAuth inside the router
app.use('/api', bulkRouter);        // protected by requireAuth inside the router
app.use('/api', accountRouter);     // protected by requireAuth inside the router

app.get('/health', (req, res) => res.json({ ok: true }));

app.listen(config.port, () => {
  console.log(`Appraisal Analyzer API listening on port ${config.port}`);
});
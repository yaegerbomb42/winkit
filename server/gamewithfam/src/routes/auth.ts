import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

const router = Router();
const DB_FILE = path.join(__dirname, '../../db.json');

interface UserRecord {
    id: string;
    username: string;
    email: string;
    createdAt: string;
    stats: {
        highScore: number;
        kills: number;
        shards: number;
        runsPlayed: number;
    };
}

interface DatabaseSchema {
    hosts: any[];
    users?: UserRecord[];
    scores?: { id: string; userId: string; username: string; game: string; score: number; kills: number; date: string }[];
}

function readDb(): DatabaseSchema {
    try {
        if (!fs.existsSync(DB_FILE)) {
            return { hosts: [], users: [], scores: [] };
        }
        const data = fs.readFileSync(DB_FILE, 'utf-8');
        const parsed = JSON.parse(data);
        if (!parsed.users) parsed.users = [];
        if (!parsed.scores) parsed.scores = [];
        return parsed;
    } catch (e) {
        console.error('Error reading db.json:', e);
        return { hosts: [], users: [], scores: [] };
    }
}

function writeDb(db: DatabaseSchema) {
    try {
        fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf-8');
    } catch (e) {
        console.error('Error writing db.json:', e);
    }
}

// POST /api/auth/signup
router.post('/signup', (req: Request, res: Response) => {
    try {
        const { username, email } = req.body;
        if (!username || !email) {
            return res.status(400).json({ error: 'Username and email are required' });
        }

        const db = readDb();
        const existing = db.users?.find(u => u.email.toLowerCase() === email.toLowerCase() || u.username.toLowerCase() === username.toLowerCase());
        if (existing) {
            return res.json({ success: true, message: 'User logged in', user: existing });
        }

        const newUser: UserRecord = {
            id: 'usr_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
            username: username.trim(),
            email: email.trim().toLowerCase(),
            createdAt: new Date().toISOString(),
            stats: { highScore: 0, kills: 0, shards: 0, runsPlayed: 0 }
        };

        db.users = db.users || [];
        db.users.push(newUser);
        writeDb(db);

        return res.status(201).json({ success: true, message: 'Account created successfully', user: newUser });
    } catch (e: any) {
        return res.status(500).json({ error: e.message || 'Failed to register user' });
    }
});

// GET /api/auth/me?email=xxx
router.get('/me', (req: Request, res: Response) => {
    const email = req.query.email as string;
    if (!email) return res.status(400).json({ error: 'Email parameter required' });

    const db = readDb();
    const user = db.users?.find(u => u.email.toLowerCase() === email.toLowerCase());
    if (!user) return res.status(404).json({ error: 'User not found' });

    return res.json({ user });
});

// POST /api/auth/score
router.post('/score', (req: Request, res: Response) => {
    try {
        const { userId, game = 'star-rider', score = 0, kills = 0 } = req.body;
        const db = readDb();
        const user = db.users?.find(u => u.id === userId);
        
        if (user) {
            user.stats.runsPlayed += 1;
            user.stats.kills += (kills || 0);
            if (score > user.stats.highScore) {
                user.stats.highScore = score;
            }
        }

        const newScore = {
            id: 'score_' + Date.now(),
            userId: userId || 'anonymous',
            username: user ? user.username : (req.body.username || 'Pilot'),
            game,
            score: Number(score),
            kills: Number(kills),
            date: new Date().toISOString()
        };

        db.scores = db.scores || [];
        db.scores.push(newScore);
        db.scores.sort((a, b) => b.score - a.score);
        db.scores = db.scores.slice(0, 100); // keep top 100

        writeDb(db);
        return res.json({ success: true, scoreRecord: newScore, userStats: user?.stats });
    } catch (e: any) {
        return res.status(500).json({ error: e.message || 'Failed to submit score' });
    }
});

// GET /api/auth/leaderboard
router.get('/leaderboard', (req: Request, res: Response) => {
    const db = readDb();
    const topScores = (db.scores || []).slice(0, 20);
    return res.json({ leaderboard: topScores });
});

export default router;

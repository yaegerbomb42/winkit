import Database from 'better-sqlite3';
import path from 'path';

const DB_PATH = path.join(__dirname, '../../data/api_keys.db');

interface UserApiKey {
    userId: string;
    provider: string;
    apiKey: string;
    model?: string;
    createdAt: number;
    lastUsed?: number;
}

class ApiKeyManager {
    private db: Database.Database;

    constructor() {
        this.db = new Database(DB_PATH);
        this.initSchema();
    }

    private initSchema(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS user_api_keys (
                userId TEXT NOT NULL,
                provider TEXT NOT NULL,
                apiKey TEXT NOT NULL,
                model TEXT,
                createdAt INTEGER NOT NULL,
                lastUsed INTEGER,
                PRIMARY KEY (userId, provider)
            );
            
            CREATE INDEX IF NOT EXISTS idx_userId ON user_api_keys(userId);
        `);
    }

    saveApiKey(userId: string, provider: string, apiKey: string, model?: string): void {
        const stmt = this.db.prepare(`
            INSERT INTO user_api_keys (userId, provider, apiKey, model, createdAt)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(userId, provider) DO UPDATE SET
                apiKey = excluded.apiKey,
                model = excluded.model,
                createdAt = excluded.createdAt
        `);
        
        stmt.run(userId, provider, apiKey, model, Date.now());
    }

    getApiKey(userId: string, provider: string): UserApiKey | undefined {
        const stmt = this.db.prepare(`
            SELECT * FROM user_api_keys
            WHERE userId = ? AND provider = ?
        `);
        
        return stmt.get(userId, provider) as UserApiKey | undefined;
    }

    getAllApiKeys(userId: string): UserApiKey[] {
        const stmt = this.db.prepare(`
            SELECT * FROM user_api_keys
            WHERE userId = ?
        `);
        
        return stmt.all(userId) as UserApiKey[];
    }

    deleteApiKey(userId: string, provider: string): void {
        const stmt = this.db.prepare(`
            DELETE FROM user_api_keys
            WHERE userId = ? AND provider = ?
        `);
        
        stmt.run(userId, provider);
    }

    updateLastUsed(userId: string, provider: string): void {
        const stmt = this.db.prepare(`
            UPDATE user_api_keys
            SET lastUsed = ?
            WHERE userId = ? AND provider = ?
        `);
        
        stmt.run(Date.now(), userId, provider);
    }

    close(): void {
        this.db.close();
    }
}

export const apiKeyManager = new ApiKeyManager();

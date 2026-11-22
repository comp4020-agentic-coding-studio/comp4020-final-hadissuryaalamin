import { randomUUID } from "node:crypto";
import { PostgresDatabase, type ApplicationDatabase } from "../db/postgres.ts";
import { seal, unseal } from "../state/crypto.ts";

export interface SlackInput { channel: string; threadTs: string; slackUserId: string; text: string }
export interface SlackJob { event_id: string; payload: string; response: string | null; attempts: number; lease_token: string }
const LEASE_MS = 180_000;
const RETAIN_MS = 7 * 24 * 60 * 60 * 1000;

/** The job, deduplication marker, and reply checkpoint share one durable row. */
export class SlackJobs {
  readonly db: ApplicationDatabase;
  constructor(db: ApplicationDatabase) { this.db = db; }

  async enqueue(eventId: string, input: SlackInput): Promise<void> {
    const payload = seal(input, `slack:${eventId}`);
    if (this.db instanceof PostgresDatabase) {
      await this.db.query(`INSERT INTO staycrew.slack_jobs (event_id,actor_key,payload) VALUES ($1,$2,$3)
        ON CONFLICT (event_id) DO NOTHING`, [eventId,input.slackUserId,payload]);
    } else {
      const now = Date.now();
      this.db.prepare(`INSERT INTO slack_jobs (event_id,actor_key,created_at,payload,available_at,expires_at)
        VALUES (?,?,?,?,?,?) ON CONFLICT (event_id) DO NOTHING`).run(eventId,input.slackUserId,now,payload,now,now+RETAIN_MS);
    }
  }

  async claim(eventId?: string): Promise<SlackJob | undefined> {
    const token = randomUUID();
    if (this.db instanceof PostgresDatabase) {
      return (await this.db.query<SlackJob>(`UPDATE staycrew.slack_jobs j SET status='processing',
        lease_token=$1,attempts=j.attempts+1,available_at=clock_timestamp()+interval '180 seconds'
        WHERE j.event_id=(SELECT q.event_id FROM staycrew.slack_jobs q
          WHERE q.status IN ('pending','processing') AND q.attempts<5 AND q.available_at<=clock_timestamp()
          AND q.expires_at>clock_timestamp() AND ($2::text IS NULL OR q.event_id=$2)
          AND NOT EXISTS (SELECT 1 FROM staycrew.slack_jobs older WHERE older.actor_key=q.actor_key
            AND older.status IN ('pending','processing') AND older.expires_at>clock_timestamp()
            AND (older.created_at,older.event_id)<(q.created_at,q.event_id))
          ORDER BY q.created_at,q.event_id FOR UPDATE OF q SKIP LOCKED LIMIT 1) RETURNING j.*`, [token,eventId ?? null])).rows[0];
    }
    const now = Date.now();
    return this.db.prepare(`UPDATE slack_jobs SET status='processing',lease_token=?,attempts=attempts+1,available_at=?
      WHERE event_id=(SELECT q.event_id FROM slack_jobs q WHERE q.status IN ('pending','processing')
        AND q.attempts<5 AND q.available_at<=? AND q.expires_at>? AND (? IS NULL OR q.event_id=?)
        AND NOT EXISTS (SELECT 1 FROM slack_jobs older WHERE older.actor_key=q.actor_key
          AND older.status IN ('pending','processing') AND older.expires_at>?
          AND (older.created_at,older.event_id)<(q.created_at,q.event_id))
        ORDER BY q.created_at,q.event_id LIMIT 1) RETURNING *`).get(token,now+LEASE_MS,now,now,eventId ?? null,eventId ?? null,now) as SlackJob | undefined;
  }

  input(job: SlackJob): SlackInput { return unseal(job.payload, `slack:${job.event_id}`); }
  response(job: SlackJob): string | undefined {
    return job.response === null ? undefined : unseal(job.response, `reply:${job.event_id}`);
  }

  async checkpoint(job: SlackJob, reply: string): Promise<boolean> {
    const encrypted = seal(reply, `reply:${job.event_id}`);
    if (this.db instanceof PostgresDatabase) return (await this.db.query(`UPDATE staycrew.slack_jobs SET response=$3,
      available_at=greatest(available_at,clock_timestamp()+interval '30 seconds')
      WHERE event_id=$1 AND lease_token=$2 AND status='processing' AND available_at>clock_timestamp()`,
      [job.event_id,job.lease_token,encrypted])).rowCount === 1;
    return this.db.prepare(`UPDATE slack_jobs SET response=?,available_at=max(available_at,?) WHERE event_id=? AND lease_token=?
      AND status='processing' AND available_at>?`).run(encrypted,Date.now()+30_000,job.event_id,job.lease_token,Date.now()).changes === 1;
  }

  async complete(job: SlackJob): Promise<void> {
    if (this.db instanceof PostgresDatabase) {
      await this.db.query(`UPDATE staycrew.slack_jobs SET status='completed',payload=NULL,response=NULL,lease_token=NULL
        WHERE event_id=$1 AND lease_token=$2`,[job.event_id,job.lease_token]);
    } else this.db.prepare(`UPDATE slack_jobs SET status='completed',payload=NULL,response=NULL,lease_token=NULL
      WHERE event_id=? AND lease_token=?`).run(job.event_id,job.lease_token);
  }

  async fail(job: SlackJob): Promise<void> {
    const delay = Math.min(job.attempts * 30, 120);
    if (this.db instanceof PostgresDatabase) {
      await this.db.query(`UPDATE staycrew.slack_jobs SET status=CASE WHEN attempts>=5 THEN 'dead' ELSE 'pending' END,
        payload=CASE WHEN attempts>=5 THEN NULL ELSE payload END,response=CASE WHEN attempts>=5 THEN NULL ELSE response END,
        lease_token=NULL,available_at=clock_timestamp()+$3*interval '1 second'
        WHERE event_id=$1 AND lease_token=$2`,[job.event_id,job.lease_token,delay]);
    } else this.db.prepare(`UPDATE slack_jobs SET status=CASE WHEN attempts>=5 THEN 'dead' ELSE 'pending' END,
      payload=CASE WHEN attempts>=5 THEN NULL ELSE payload END,response=CASE WHEN attempts>=5 THEN NULL ELSE response END,
      lease_token=NULL,available_at=? WHERE event_id=? AND lease_token=?`).run(Date.now()+delay*1000,job.event_id,job.lease_token);
  }

  async cleanup(): Promise<void> {
    if (this.db instanceof PostgresDatabase) {
      await this.db.query("DELETE FROM staycrew.slack_jobs WHERE expires_at<=clock_timestamp()");
      await this.db.query(`UPDATE staycrew.slack_jobs SET status='dead',payload=NULL,response=NULL,lease_token=NULL
        WHERE status IN ('pending','processing') AND attempts>=5 AND available_at<=clock_timestamp()`);
      await this.db.query("DELETE FROM staycrew.pending_proposals WHERE expires_at<=clock_timestamp()");
    } else {
      this.db.prepare("DELETE FROM slack_jobs WHERE expires_at<=?").run(Date.now());
      this.db.prepare(`UPDATE slack_jobs SET status='dead',payload=NULL,response=NULL,lease_token=NULL
        WHERE status IN ('pending','processing') AND attempts>=5 AND available_at<=?`).run(Date.now());
      this.db.prepare("DELETE FROM pending_proposals WHERE expires_at<=?").run(Date.now());
    }
  }
}

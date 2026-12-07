// 存储层：SQLite 读写、事务、乐观锁版本判断。只依赖 node:sqlite。
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const nowIso = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

const DDL = `
CREATE TABLE IF NOT EXISTS projects (
  id            TEXT PRIMARY KEY,
  grade         TEXT NOT NULL,
  topic         TEXT NOT NULL,
  objectives    TEXT NOT NULL,
  learned_scope TEXT NOT NULL,
  forbidden_scope TEXT,
  tier_counts   TEXT NOT NULL,
  target_minutes INTEGER NOT NULL,
  status        TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS questions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  seq           INTEGER NOT NULL,
  tier          TEXT NOT NULL,
  objective_ids TEXT NOT NULL,
  stem          TEXT NOT NULL,
  answer        TEXT NOT NULL,
  solution      TEXT NOT NULL,
  scaffold      TEXT,
  minutes       INTEGER NOT NULL,
  review_status TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  question_id   TEXT,
  type          TEXT NOT NULL,
  status        TEXT NOT NULL,
  base_version  INTEGER NOT NULL,
  error_code    TEXT,
  error_detail  TEXT,
  worker_impl   TEXT NOT NULL,
  request       TEXT,
  elapsed_ms    INTEGER,
  created_at    TEXT NOT NULL,
  finished_at   TEXT
);
CREATE TABLE IF NOT EXISTS proposals (
  id            TEXT PRIMARY KEY,
  question_id   TEXT NOT NULL,
  job_id        TEXT NOT NULL,
  base_version  INTEGER NOT NULL,
  content       TEXT NOT NULL,
  status        TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  id            TEXT PRIMARY KEY,
  question_id   TEXT NOT NULL,
  result        TEXT NOT NULL,
  note          TEXT,
  reviewed_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS context_refs (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  job_id        TEXT NOT NULL,
  uri           TEXT NOT NULL,
  title         TEXT,
  excerpt       TEXT,
  source_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_questions_project ON questions(project_id, seq);
CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_proposals_question ON proposals(question_id, status);
CREATE INDEX IF NOT EXISTS idx_refs_project ON context_refs(project_id);
`;

const parseJson = (text, fallback) => {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
};

function mapProject(row) {
  if (!row) return null;
  return {
    id: row.id,
    grade: row.grade,
    topic: row.topic,
    objectives: parseJson(row.objectives, []),
    learnedScope: parseJson(row.learned_scope, []),
    forbiddenScope: parseJson(row.forbidden_scope, []),
    questionCounts: parseJson(row.tier_counts, {}),
    targetMinutes: row.target_minutes,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapQuestion(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    seq: row.seq,
    tier: row.tier,
    objectiveIds: parseJson(row.objective_ids, []),
    stem: row.stem,
    answer: row.answer,
    solution: row.solution,
    scaffold: row.scaffold,
    minutes: row.minutes,
    reviewStatus: row.review_status,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

function mapJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    questionId: row.question_id,
    type: row.type,
    status: row.status,
    baseVersion: row.base_version,
    errorCode: row.error_code,
    errorDetail: parseJson(row.error_detail, null),
    workerImpl: row.worker_impl,
    elapsedMs: row.elapsed_ms,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

function mapProposal(row) {
  if (!row) return null;
  return {
    id: row.id,
    questionId: row.question_id,
    jobId: row.job_id,
    baseVersion: row.base_version,
    content: parseJson(row.content, {}),
    status: row.status,
    createdAt: row.created_at,
  };
}

export function createStore({ dbPath }) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(DDL);

  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 回滚失败不掩盖原始错误 */
      }
      throw error;
    }
  };

  const store = {
    db,

    close() {
      db.close();
    },

    healthy() {
      try {
        db.prepare('SELECT 1 AS ok').get();
        return true;
      } catch {
        return false;
      }
    },

    /* ---------------- projects ---------------- */

    insertProject(config, { id = newId('p'), status = 'draft' } = {}) {
      const ts = nowIso();
      db.prepare(
        `INSERT INTO projects (id, grade, topic, objectives, learned_scope, forbidden_scope,
          tier_counts, target_minutes, status, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        id,
        config.grade,
        config.topic,
        JSON.stringify(config.objectives),
        JSON.stringify(config.learnedScope),
        JSON.stringify(config.forbiddenScope ?? []),
        JSON.stringify(config.questionCounts),
        config.targetMinutes,
        status,
        ts,
        ts,
      );
      return store.getProject(id);
    },

    getProject(id) {
      return mapProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(id));
    },

    listProjects({ status } = {}) {
      const rows = status
        ? db.prepare('SELECT * FROM projects WHERE status = ? ORDER BY updated_at DESC').all(status)
        : db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all();
      return rows.map((row) => {
        const project = mapProject(row);
        const stats = db
          .prepare(
            `SELECT COUNT(*) AS total,
                    SUM(CASE WHEN review_status = 'pending' THEN 1 ELSE 0 END) AS pending,
                    SUM(CASE WHEN review_status = 'approved' THEN 1 ELSE 0 END) AS approved
             FROM questions WHERE project_id = ?`,
          )
          .get(row.id);
        return {
          ...project,
          questionCount: stats.total ?? 0,
          pendingCount: stats.pending ?? 0,
          approvedCount: stats.approved ?? 0,
        };
      });
    },

    bumpProject(id, { status } = {}) {
      if (status) {
        db.prepare('UPDATE projects SET version = version + 1, status = ?, updated_at = ? WHERE id = ?').run(
          status,
          nowIso(),
          id,
        );
      } else {
        db.prepare('UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
      }
      return store.getProject(id);
    },

    updateProjectConfig(id, config) {
      db.prepare(
        `UPDATE projects SET grade = ?, topic = ?, objectives = ?, learned_scope = ?,
           forbidden_scope = ?, tier_counts = ?, target_minutes = ?, version = version + 1, updated_at = ?
         WHERE id = ?`,
      ).run(
        config.grade,
        config.topic,
        JSON.stringify(config.objectives),
        JSON.stringify(config.learnedScope),
        JSON.stringify(config.forbiddenScope ?? []),
        JSON.stringify(config.questionCounts),
        config.targetMinutes,
        nowIso(),
        id,
      );
      return store.getProject(id);
    },

    /* ---------------- questions ---------------- */

    replaceQuestions(projectId, questions) {
      return tx(() => {
        db.prepare('DELETE FROM questions WHERE project_id = ?').run(projectId);
        const insert = db.prepare(
          `INSERT INTO questions (id, project_id, seq, tier, objective_ids, stem, answer, solution,
            scaffold, minutes, review_status, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        );
        const ts = nowIso();
        const ids = [];
        for (const q of questions) {
          const id = newId('q');
          ids.push(id);
          insert.run(
            id,
            projectId,
            q.seq,
            q.tier,
            JSON.stringify(q.objectiveIds ?? []),
            q.stem,
            q.answer,
            q.solution,
            q.scaffold ?? null,
            q.minutes,
            q.reviewStatus ?? 'pending',
            ts,
          );
        }
        return ids;
      });
    },

    listQuestions(projectId) {
      return db
        .prepare('SELECT * FROM questions WHERE project_id = ? ORDER BY seq ASC')
        .all(projectId)
        .map(mapQuestion);
    },

    getQuestion(questionId) {
      return mapQuestion(db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId));
    },

    /** 乐观锁修改：baseVersion 与当前 version 不一致时返回 null，绝不覆盖。 */
    updateQuestion(questionId, patch, baseVersion, { resetReview = true } = {}) {
      const fields = [];
      const values = [];
      for (const [key, column] of [
        ['stem', 'stem'],
        ['answer', 'answer'],
        ['solution', 'solution'],
        ['scaffold', 'scaffold'],
        ['minutes', 'minutes'],
      ]) {
        if (patch[key] !== undefined) {
          fields.push(`${column} = ?`);
          values.push(patch[key]);
        }
      }
      if (fields.length === 0) return store.getQuestion(questionId);
      if (resetReview) fields.push("review_status = 'pending'");
      fields.push('version = version + 1', 'updated_at = ?');
      values.push(nowIso(), questionId, baseVersion);
      const result = db
        .prepare(`UPDATE questions SET ${fields.join(', ')} WHERE id = ? AND version = ?`)
        .run(...values);
      return result.changes === 1 ? store.getQuestion(questionId) : null;
    },

    setReviewStatus(questionId, status, baseVersion) {
      const result = db
        .prepare(
          `UPDATE questions SET review_status = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND version = ?`,
        )
        .run(status, nowIso(), questionId, baseVersion);
      return result.changes === 1 ? store.getQuestion(questionId) : null;
    },

    insertReview({ questionId, result, note }) {
      const id = newId('rv');
      db.prepare('INSERT INTO reviews (id, question_id, result, note, reviewed_at) VALUES (?, ?, ?, ?, ?)').run(
        id,
        questionId,
        result,
        note ?? null,
        nowIso(),
      );
      return { id, questionId, result, note: note ?? null };
    },

    /* ---------------- jobs ---------------- */

    insertJob({ projectId, questionId, type, baseVersion, workerImpl, request }) {
      const id = newId('j');
      db.prepare(
        `INSERT INTO jobs (id, project_id, question_id, type, status, base_version, worker_impl, request, created_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      ).run(
        id,
        projectId,
        questionId ?? null,
        type,
        baseVersion,
        workerImpl,
        request ? JSON.stringify(request) : null,
        nowIso(),
      );
      return store.getJob(id);
    },

    getJob(jobId) {
      return mapJob(db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId));
    },

    listJobs(projectId) {
      return db
        .prepare('SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC')
        .all(projectId)
        .map(mapJob);
    },

    /** 幂等窗口：同项目同类型仍在排队/执行的任务。 */
    findActiveJob(projectId, type) {
      return mapJob(
        db
          .prepare(
            `SELECT * FROM jobs WHERE project_id = ? AND type = ? AND status IN ('queued','running')
             ORDER BY created_at DESC LIMIT 1`,
          )
          .get(projectId, type),
      );
    },

    updateJob(jobId, { status, errorCode, errorDetail, elapsedMs }) {
      const fields = [];
      const values = [];
      if (status !== undefined) {
        fields.push('status = ?');
        values.push(status);
      }
      if (errorCode !== undefined) {
        fields.push('error_code = ?');
        values.push(errorCode);
      }
      if (errorDetail !== undefined) {
        fields.push('error_detail = ?');
        values.push(JSON.stringify(errorDetail));
      }
      if (elapsedMs !== undefined) {
        fields.push('elapsed_ms = ?');
        values.push(elapsedMs);
      }
      const terminal = ['completed', 'failed', 'cancelled', 'stale'].includes(status);
      if (terminal) fields.push('finished_at = ?');
      if (values.length === 0) return store.getJob(jobId);
      if (terminal) values.push(nowIso());
      values.push(jobId);
      db.prepare(`UPDATE jobs SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      return store.getJob(jobId);
    },

    /* ---------------- proposals ---------------- */

    insertProposal({ questionId, jobId, baseVersion, content }) {
      const id = newId('pr');
      db.prepare(
        `INSERT INTO proposals (id, question_id, job_id, base_version, content, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?)`,
      ).run(id, questionId, jobId, baseVersion, JSON.stringify(content), nowIso());
      return store.getProposal(id);
    },

    getProposal(id) {
      return mapProposal(db.prepare('SELECT * FROM proposals WHERE id = ?').get(id));
    },

    listProposals(projectId, { status } = {}) {
      const rows = status
        ? db
            .prepare(
              `SELECT pr.* FROM proposals pr JOIN questions q ON q.id = pr.question_id
               WHERE q.project_id = ? AND pr.status = ? ORDER BY pr.created_at DESC`,
            )
            .all(projectId, status)
        : db
            .prepare(
              `SELECT pr.* FROM proposals pr JOIN questions q ON q.id = pr.question_id
               WHERE q.project_id = ? ORDER BY pr.created_at DESC`,
            )
            .all(projectId);
      return rows.map(mapProposal);
    },

    setProposalStatus(id, status) {
      db.prepare('UPDATE proposals SET status = ? WHERE id = ?').run(status, id);
      return store.getProposal(id);
    },

    /* ---------------- context refs ---------------- */

    insertContextRefs(projectId, jobId, refs) {
      if (!refs?.length) return;
      const insert = db.prepare(
        `INSERT INTO context_refs (id, project_id, job_id, uri, title, excerpt, source_version)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const ref of refs) {
        insert.run(
          newId('cr'),
          projectId,
          jobId,
          ref.uri,
          ref.title ?? null,
          ref.excerpt ?? null,
          ref.sourceVersion ?? null,
        );
      }
    },

    listContextRefs(projectId) {
      return db
        .prepare('SELECT * FROM context_refs WHERE project_id = ? ORDER BY rowid ASC')
        .all(projectId)
        .map((row) => ({
          id: row.id,
          jobId: row.job_id,
          uri: row.uri,
          title: row.title,
          excerpt: row.excerpt,
          sourceVersion: row.source_version,
        }));
    },
  };

  return store;
}

export { newId, nowIso };

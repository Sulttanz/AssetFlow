import { pool } from "./db";

export interface SignedInUserDetail {
  id: string;
  name: string;
  username: string;
  employeeNumber: string | null;
  department: string | null;
  jobTitle: string | null;
  roles: string[];
  lastLogin: string | null;
  sessionExpiresAt: string;
  status: "Active";
}

export async function getSignedInPresence(now: Date) {
  try {
    const result = await pool.query<{ activeUsersNow: number }>(`
      WITH session_users AS (
        SELECT CASE jsonb_typeof(s.sess::jsonb #> '{passport,user}')
          WHEN 'string' THEN s.sess::jsonb #>> '{passport,user}'
          WHEN 'object' THEN s.sess::jsonb #>> '{passport,user,id}'
          ELSE NULL
        END AS user_id,
        s.sess::jsonb ->> 'loginStamp' AS login_stamp
        FROM "sessions" s
        WHERE s."expire" > $1
      )
      SELECT COUNT(DISTINCT u."id")::int AS "activeUsersNow"
      FROM session_users s
      INNER JOIN "users" u ON u."id" = s.user_id
      WHERE u."is_active" = TRUE
        AND NULLIF(s.user_id, '') IS NOT NULL
        AND coalesce(s.login_stamp, '') =
          coalesce(to_char(u.last_login, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '')
    `, [now]);
    return { activeUsersNow: Number(result.rows[0]?.activeUsersNow) || 0, available: true };
  } catch (error) {
    console.error("Failed to calculate active dashboard user count:", error);
    // Keep the rest of the dashboard available, but distinguish a failed
    // session-store lookup from a genuine measured zero.
    return { activeUsersNow: 0, available: false };
  }
}

export async function getSignedInPresenceDetails(now: Date, limit = 100): Promise<{
  users: SignedInUserDetail[];
  available: boolean;
}> {
  try {
    const result = await pool.query<SignedInUserDetail>(`
      WITH session_users AS (
        SELECT s.sid, s.expire,
          CASE jsonb_typeof(s.sess::jsonb #> '{passport,user}')
            WHEN 'string' THEN s.sess::jsonb #>> '{passport,user}'
            WHEN 'object' THEN s.sess::jsonb #>> '{passport,user,id}'
            ELSE NULL
          END AS user_id,
          s.sess::jsonb ->> 'loginStamp' AS login_stamp
        FROM "sessions" s
        WHERE s."expire" > $1
      ), current_users AS (
        SELECT DISTINCT ON (u.id)
          u.id, u.username, u.first_name, u.last_name, u.last_login,
          su.expire AS session_expires_at, e.employee_id AS employee_number,
          e.position AS job_title, coalesce(d.name, e.department) AS department
        FROM session_users su
        INNER JOIN users u ON u.id = su.user_id AND u.is_active = TRUE
        LEFT JOIN employees e ON e.id = u.employee_id
        LEFT JOIN departments d ON d.id = e.department_id
        WHERE NULLIF(su.user_id, '') IS NOT NULL
          AND coalesce(su.login_stamp, '') =
            coalesce(to_char(u.last_login, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '')
        ORDER BY u.id, su.expire DESC, su.sid
      ), role_summary AS (
        SELECT ur.user_id, array_agg(DISTINCT r.name ORDER BY r.name) AS role_names
        FROM user_roles ur
        INNER JOIN roles r ON r.id = ur.role_id
        GROUP BY ur.user_id
      )
      SELECT cu.id, 'Active' AS status, coalesce(nullif(concat_ws(' ', cu.first_name, cu.last_name), ''), cu.username) AS name,
        cu.username, cu.employee_number AS "employeeNumber", cu.department, cu.job_title AS "jobTitle",
        coalesce(ur.role_names, ARRAY[]::text[]) AS roles, cu.last_login AS "lastLogin",
        cu.session_expires_at AS "sessionExpiresAt"
      FROM current_users cu
      LEFT JOIN role_summary ur ON ur.user_id = cu.id
      ORDER BY cu.first_name, cu.last_name, cu.id
      LIMIT $2
    `, [now, Math.max(1, Math.min(100, limit))]);
    return { users: result.rows, available: true };
  } catch (error) {
    console.error("Failed to load active dashboard user details:", error);
    return { users: [], available: false };
  }
}

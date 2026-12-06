import { pool } from "./db";

export interface SignedInUserDetail {
  id: string;
  name: string;
  username: string;
  email: string | null;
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

export interface SignedInPresenceDetailsPage {
  users: SignedInUserDetail[];
  total: number;
  page: number;
  pageSize: number;
  available: boolean;
}

export async function getSignedInPresenceDetails(
  now: Date,
  page = 1,
  pageSize = 25,
  search = "",
): Promise<SignedInPresenceDetailsPage> {
  const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
  const safePageSize = Number.isFinite(pageSize) ? Math.max(1, Math.min(50, Math.floor(pageSize))) : 25;
  const safeSearch = search.trim().slice(0, 200);
  try {
    const result = await pool.query<SignedInUserDetail & { totalCount: number | string }>(`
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
          u.id, u.username, u.email, u.first_name, u.last_name, u.last_login,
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
        INNER JOIN current_users cu ON cu.id = ur.user_id
        INNER JOIN roles r ON r.id = ur.role_id
        GROUP BY ur.user_id
      ), active_users AS (
        SELECT cu.id,
          coalesce(nullif(concat_ws(' ', cu.first_name, cu.last_name), ''), cu.username) AS name,
          cu.username, cu.email, cu.employee_number, cu.department, cu.job_title,
          coalesce(ur.role_names, ARRAY[]::text[]) AS roles,
          cu.last_login, cu.session_expires_at,
          cu.first_name, cu.last_name
        FROM current_users cu
        LEFT JOIN role_summary ur ON ur.user_id = cu.id
      ), filtered_users AS (
        SELECT *
        FROM active_users
        WHERE $2 = '' OR POSITION(lower($2) IN lower(concat_ws(
          ' ', name, username, email, employee_number, department, job_title,
          array_to_string(roles, ' '), 'Active'
        ))) > 0
      ), total AS (
        SELECT count(*)::int AS total_count FROM filtered_users
      ), page_users AS (
        SELECT *
        FROM filtered_users
        ORDER BY first_name, last_name, id
        LIMIT $3 OFFSET $4
      )
      SELECT total.total_count AS "totalCount", page_users.id,
        'Active' AS status, page_users.name, page_users.username, page_users.email,
        page_users.employee_number AS "employeeNumber", page_users.department,
        page_users.job_title AS "jobTitle", page_users.roles,
        page_users.last_login AS "lastLogin",
        page_users.session_expires_at AS "sessionExpiresAt"
      FROM total
      LEFT JOIN page_users ON TRUE
      ORDER BY page_users.first_name, page_users.last_name, page_users.id
    `, [now, safeSearch, safePageSize, (safePage - 1) * safePageSize]);
    return {
      users: result.rows.filter(user => user.id !== null),
      total: Number(result.rows[0]?.totalCount) || 0,
      page: safePage,
      pageSize: safePageSize,
      available: true,
    };
  } catch (error) {
    console.error("Failed to load active dashboard user details:", error);
    return { users: [], total: 0, page: safePage, pageSize: safePageSize, available: false };
  }
}

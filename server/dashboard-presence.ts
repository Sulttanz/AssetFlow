import { pool } from "./db";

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

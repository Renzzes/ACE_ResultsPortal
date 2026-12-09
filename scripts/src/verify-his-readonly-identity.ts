/**
 * Read-only check of the LiveDB_ACE reader credential. Distinguishes "the HIS login cannot
 * connect" from "the lookup query failed", and warns when that login's password will expire
 * again — an expired password takes hospital lookup, HIS doctor search and doctor payments down
 * together. Prints metadata only, never a secret.
 *
 *   ACERPTS_ROOT="E:/ACERPTS/app" npx tsx ./src/verify-his-readonly-identity.ts
 */
import { closeHisPool, closePool, getHisPool, getPool, loadRootEnv, sql } from "@workspace/db";

const HIS_LOGIN = "ace_results_his_ro";

loadRootEnv();

let failed = false;

const pool = await getPool();
const state = await pool
  .request()
  .input("login", sql.NVarChar(128), HIS_LOGIN)
  .query(`
    SELECT
      @@SERVERNAME AS instance,
      DB_NAME() AS portal_db,
      SUSER_SNAME() AS portal_login,
      is_disabled, is_policy_checked, is_expiration_checked,
      LOGINPROPERTY(@login, 'IsExpired')           AS his_login_expired,
      LOGINPROPERTY(@login, 'DaysUntilExpiration') AS his_days_until_expiration,
      LOGINPROPERTY(@login, 'PasswordLastSetTime') AS his_password_last_set
    FROM sys.sql_logins
    WHERE name = @login
  `);
console.log(JSON.stringify(state.recordset[0] ?? { error: `login ${HIS_LOGIN} not found` }, null, 2));

if (state.recordset[0]?.is_expiration_checked === true) {
  console.log(
    `WARN: ${HIS_LOGIN} has CHECK_EXPIRATION ON, so this password will expire again and repeat the outage.`,
  );
}
await closePool();

try {
  const hisPool = await getHisPool();
  const probe = await hisPool.request().query("SELECT DB_NAME() AS his_db, SUSER_SNAME() AS reader");
  console.log("HIS reader connection OK:", JSON.stringify(probe.recordset[0]));
} catch (err) {
  failed = true;
  console.log(`HIS reader connection FAILED: ${(err as Error).message}`);
}

await closeHisPool().catch(() => undefined);
process.exit(failed ? 1 : 0);

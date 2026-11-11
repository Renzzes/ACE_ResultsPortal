/**
 * Creating a staff account (or a doctor not yet linked to payroll) sends no hisDatacenterId.
 * That must mean "no link", not "invalid link". No database is used.
 */
import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET ||= "test-jwt-secret-account-create-his-link-0123456";
const { usersRepo } = await import("@workspace/db");
const { parseHisDatacenterIdInput } = await import("../../artifacts/api-server/src/routes/users.ts");

test("an absent HIS Datacenter ID is no link, exactly like null", () => {
  assert.equal(usersRepo.normalizeHisDatacenterId(undefined), null, "the normaliser alone treats absent as invalid");
  assert.deepEqual(parseHisDatacenterIdInput(undefined), { ok: true, value: null });
  assert.deepEqual(parseHisDatacenterIdInput(null), { ok: true, value: null });
});

test("a real payroll id is still validated", () => {
  assert.deepEqual(parseHisDatacenterIdInput(9938), { ok: true, value: 9938 });
  for (const bad of [0, -1, 1.5, "abc", ""]) {
    assert.equal(parseHisDatacenterIdInput(bad).ok, false, `rejects ${JSON.stringify(bad)}`);
  }
});

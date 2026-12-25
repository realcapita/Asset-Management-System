import test from "node:test";
import assert from "node:assert/strict";
import { employeeIdentityErrors, normalizePhone, type Employee } from "../lib/inventory-ops.ts";
import { validateState } from "../lib/validate-state.ts";
import { normalizeDb, seedDb } from "../lib/inventory-ops.ts";

/* Employee ID, phone and email must be unique (pure checks, no database). */

const emp = (id: string, empId: string, name: string, phone: string, email: string, status: Employee["status"] = "Active"): Employee => ({
  id, empId, name, companyId: "c-1", departmentId: "", designation: "", joiningDate: "2026-01-01",
  phone, email, photo: "", status, leftDate: "", clearanceNote: "", transfers: [],
});
const staff = [
  emp("e-1", "RC-0001", "Farhana Akter", "+880 1711-000001", "farhana@demo.local"),
  emp("e-2", "RC-0002", "Kamal Hossain", "01811000002", "Kamal@Demo.local", "Left"),
];
const form = (over: Partial<{ empId: string; phone: string; email: string }> = {}) => ({ empId: "RC-0099", phone: "", email: "", ...over });

test("phone numbers compare the same with or without +880, spaces and dashes", () => {
  assert.equal(normalizePhone("+880 1711-000001"), normalizePhone("01711000001"));
  assert.equal(normalizePhone("8801711000001"), normalizePhone("1711 000 001"));
});

test("a new employee with unique values has no problems; phone and email are optional", () => {
  assert.deepEqual(employeeIdentityErrors(staff, form(), null), {});
  assert.deepEqual(employeeIdentityErrors(staff, form({ phone: "01911000009", email: "new@demo.local" }), null), {});
});

test("duplicates are reported per field and name the employee who already uses the value", () => {
  const e = employeeIdentityErrors(staff, form({ empId: "rc-0001", phone: "01711 000001", email: "KAMAL@demo.local" }), null);
  assert.match(e.empId ?? "", /RC-0001 is already used by Farhana Akter/);
  assert.match(e.phone ?? "", /already used by Farhana Akter/);
  assert.match(e.email ?? "", /already used by Kamal Hossain \(RC-0002, left\)/, "former employees count too");
});

test("badly formatted phone and email are reported, and a missing ID is required", () => {
  const e = employeeIdentityErrors(staff, form({ empId: " ", phone: "12ab", email: "not-an-email" }), null);
  assert.match(e.empId ?? "", /required/);
  assert.match(e.phone ?? "", /valid phone/);
  assert.match(e.email ?? "", /valid email/);
});

test("editing an employee does not flag their own ID, phone or email", () => {
  assert.deepEqual(employeeIdentityErrors(staff, { empId: "RC-0001", phone: "01711000001", email: "farhana@demo.local" }, "e-1"), {});
});

test("the server refuses two employees with the same ID", () => {
  const d = normalizeDb(seedDb())!;
  const a = emp("e-a", "RC-7", "A", "", ""), b = emp("e-b", "rc-7", "B", "", "");
  assert.equal(validateState({ ...d, employees: [a] }).ok, true);
  assert.equal(validateState({ ...d, employees: [a, b] }).ok, false);
});

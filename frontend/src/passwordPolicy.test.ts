import { describe, expect, it } from "vitest";
import {
  PASSWORD_MAX_LENGTH,
  getPasswordRequirements,
  meetsPasswordPolicy,
} from "./passwordPolicy";

describe("account password policy", () => {
  it("accepts a password meeting every requirement", () => {
    expect(meetsPasswordPolicy("Tensor!2026Safe")).toBe(true);
  });

  it("rejects passwords missing a required character class or length", () => {
    expect(meetsPasswordPolicy("tensor2026safe")).toBe(false);
    expect(meetsPasswordPolicy("Tensor2026safe")).toBe(false);
    expect(meetsPasswordPolicy("Tensor!safe")).toBe(false);
  });

  it("rejects passwords longer than the Firebase-supported application limit", () => {
    const requirements = getPasswordRequirements(`A1!${"a".repeat(PASSWORD_MAX_LENGTH)}`);
    expect(requirements[1].met).toBe(false);
    expect(meetsPasswordPolicy(`A1!${"a".repeat(PASSWORD_MAX_LENGTH)}`)).toBe(false);
  });
});
